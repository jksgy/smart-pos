import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { CartLineInput, CartSnapshot } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { generateUuidV7 } from '@shared/utils/uuid';
import { sessionManager } from '@main/app/session-manager';
import { closeDatabase, DbContext, initDatabase } from '@main/db/client';
import * as schema from '@main/db/schema';
import { AuthService } from '@main/services/auth-service';
import { PosService } from '@main/services/pos-service';
import { ProductService } from '@main/services/product-service';
import { RefundService } from '@main/services/refund-service';
import { SetupService } from '@main/services/setup-service';
import { ShiftService } from '@main/services/shift-service';
import { initAppPaths } from '@main/utils/paths';

function hitToCartLine(hit: PosSkuHitDTO, qtyMilli = 1000): CartLineInput {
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

describe('第 4 阶段集成测试：按原单部分/多次退货、无原单授权退货、残次转报损、班次100%对账交接与日结锁单', () => {
  let ctx: DbContext;
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase4-'));
    initAppPaths(tempDir);
    ctx = initDatabase({ dbPath: ':memory:' });
    sessionManager.clear();

    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '好邻居社区超市',
      storeShortName: '好邻居',
      storeAddress: '幸福大街88号',
      storePhone: '010-88886666',
      receiptFooter: '欢迎光临',
      terminalCode: '01',
      terminalName: '1号收银机',
      adminCode: '1001',
      adminName: '王店主',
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

  it('验证退货库存/积分回扣、残次自动生成报损单、当班订单与退货100%对账一致、交接班长短款与日结锁单', () => {
    const authSvc = new AuthService(ctx);
    const posSvc = new PosService(ctx);
    const prodSvc = new ProductService(ctx);
    const refundSvc = new RefundService(ctx);
    const shiftSvc = new ShiftService(ctx);

    // 1. 收银员 1003 登录并登记开班备用金 ¥200.00 (20000 分)
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1003', password: '123456' });
    posSvc.openShift({ openingCashFen: 20000 });

    const colaHit = prodSvc.lookupBarcode({ barcode: '6901939621257' }).hit!; // 期初 120 瓶
    const laysHit = prodSvc.lookupBarcode({ barcode: '6924743910018' }).hit!; // 期初 50 袋
    const boxColaHit = prodSvc.fastSearch({ keyword: 'P00049', limit: 5 }).items[0]!; // 1箱=24瓶可乐
    const comboHit = prodSvc.fastSearch({ keyword: 'P00050', limit: 5 }).items[0]!; // 1份=1可乐+1薯片
    const vipMember = posSvc.searchMember({ keyword: '8001' })[0]!;
    const initMemberPoints = vipMember.points;

    // 2. 成交订单 #1（金卡会员，组合支付：现金 + 微信）：3瓶可乐 + 1箱可乐(24瓶) + 1份组合装(1可乐+1薯片)
    const cart1: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [
        hitToCartLine(colaHit, 3000),
        hitToCartLine(boxColaHit, 1000),
        hitToCartLine(comboHit, 1000),
      ],
      member: vipMember,
      orderAdjustment: { mode: 'none' },
      isPractice: false,
      remark: '会员大单',
      updatedAt: Date.now(),
    };
    const calc1 = calculateCart(cart1.lines, cart1.member, cart1.orderAdjustment, {
      roundingMode: 'none',
    });
    const cashPartOrder1 = 3000; // ¥30.00 现金
    const wechatPartOrder1 = calc1.payableAmountFen - cashPartOrder1;
    const out1 = posSvc.submitCheckout({
      cart: cart1,
      expectedPayableFen: calc1.payableAmountFen,
      payments: [
        { payMethod: 'cash', tenderedAmountFen: 5000 }, // 实收50找20，净入账 3000 分
        { payMethod: 'wechat', tenderedAmountFen: wechatPartOrder1 },
      ],
    });
    expect(out1.changeAmountFen).toBe(2000);
    expect(out1.pointsEarned).toBeGreaterThan(0);

    // 校验销售后库存：可乐扣减 3 + 24 + 1 = 28 瓶 -> 剩余 92 瓶 (92000)；薯片扣减 1 袋 -> 剩余 49 袋 (49000)
    expect(
      ctx.db.select().from(schema.inventory).where(eq(schema.inventory.skuId, colaHit.skuId)).get()!
        .qty,
    ).toBe(92000);
    expect(
      ctx.db.select().from(schema.inventory).where(eq(schema.inventory.skuId, laysHit.skuId)).get()!
        .qty,
    ).toBe(49000);

    // 3. 成交订单 #2（散客纯现金）：2 袋薯片
    const cart2: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [hitToCartLine(laysHit, 2000)],
      member: null,
      orderAdjustment: { mode: 'none' },
      isPractice: false,
      remark: '散客现金单',
      updatedAt: Date.now(),
    };
    const calc2 = calculateCart(cart2.lines, null, { mode: 'none' }, { roundingMode: 'none' });
    const out2 = posSvc.submitCheckout({
      cart: cart2,
      expectedPayableFen: calc2.payableAmountFen,
      payments: [{ payMethod: 'cash', tenderedAmountFen: calc2.payableAmountFen }],
    });

    // 4. 成交练习订单 #3（验证练习单绝不混入班次对账与日结）
    const practiceCart: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [hitToCartLine(colaHit, 5000)],
      member: null,
      orderAdjustment: { mode: 'none' },
      isPractice: true,
      remark: '新手练习单',
      updatedAt: Date.now(),
    };
    const calcPrac = calculateCart(
      practiceCart.lines,
      null,
      { mode: 'none' },
      { roundingMode: 'none' },
    );
    posSvc.submitCheckout({
      cart: practiceCart,
      expectedPayableFen: calcPrac.payableAmountFen,
      payments: [{ payMethod: 'cash', tenderedAmountFen: calcPrac.payableAmountFen }],
    });

    // 5. 收银员查询订单 #1 可退详情，无授权直接提交退货应被拦截
    const order1Lookup = refundSvc.lookupRefundableOrder({ orderNo: out1.orderNo });
    expect(order1Lookup.items).toHaveLength(3);
    const colaOrderItem = order1Lookup.items[0]!;

    expect(() =>
      refundSvc.submitWithOrder({
        originOrderId: order1Lookup.orderId,
        items: [{ originItemId: colaOrderItem.originItemId, qtyMilli: 1000 }],
        stockMode: 'restock',
        reasonCode: 'customer_return',
        reason: '多买一瓶',
        payments: [
          { payMethod: 'cash', amountFen: Math.round(colaOrderItem.originAmountFen / 3) },
        ],
      }),
    ).toThrow(/权限/);

    // 6. 店长刷卡授权 -> 第 1 次部分退货（退 1 瓶可乐，良品回库，现金退款）
    const grant1 = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.refund_with_order',
    });
    const firstColaRefundAmt = Math.round(colaOrderItem.originAmountFen / 3);
    const refRes1 = refundSvc.submitWithOrder({
      originOrderId: order1Lookup.orderId,
      items: [{ originItemId: colaOrderItem.originItemId, qtyMilli: 1000 }],
      stockMode: 'restock',
      reasonCode: 'customer_return',
      reason: '退1瓶可乐',
      payments: [{ payMethod: 'cash', amountFen: firstColaRefundAmt }],
      grantToken: grant1.grantToken,
    });
    expect(refRes1.drawerOpened).toBe(true);
    expect(
      ctx.db.select().from(schema.inventory).where(eq(schema.inventory.skuId, colaHit.skuId)).get()!
        .qty,
    ).toBe(93000); // 92 + 1 = 93 瓶

    // 7. 店长再次授权 -> 第 2 次将订单 #1 剩余全部商品退清（2瓶可乐 + 1箱24瓶 + 1份套餐，良品回库，微信退款）
    const afterFirstLookup = refundSvc.lookupRefundableOrder({ orderNo: out1.orderNo });
    expect(afterFirstLookup.status).toBe('part_refunded');

    const grant2 = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.refund_with_order',
    });
    const remainRefundAmt = afterFirstLookup.remainingRefundableAmountFen;
    const refRes2 = refundSvc.submitWithOrder({
      originOrderId: afterFirstLookup.orderId,
      items: afterFirstLookup.items.map((it) => ({
        originItemId: it.originItemId,
        qtyMilli: it.remainingQtyMilli,
      })),
      stockMode: 'restock',
      reasonCode: 'customer_return',
      reason: '剩余全部退清',
      payments: [{ payMethod: 'wechat', amountFen: remainRefundAmt }],
      grantToken: grant2.grantToken,
    });

    // 验证两次退货金额累计严格等于原单实付，原单变为 refunded，组合与整箱库存完整回补到 120 瓶，会员本单积分全部扣回
    expect(refRes1.refundAmountFen + refRes2.refundAmountFen).toBe(calc1.payableAmountFen);
    const finalOrder1 = refundSvc.lookupRefundableOrder({ orderNo: out1.orderNo });
    expect(finalOrder1.status).toBe('refunded');
    expect(
      ctx.db.select().from(schema.inventory).where(eq(schema.inventory.skuId, colaHit.skuId)).get()!
        .qty,
    ).toBe(120000);

    const memberNow = ctx.db
      .select()
      .from(schema.member)
      .where(eq(schema.member.id, vipMember.id))
      .get()!;
    expect(memberNow.points).toBe(initMemberPoints);

    // 8. 订单 #2 退 1 袋薯片并选择【残次直接转报损 (damage)】：可售库存保持 48 袋不变，且自动生成已审核报损单
    const order2Lookup = refundSvc.lookupRefundableOrder({ orderNo: out2.orderNo });
    const laysOrderItem = order2Lookup.items[0]!;
    const oneBagAmt = Math.round(laysOrderItem.originAmountFen / 2);
    const grant3 = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.refund_with_order',
    });
    const refRes3 = refundSvc.submitWithOrder({
      originOrderId: order2Lookup.orderId,
      items: [{ originItemId: laysOrderItem.originItemId, qtyMilli: 1000 }],
      stockMode: 'damage',
      reasonCode: 'broken',
      reason: '袋子漏气残次退回',
      payments: [{ payMethod: 'cash', amountFen: oneBagAmt }],
      grantToken: grant3.grantToken,
    });

    // 薯片：期初50 -> 订单1套餐扣1(49) -> 订单1全退回1(50) -> 订单2买2(48) -> 残次退1转报损(仍为48)
    expect(
      ctx.db.select().from(schema.inventory).where(eq(schema.inventory.skuId, laysHit.skuId)).get()!
        .qty,
    ).toBe(48000);
    const damageDocs = ctx.db.select().from(schema.stockAdjust).all();
    expect(damageDocs).toHaveLength(1);
    expect(damageDocs[0]!.type).toBe('damage');
    expect(damageDocs[0]!.status).toBe('approved');

    // 9. 无原单退货（店长授权） + 重打退货单
    const grant4 = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.refund_without_order',
    });
    const refRes4 = refundSvc.submitWithoutOrder({
      items: [
        {
          skuId: colaHit.skuId,
          barcode: colaHit.primaryBarcode,
          productName: colaHit.name,
          specText: colaHit.specText,
          isWeighted: false,
          qtyMilli: 1000,
          refundAmountFen: 300,
        },
      ],
      stockMode: 'no_restock',
      reasonCode: 'without_receipt',
      reason: '熟客瓶盖异议退差补偿',
      payments: [{ payMethod: 'cash', amountFen: 300 }],
      isPractice: false,
      grantToken: grant4.grantToken,
    });
    const reprintRef = refundSvc.reprintRefund({ refundNo: refRes4.refundNo });
    expect(reprintRef.previewText).toContain('重 打 退 货 单');

    // 10. 核对当班实时总览：与原始正式订单/退货单 100% 严丝合缝！
    const overview = shiftSvc.getCurrentShiftOverview();
    const expectedTotalSales = calc1.payableAmountFen + calc2.payableAmountFen;
    const expectedTotalRefunds =
      refRes1.refundAmountFen +
      refRes2.refundAmountFen +
      refRes3.refundAmountFen +
      refRes4.refundAmountFen;
    const expectedCashSales = cashPartOrder1 + calc2.payableAmountFen;
    const expectedCashRefund = refRes1.refundAmountFen + refRes3.refundAmountFen + refRes4.refundAmountFen;
    const expectedCashInDrawer = 20000 + expectedCashSales - expectedCashRefund;

    expect(overview.orderCount).toBe(2); // 练习单自动排除
    expect(overview.salesAmountFen).toBe(expectedTotalSales);
    expect(overview.refundCount).toBe(4);
    expect(overview.refundAmountFen).toBe(expectedTotalRefunds);
    expect(overview.netSalesAmountFen).toBe(expectedTotalSales - expectedTotalRefunds);
    expect(overview.expectedCashFen).toBe(expectedCashInDrawer);

    // 11. 未交班前尝试执行营业日结 -> 必须拦截！
    const settleGrantEarly = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.daily_settlement',
    });
    expect(() =>
      shiftSvc.executeDailySettlement({
        bizDate: overview.bizDate,
        grantToken: settleGrantEarly.grantToken,
      }),
    ).toThrow(/未交班/);

    // 收银员预览营业日结时，利润与成本字段必须脱敏为 null
    const cashierPreview = shiftSvc.previewDailySettlement({ bizDate: overview.bizDate });
    expect(cashierPreview.grossProfitFen).toBeNull();
    expect(cashierPreview.costAmountFen).toBeNull();

    // 12. 执行交接班（模拟实点现金短款 ¥1.00 = -100 分）并重打交班单
    const handoverRes = shiftSvc.submitHandover({
      countedCashFen: expectedCashInDrawer - 100,
      denominations: { '10000': 2 },
      remark: '找零少收1元硬币',
    });
    expect(handoverRes.cashDiffFen).toBe(-100);
    expect(handoverRes.printPreviewText).toContain('短款(-¥1.00)');

    const reprintedShift = shiftSvc.reprintShift(handoverRes.shiftId);
    expect(reprintedShift.previewText).toContain('重 打 交 班 单');

    // 13. 切换为店主 1001 登录：查看毛利可见的日结预览 -> 执行营业日结锁单
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1001', password: 'owner888' });

    const ownerPreview = shiftSvc.previewDailySettlement({ bizDate: overview.bizDate });
    expect(ownerPreview.openShiftCount).toBe(0);
    expect(ownerPreview.closedShiftCount).toBe(1);
    expect(ownerPreview.grossProfitFen).not.toBeNull();
    expect(ownerPreview.cashDiffFen).toBe(-100);

    const settledRes = shiftSvc.executeDailySettlement({ bizDate: overview.bizDate });
    expect(settledRes.netAmountFen).toBe(expectedTotalSales - expectedTotalRefunds);
    expect(settledRes.printPreviewText).toContain('营 业 日 结 汇 总 单');

    // 14. 验证日结锁单保护：该营业日禁止再结账或开新班次或新增退货单
    expect(() => posSvc.openShift({ openingCashFen: 10000 })).toThrow(/日结锁定/);
    expect(() =>
      posSvc.submitCheckout({
        cart: {
          cartId: generateUuidV7(),
          lines: [hitToCartLine(colaHit, 1000)],
          member: null,
          orderAdjustment: { mode: 'none' },
          isPractice: false,
          remark: '',
          updatedAt: Date.now(),
        },
        expectedPayableFen: colaHit.retailPrice,
        payments: [{ payMethod: 'cash', tenderedAmountFen: colaHit.retailPrice }],
      }),
    ).toThrow(/日结锁定/);

    expect(() =>
      refundSvc.submitWithoutOrder({
        items: [
          {
            skuId: colaHit.skuId,
            barcode: colaHit.primaryBarcode,
            productName: colaHit.name,
            specText: '',
            isWeighted: false,
            qtyMilli: 1000,
            refundAmountFen: 300,
          },
        ],
        stockMode: 'no_restock',
        reasonCode: 'without_receipt',
        reason: '测试锁单拦截',
        payments: [{ payMethod: 'cash', amountFen: 300 }],
        isPractice: false,
      }),
    ).toThrow(/日结锁定/);

    // 15. 后台分页查询接口核验
    const salesPage = shiftSvc.querySalesOrders({
      page: 1,
      pageSize: 20,
      keyword: '',
      bizDate: overview.bizDate,
      includePractice: false,
    });
    expect(salesPage.total).toBe(2);

    const refundPage = shiftSvc.queryRefundOrders({
      page: 1,
      pageSize: 20,
      keyword: '',
      bizDate: overview.bizDate,
      includePractice: false,
    });
    expect(refundPage.total).toBe(4);

    const shiftPage = shiftSvc.queryShiftHistory({
      page: 1,
      pageSize: 20,
      keyword: '',
      bizDate: overview.bizDate,
      includePractice: true,
    });
    expect(shiftPage.total).toBe(1);
    expect(shiftPage.items[0]!.settled).toBe(true);
  });
});
