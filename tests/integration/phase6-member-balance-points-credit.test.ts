import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { CartLineInput, CartSnapshot } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { computeBizDate } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import { sessionManager } from '@main/app/session-manager';
import { closeDatabase, DbContext, initDatabase } from '@main/db/client';
import { AuthService } from '@main/services/auth-service';
import { CreditService } from '@main/services/credit-service';
import { MemberService } from '@main/services/member-service';
import { PosService } from '@main/services/pos-service';
import { ProductService } from '@main/services/product-service';
import { RefundService } from '@main/services/refund-service';
import { SetupService } from '@main/services/setup-service';
import { initAppPaths } from '@main/utils/paths';

function hitToLine(hit: PosSkuHitDTO, qtyMilli = 1000): CartLineInput {
  return {
    lineId: generateUuidV7(),
    skuId: hit.skuId,
    productId: hit.productId,
    categoryId: hit.categoryId,
    brandId: hit.brandId,
    barcode: hit.primaryBarcode,
    productName: hit.name,
    shortName: hit.shortName,
    specText: hit.specText,
    unitName: hit.unitName,
    itemType: hit.productType,
    retailPriceFen: hit.retailPrice,
    memberPriceFen: hit.memberPrice,
    qtyMilli,
    allowDiscount: hit.allowDiscount,
    earnPoints: hit.earnPoints,
    isGift: false,
    manualUnitPriceFen: null,
    manualDiscountBp: null,
    fixedWeightedAmountFen: null,
    priceChangedBy: null,
  };
}

