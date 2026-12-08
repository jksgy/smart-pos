/**
 * 第 11 阶段：门店全生命周期端到端（E2E）闭环验收测试
 *
 * 完整串联需求第 11 节要求的真实门店一日营业全流程：
 * 首次建店向导 -> 店长配置满减促销与代金券 -> 收银员登录开班登记备用金 ->
 * 扫码枪扫码 + 电子秤串口协议读重 + 会员查询绑定 + 客显实时同步推送 + 优惠券核销 ->
 * 组合支付（现金找零 + 微信）原子结账与 ESC/POS 小票生成 -> 按原单部分退货回补库存 ->
 * 收银员点钞交接班零误差对账 -> 店长登录执行营业日结锁单 ->
 * 报表中心 5 重交叉核对 100% 吻合 -> 在线 AES-256 加密热备份与完整性自检。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { CartLineInput, CartSnapshot } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { generateUuidV7 } from '@shared/utils/uuid';
import { sessionManager } from '@main/app/session-manager';
import { checkDatabaseIntegrity, closeDatabase, DbContext, initDatabase } from '@main/db/client';
import { PeripheralsService } from '@main/hardware/peripherals-service';
import { AuthService } from '@main/services/auth-service';
import { BackupService } from '@main/services/backup-service';
import { PosService } from '@main/services/pos-service';
import { ProductService } from '@main/services/product-service';
import { PromotionService } from '@main/services/promotion-service';
import { RefundService } from '@main/services/refund-service';
import { ReportService } from '@main/services/report-service';
import { SetupService } from '@main/services/setup-service';
import { ShiftService } from '@main/services/shift-service';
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

describe('第 11 阶段端到端（E2E）验收测试：门店一日营业全生命周期闭环', () => {
  let tempDir: string;
  let ctx: DbContext;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase11-e2e-'));
    const appPaths = initAppPaths(tempDir);
    ctx = initDatabase({
      dbPath: appPaths.dbPath,
      backupDir: appPaths.backupDir,
    });
    sessionManager.clear();

    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '智慧收银旗舰验收店',
      storeShortName: '旗舰店',
      storeAddress: '人民大道 100 号',
      storePhone: '010-88887777',
      receiptFooter: '离柜请当面点清，凭小票7日内退换',
      terminalCode: '01',
      terminalName: '01号主收银台',
      adminCode: '1001',
      adminName: '张店主',
      adminPassword: 'owner888',
      adminPhone: '13800138000',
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

  it('串联登录 -> 开班 -> 扫码/称重/会员/促销/用券 -> 结账打印 -> 客显同步 -> 部分退货 -> 点钞交班 -> 日结锁单 -> 报表核对 -> 加密热备', async () => {
    const authSvc = new AuthService(ctx);
    const prodSvc = new ProductService(ctx);
    const promoSvc = new PromotionService(ctx);
    const posSvc = new PosService(ctx);
    const refundSvc = new RefundService(ctx);
    const shiftSvc = new ShiftService(ctx);
    const reportSvc = new ReportService(ctx);
    const periphSvc = new PeripheralsService(ctx);
    const backupSvc = new BackupService(ctx);

    // 1. 店主配置全场满 60 减 8 活动与一张 5 元预制代金券，并设置电子秤为梅特勒-托利多协议 1.500kg
    const fullReduce = promoSvc.savePromotion({
      name: '开业大促满60减8',
      type: 'full_reduce',
      status: 'active',
      priority: 10,
      stackMode: 'stackable',
      targetType: 'all',
      targetLevelIds: [],
      startAt: null,
      endAt: null,
      weekdays: 127,
      timeRanges: [],
      limitPerOrderMilli: null,
      limitPerMemberMilli: null,
      printName: '满60减8',
      remark: '',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 6000,
          thresholdQtyMilli: null,
          discountAmountFen: 800,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
      scopes: [{ scopeType: 'all', refId: null, groupKey: null, qtyMilli: null }],
    });

    promoSvc.createCoupons({
      customCode: 'E2ECP500',
      prefix: 'CP',
      count: 1,
      faceAmountFen: 500,
      minAmountFen: 3000,
      validFrom: null,
      validTo: null,
    });

    periphSvc.updateScaleConfig({
      enabled: true,
      connectionType: 'simulator',
      protocol: 'toledo',
      port: 'COM3',
      baudRate: 9600,
      simulatedWeightMilli: 1500, // 1.500 kg
      simulatedStable: true,
    });

    // 2. 切换收银员 1003 登录 -> 开班登记备用金 ¥300.00
    authSvc.logout();
    const cashierSession = authSvc.login({
      mode: 'password',
      code: '1003',
      password: '123456',
    });
    expect(cashierSession.employee.code).toBe('1003');
    const activeShift = posSvc.openShift({ openingCashFen: 30000 });
    expect(activeShift.openingCashFen).toBe(30000);

    // 3. 扫码录入整箱可乐 + 德芙巧克力 2 件 + 电子秤读取生鲜称重商品 1.500kg
    const boxCola = prodSvc.fastSearch({ keyword: 'P00049', limit: 5 }).items[0]!;
    const doveChoc = prodSvc.lookupBarcode({ barcode: '6914973604017' }).hit!;
    const weightedItem = prodSvc
      .fastSearch({ keyword: '', limit: 60 })
      .items.find((i) => i.productType === 'weighted');
    expect(weightedItem).toBeDefined();

    const scaleRead = periphSvc.readScaleWeight();
    expect(scaleRead.weightMilli).toBe(1500);

    // 4. 绑定会员 + 核销预制代金券 E2ECP500
    const vipMember = posSvc.searchMember({ keyword: '8001' })[0]!;
    const verifiedCoupon = promoSvc.verifyCouponForPos({
      code: 'E2ECP500',
      currentSubtotalFen: 10000,
    });

    const cartLines = [
      hitToLine(boxCola, 1000),
      hitToLine(doveChoc, 2000),
      hitToLine(weightedItem!, scaleRead.weightMilli),
    ];

    const calc = calculateCart(
      cartLines,
      vipMember,
      { mode: 'none' },
      {
        roundingMode: 'none',
        promotions: [fullReduce],
        appliedCoupons: [verifiedCoupon],
        nowMs: Date.now(),
      },
    );
    expect(calc.promoDiscountFen).toBe(800);
    expect(calc.couponDiscountFen).toBe(500);

    // 推送购物车到双屏 LCD 客显与 VFD 客显
    const shoppingDisplay = periphSvc.pushCustomerDisplayState({
      mode: 'shopping',
      memberName: vipMember.name,
      memberPoints: vipMember.points,
      lines: calc.lines.map((l) => ({
        lineNo: l.lineNo,
        name: l.productName,
        qtyText: '1',
        unitPriceFen: l.effectiveUnitPriceFen,
        amountFen: l.finalAmountFen,
        discountLabel: l.lineDiscountLabel,
      })),
      totalPieceCount: calc.displayPieceCount,
      originalAmountFen: calc.originalAmountFen,
      totalSavedFen: calc.totalSavedFen,
      payableAmountFen: calc.payableAmountFen,
      paidAmountFen: 0,
      changeAmountFen: 0,
      lastOrderNo: null,
    });
    expect(shoppingDisplay.vfdLedMode).toBe('total');

    // 5. 组合支付结账（现金实付 ¥50 找零 ¥10 -> 净现金 ¥40，其余走微信支付）
    const cashNetFen = Math.min(4000, calc.payableAmountFen);
    const wechatFen = calc.payableAmountFen - cashNetFen;
    const cartSnap: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: cartLines,
      member: vipMember,
      orderAdjustment: { mode: 'none' },
      appliedCoupons: [verifiedCoupon],
      isPractice: false,
      remark: 'E2E全链路验收单',
      updatedAt: Date.now(),
    };

    const checkoutOut = posSvc.submitCheckout({
      cart: cartSnap,
      expectedPayableFen: calc.payableAmountFen,
      payments: [
        { payMethod: 'cash', tenderedAmountFen: cashNetFen + 1000 },
        ...(wechatFen > 0 ? [{ payMethod: 'wechat', tenderedAmountFen: wechatFen }] : []),
      ],
    });
    expect(checkoutOut.changeAmountFen).toBe(1000);
    expect(checkoutOut.printPreviewText).toContain('旗舰验收店');
    expect(checkoutOut.printPreviewText).toContain(checkoutOut.orderNo);

    // 结账成功推送找零到客显
    const settledDisplay = periphSvc.pushCustomerDisplayState({
      mode: 'settled',
      memberName: vipMember.name,
      memberPoints: vipMember.points + checkoutOut.pointsEarned,
      lines: [],
      totalPieceCount: calc.displayPieceCount,
      originalAmountFen: calc.originalAmountFen,
      totalSavedFen: calc.totalSavedFen,
      payableAmountFen: checkoutOut.payableAmountFen,
      paidAmountFen: checkoutOut.paidAmountFen,
      changeAmountFen: checkoutOut.changeAmountFen,
      lastOrderNo: checkoutOut.orderNo,
    });
    expect(settledDisplay.vfdLedMode).toBe('change');
    expect(settledDisplay.vfdDigitsText).toBe('10.00');

    // 6. 顾客退回 1 件德芙巧克力（店长刷卡单次授权，按原单部分退货，完好回补库存，现金退回）
    const refundGrant = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.refund_with_order',
    });
    const refundable = refundSvc.lookupRefundableOrder({ orderNo: checkoutOut.orderNo });
    const doveOrderLine = refundable.items.find((it) => it.skuId === doveChoc.skuId)!;
    const singleDoveRefundFen = Math.round(doveOrderLine.originAmountFen / 2);
    const refundRes = refundSvc.submitWithOrder({
      originOrderId: refundable.orderId,
      items: [{ originItemId: doveOrderLine.originItemId, qtyMilli: 1000 }],
      stockMode: 'restock',
      reasonCode: 'customer_return',
      reason: '多买一件退回',
      payments: [{ payMethod: 'cash', amountFen: singleDoveRefundFen }],
      grantToken: refundGrant.grantToken,
    });
    expect(refundRes.refundAmountFen).toBeGreaterThan(0);

    // 7. 收银员交接班：应有钱箱现金 = 备用金 30000 + 现金净收款 - 现金退款，实点零差额交班
    const shiftOverview = shiftSvc.getCurrentShiftOverview();
    const expectedDrawerCash = 30000 + cashNetFen - refundRes.refundAmountFen;
    expect(shiftOverview.expectedCashFen).toBe(expectedDrawerCash);

    const handoverOut = shiftSvc.submitHandover({
      countedCashFen: expectedDrawerCash,
      denominations: { '10000': Math.floor(expectedDrawerCash / 10000) },
      remark: '当班账实完全相符',
    });
    expect(handoverOut.cashDiffFen).toBe(0);

    // 8. 店主 1001 登录 -> 执行今日营业日结锁单 -> 报表中心 5 重交叉对账 100% 吻合 -> AES-256 热备自检
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1001', password: 'owner888' });

    const settlementOut = shiftSvc.executeDailySettlement({ bizDate: shiftOverview.bizDate });
    expect(settlementOut.netAmountFen).toBe(
      checkoutOut.payableAmountFen - refundRes.refundAmountFen,
    );

    const dashboard = reportSvc.getDashboard({
      startDate: shiftOverview.bizDate,
      endDate: shiftOverview.bizDate,
      trendDays: '7',
      cashierId: null,
      terminalId: null,
      categoryId: null,
    });
    expect(dashboard.crossCheck.allMatched).toBe(true);
    expect(dashboard.kpi.netSalesAmountFen).toBe(settlementOut.netAmountFen);
    expect(dashboard.kpi.grossProfitFen).not.toBeNull();

    backupSvc.updatePolicy({
      primaryDir: path.join(tempDir, 'e2e-backups'),
      secondaryDir: '',
      dailyAutoEnabled: true,
      dailyAutoTime: '23:30',
      backupOnSettlement: true,
      backupOnShutdown: true,
      retainCount: 30,
      compress: true,
      encrypt: true,
      newPassword: 'E2E_SafePassword_2026',
    });
    const manualBk = await backupSvc.createBackup({ trigger: 'manual' });
    const verifyBk = backupSvc.verifyBackupFile({
      filePath: manualBk.filePath,
      password: 'E2E_SafePassword_2026',
    });
    expect(verifyBk.integrityCheck).toBe('ok');
    expect(verifyBk.orderCount).toBe(1);
    expect(checkDatabaseIntegrity(ctx).ok).toBe(true);
  });
});