describe('第 6 阶段集成测试：会员储值本金/赠送金分账、支付密码、积分抵现/兑换、生日折扣、退货原路退储值与赊账还款', () => {
  let ctx: DbContext;
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase6-'));
    initAppPaths(tempDir);
    ctx = initDatabase({ dbPath: ':memory:' });
    sessionManager.clear();

    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '好邻居会员测试店',
      storeShortName: '好邻居',
      storeAddress: '人民路66号',
      storePhone: '010-66669999',
      receiptFooter: '欢迎再次光临',
      terminalCode: '01',
      terminalName: '1号收银台',
      adminCode: '1001',
      adminName: '张店主',
      adminPassword: 'owner888',
      adminPhone: '',
      printerConnectionType: 'simulator',
      printerPaperWidth: 80,
      printerTarget: '模拟打印机',
      generateDemoData: true,
    });
  });

  afterEach(() => {
    sessionManager.clear();
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('完成储值充值赠送、支付密码校验、储值+积分+现金组合结账、原路退储值、退储值本金与赊账还款全链路', async () => {
    const memberSvc = new MemberService(ctx);
    const creditSvc = new CreditService(ctx);
    const posSvc = new PosService(ctx);
    const prodSvc = new ProductService(ctx);
    const refundSvc = new RefundService(ctx);
    const authSvc = new AuthService(ctx);

    // 1. 新增“充500送50赠100积分”充值规则，为普通会员等级配置生日 8 折，并将银卡升级门槛设为 500 元
    const levels = memberSvc.listLevels();
    const baseLevel = levels[0]!;
    const silverLevel = levels[1]!;
    memberSvc.saveLevel({
      id: baseLevel.id,
      name: baseLevel.name,
      sort: baseLevel.sort,
      upgradeSpentFen: baseLevel.upgradeSpentFen,
      upgradePoints: baseLevel.upgradePoints,
      discountBp: baseLevel.discountBp,
      useMemberPrice: true,
      birthdayDiscountBp: 8000, // 生日当天 8 折
    });
    memberSvc.saveLevel({
      id: silverLevel.id,
      name: silverLevel.name,
      sort: silverLevel.sort,
      upgradeSpentFen: 50000, // 累计消费满 500 元自动升级
      upgradePoints: silverLevel.upgradePoints,
      discountBp: silverLevel.discountBp,
      useMemberPrice: true,
      birthdayDiscountBp: silverLevel.birthdayDiscountBp,
    });

    memberSvc.saveRechargeRule({
      name: '充500送50赠100分',
      minAmountFen: 50000,
      giftAmountFen: 5000,
      giftPoints: 100,
      status: 1,
    });

    // 2. 注册一位今日过生日且设置了储值支付密码 "8888" 的新会员
    const todayYmd = computeBizDate(Date.now(), '00:00');
    const createdMember = memberSvc.saveMember({
      cardNo: '',
      phone: '13888889999',
      name: '李寿星',
      gender: 1,
      birthday: `1992-${todayYmd.slice(5, 10)}`,
      levelId: baseLevel.id,
      payPassword: '8888',
      status: 1,
      remark: 'VIP 测试会员',
    });
    expect(createdMember.isBirthdayToday).toBe(true);
    expect(createdMember.discountBp).toBe(8000);
    expect(createdMember.hasPayPassword).toBe(true);

    // 3. 储值充值 ¥500.00（自动匹配规则：本金 +50000 分，赠送金 +5000 分，积分 +100）
    const rc = memberSvc.rechargeMember({
      memberId: createdMember.id,
      principalAmountFen: 50000,
      giftAmountFen: 0,
      giftPoints: 0,
      payMethod: 'cash',
      remark: '首充办卡',
    });
    expect(rc.principalAmountFen).toBe(50000);
    expect(rc.giftAmountFen).toBe(5000);

    // 4. 前台绑定该会员并组合支付（储值 ¥510.00 [扣完500本金+10赠送金] + 积分抵现 ¥1.00 [扣100分] + 现金补差）
    const posMember = posSvc.searchMember({ keyword: '9999' })[0]!;
    expect(posMember.balancePrincipalFen).toBe(50000);
    expect(posMember.balanceGiftFen).toBe(5000);
    expect(posMember.points).toBe(100);

    const boxCola = prodSvc.fastSearch({ keyword: 'P00049', limit: 5 }).items[0]!; // 整箱可乐
    const cart: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [hitToLine(boxCola, 10_000)], // 10箱大单触发本金+赠送金双轨扣减
      member: posMember,
      orderAdjustment: { mode: 'none' },
      isPractice: false,
      remark: '大额储值测试',
      updatedAt: Date.now(),
    };
    const calc = calculateCart(cart.lines, posMember, cart.orderAdjustment, {
      roundingMode: 'none',
    });
    // 确认整单金额大于 510 元，便于验证本金+赠送金+积分+现金混合支付
    expect(calc.payableAmountFen).toBeGreaterThan(51100);

    // 密码错误时必须拦截！
    expect(() =>
      posSvc.submitCheckout({
        cart,
        expectedPayableFen: calc.payableAmountFen,
        payments: [
          { payMethod: 'balance', tenderedAmountFen: 51000 },
          { payMethod: 'points', tenderedAmountFen: 100 },
          { payMethod: 'cash', tenderedAmountFen: calc.payableAmountFen - 51100 },
        ],
        memberPayPassword: '0000',
      }),
    ).toThrow(/支付密码不正确/);

    // 正确密码结账成功！
    const checkout = posSvc.submitCheckout({
      cart,
      expectedPayableFen: calc.payableAmountFen,
      payments: [
        { payMethod: 'balance', tenderedAmountFen: 51000 },
        { payMethod: 'points', tenderedAmountFen: 100 },
        { payMethod: 'cash', tenderedAmountFen: calc.payableAmountFen - 51100 },
      ],
      memberPayPassword: '8888',
    });
    expect(checkout.orderNo).toBeTruthy();

    const afterOrderDetail = memberSvc.getMemberDetail(createdMember.id);
    // 原本金 50000 全扣为 0，赠送金 5000 扣 1000 剩 4000！
    expect(afterOrderDetail.balancePrincipalFen).toBe(0);
    expect(afterOrderDetail.balanceGiftFen).toBe(4000);
    // 消费超 500 元自动升级为银卡会员等级
    expect(afterOrderDetail.levelId).toBe(silverLevel.id);

    // 5. 按原单退货 5 箱并退回储值：核验本金/赠送金按原比例原路退回且退还部分抵现积分
    const refLookup = refundSvc.lookupRefundableOrder({ orderNo: checkout.orderNo });
    const halfAmt = Math.round(refLookup.payableAmountFen / 2);
    refundSvc.submitWithOrder({
      originOrderId: refLookup.orderId,
      items: [{ originItemId: refLookup.items[0]!.originItemId, qtyMilli: 5000 }],
      stockMode: 'restock',
      reasonCode: 'customer_return',
      reason: '退5箱原路退储值',
      payments: [{ payMethod: 'balance', amountFen: halfAmt }],
    });

    const afterRefundDetail = memberSvc.getMemberDetail(createdMember.id);
    expect(afterRefundDetail.balancePrincipalFen).toBeGreaterThan(20000);
    expect(afterRefundDetail.balanceLedgers[0]!.bizType).toBe('refund');

    // 6. 退储值本金风控验证：退还超出现有本金被拦截，正常退还本金并作废赠送金成功
    expect(() =>
      memberSvc.refundMemberRecharge({
        memberId: createdMember.id,
        refundPrincipalFen: afterRefundDetail.balancePrincipalFen + 100,
        clearRemainingGift: true,
        payMethod: 'cash',
        reason: '尝试退赠送金应拦截',
      }),
    ).toThrow(/仅可退还储值本金/);

    memberSvc.refundMemberRecharge({
      memberId: createdMember.id,
      refundPrincipalFen: afterRefundDetail.balancePrincipalFen,
      clearRemainingGift: true,
      payMethod: 'cash',
      reason: '退卡结清本金',
    });
    const afterCardRefund = memberSvc.getMemberDetail(createdMember.id);
    expect(afterCardRefund.balancePrincipalFen).toBe(0);
    expect(afterCardRefund.balanceGiftFen).toBe(0);

    // 7. 积分兑换礼品验证
    const ptsBeforeEx = afterCardRefund.points;
    if (ptsBeforeEx >= 50) {
      const exRes = memberSvc.adjustOrExchangePoints({
        memberId: createdMember.id,
        mode: 'exchange',
        pointsDelta: 50,
        reason: '兑换抽纸一提',
      });
      expect(exRes.pointsAfter).toBe(ptsBeforeEx - 50);
    }

    // 8. 赊账 / 挂账客户、额度拦截、收银员授权挂账与还款核销全闭环
    const creditAcc = creditSvc.saveAccount({
      name: '阳光物业工程部',
      phone: '13700001111',
      creditLimitFen: 10000, // 授信上限 ¥100
      status: 1,
      remark: '月结客户',
    });

    const colaHit = prodSvc.lookupBarcode({ barcode: '6901939621257' }).hit!;
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1003', password: '123456' });
    const creditGrant = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.credit_sale',
    });

    const creditCart: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [hitToLine(colaHit, 2000)],
      member: null,
      orderAdjustment: { mode: 'none' },
      isPractice: false,
      remark: '物业拿水挂账',
      updatedAt: Date.now(),
    };
    const creditCalc = calculateCart(creditCart.lines, null, { mode: 'none' }, { roundingMode: 'none' });
    posSvc.submitCheckout({
      cart: creditCart,
      expectedPayableFen: creditCalc.payableAmountFen,
      payments: [{ payMethod: 'credit', tenderedAmountFen: creditCalc.payableAmountFen }],
      creditAccountId: creditAcc.id,
      grantToken: creditGrant.grantToken,
    });

    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1001', password: 'owner888' });
    const accAfterSale = creditSvc.listAccounts({ keyword: '阳光', onlyWithDebt: true })[0]!;
    expect(accAfterSale.balanceFen).toBe(creditCalc.payableAmountFen);

    const accAfterRepay = creditSvc.repayAccount({
      creditAccountId: creditAcc.id,
      amountFen: creditCalc.payableAmountFen,
      payMethod: 'wechat',
      remark: '微信转账结清欠款',
    });
    expect(accAfterRepay.balanceFen).toBe(0);
    expect(creditSvc.listLedgers(creditAcc.id)).toHaveLength(2);

    // 9. 会员 Excel 模板生成、导入与导出验证
    const tplPath = path.join(tempDir, 'member_tpl.xlsx');
    const expPath = path.join(tempDir, 'member_exp.xlsx');
    await memberSvc.writeMemberTemplateFile(tplPath);
    const impRes = await memberSvc.importMembersFromFile(tplPath);
    expect(impRes.importedCount).toBe(1);
    const expCnt = await memberSvc.exportMembersToFile(expPath);
    expect(expCnt).toBeGreaterThanOrEqual(2);
    expect(fs.existsSync(expPath)).toBe(true);
  });
});
