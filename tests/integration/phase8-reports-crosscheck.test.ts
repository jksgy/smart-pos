import fs from 'fs';
import os from 'os';
import path from 'path';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { CartLineInput, CartSnapshot } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { computeBizDate } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import { sessionManager } from '@main/app/session-manager';
import { closeDatabase, DbContext, initDatabase } from '@main/db/client';
import { AuthService } from '@main/services/auth-service';
import { EmployeeService } from '@main/services/employee-service';
import { MemberService } from '@main/services/member-service';
import { PosService } from '@main/services/pos-service';
import { ProductService } from '@main/services/product-service';
import { PromotionService } from '@main/services/promotion-service';
import { PurchaseService } from '@main/services/purchase-service';
import { RefundService } from '@main/services/refund-service';
import { ReportService } from '@main/services/report-service';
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

describe('第 8 阶段集成测试：13 张报表与原始明细 100% 交叉核对一致、毛利权限物理脱敏与 Excel 导出', () => {
  let ctx: DbContext;
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase8-'));
    initAppPaths(tempDir);
    ctx = initDatabase({ dbPath: ':memory:' });
    sessionManager.clear();

    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '好邻居报表测试店',
      storeShortName: '好邻居',
      storeAddress: '中山路100号',
      storePhone: '010-88887777',
      receiptFooter: '欢迎光临',
      terminalCode: '01',
      terminalName: '1号主机',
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

  it('多渠道销售、促销满减、代金券、部分退货、采购入库与储值后，13 张报表交叉核对 100% 一致且无利润权限严格脱敏', async () => {
    const prodSvc = new ProductService(ctx);
    const posSvc = new PosService(ctx);
    const refundSvc = new RefundService(ctx);
    const promoSvc = new PromotionService(ctx);
    const memberSvc = new MemberService(ctx);
    const purchaseSvc = new PurchaseService(ctx);
    const reportSvc = new ReportService(ctx);
    const empSvc = new EmployeeService(ctx);
    const authSvc = new AuthService(ctx);

    const today = computeBizDate(Date.now(), '00:00');
    const cola = prodSvc.lookupBarcode({ barcode: '6914973604017' }).hit!; // 德芙巧克力
    const boxCola = prodSvc.fastSearch({ keyword: 'P00049', limit: 5 }).items[0]!;
    const chips = prodSvc.lookupBarcode({ barcode: '6924743910018' }).hit!;

    // 1. 采购入库一笔并自动审核（验证进销存报表的期间入库量与入库成本）
    purchaseSvc.savePurchaseOrder({
      type: 'in',
      supplierId: 1,
      remark: '报表入库测试',
      items: [
        {
          skuId: chips.skuId,
          qtyMilli: 10_000,
          priceFen: 480,
          productionDate: '',
          remark: '',
        },
      ],
      autoApprove: true,
    });

    // 2. 开启全场满 100 减 15 促销 + 创建预制券 RP10 (¥10)
    promoSvc.savePromotion({
      name: '报表测试满100减15',
      type: 'full_reduce',
      status: 'active',
      priority: 50,
      stackMode: 'exclusive',
      targetType: 'all',
      targetLevelIds: [],
      startAt: null,
      endAt: null,
      weekdays: 127,
      timeRanges: [],
      limitPerOrderMilli: null,
      limitPerMemberMilli: null,
      printName: '满100减15',
      remark: '',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 10000,
          thresholdQtyMilli: null,
          discountAmountFen: 1500,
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
      customCode: 'RP10',
      prefix: 'RP',
      count: 1,
      faceAmountFen: 1000,
      minAmountFen: 5000,
      validFrom: null,
      validTo: null,
    });
    const cpDto = promoSvc.verifyCouponForPos({ code: 'RP10' });

    // 3. 新建会员并储值充值 ¥300（现金收款）
    const newMem = posSvc.quickCreateMember({ phone: '13600008888', name: '赵报表' });
    memberSvc.rechargeMember({
      memberId: newMem.id,
      principalAmountFen: 30000,
      giftAmountFen: 2000,
      giftPoints: 50,
      payMethod: 'cash',
      remark: '报表充值核对',
    });
    const refreshedMem = posSvc.searchMember({ keyword: '8888' })[0]!;

    // 4. 第 1 笔正式订单（会员 + 满减 + 代金券 + 储值与现金组合支付）
    const boot = promoSvc.getPosPromoBootstrap();
    const now1 = Date.now();
    const cart1: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [hitToLine(boxCola, 2000), hitToLine(cola, 2000)],
      member: refreshedMem,
      orderAdjustment: { mode: 'none' },
      appliedCoupons: [cpDto],
      isPractice: false,
      remark: '会员促销订单',
      updatedAt: now1,
    };
    const calc1 = calculateCart(cart1.lines, refreshedMem, cart1.orderAdjustment, {
      roundingMode: 'none',
      promotions: boot.promotions,
      appliedCoupons: cart1.appliedCoupons,
      nowMs: now1,
    });
    const order1 = posSvc.submitCheckout({
      cart: cart1,
      expectedPayableFen: calc1.payableAmountFen,
      payments: [
        { payMethod: 'balance', tenderedAmountFen: 5000 },
        { payMethod: 'cash', tenderedAmountFen: calc1.payableAmountFen - 5000 },
      ],
    });

    // 5. 第 2 笔正式订单（散客 + 微信收款）
    const now2 = Date.now();
    const cart2: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [hitToLine(chips, 3000)],
      member: null,
      orderAdjustment: { mode: 'none' },
      isPractice: false,
      remark: '散客微信订单',
      updatedAt: now2,
    };
    const calc2 = calculateCart(cart2.lines, null, cart2.orderAdjustment, {
      roundingMode: 'none',
      promotions: boot.promotions,
      nowMs: now2,
    });
    posSvc.submitCheckout({
      cart: cart2,
      expectedPayableFen: calc2.payableAmountFen,
      payments: [{ payMethod: 'wechat', tenderedAmountFen: calc2.payableAmountFen }],
    });

    // 6. 第 3 笔练习模式订单（必须被全部正式统计报表 100% 排除）
    const cartPractice: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [hitToLine(chips, 5000)],
      member: null,
      orderAdjustment: { mode: 'none' },
      isPractice: true,
      remark: '练习单不入报表',
      updatedAt: Date.now(),
    };
    const calcPractice = calculateCart(cartPractice.lines, null, cartPractice.orderAdjustment, {
      roundingMode: 'none',
      promotions: boot.promotions,
      nowMs: Date.now(),
    });
    posSvc.submitCheckout({
      cart: cartPractice,
      expectedPayableFen: calcPractice.payableAmountFen,
      payments: [{ payMethod: 'cash', tenderedAmountFen: calcPractice.payableAmountFen }],
    });

    // 7. 对第 1 笔订单发生 1 件巧克力的部分退货（原因 quality_issue，现金退回）
    const refLookup = refundSvc.lookupRefundableOrder({ orderNo: order1.orderNo });
    const chocOriginItem = refLookup.items.find((i) => i.skuId === cola.skuId)!;
    const partialRefundAmt = Math.round(chocOriginItem.originAmountFen / 2);
    refundSvc.submitWithOrder({
      originOrderId: refLookup.orderId,
      items: [{ originItemId: chocOriginItem.originItemId, qtyMilli: 1000 }],
      stockMode: 'restock',
      reasonCode: 'quality_issue',
      reason: '包装压痕退1件',
      payments: [{ payMethod: 'cash', amountFen: partialRefundAmt }],
    });

    // ==================== 全方位多表交叉核对断言 ====================
    const baseFilter = {
      startDate: today,
      endDate: today,
      cashierId: null,
      terminalId: null,
      categoryId: null,
    };

    const dash = reportSvc.getDashboard({ ...baseFilter, trendDays: '7' });
    const salesDetail = reportSvc.getSalesDetailReport({ ...baseFilter, page: 1, pageSize: 50 });
    const prodRankFast = reportSvc.getProductRankingReport({
      ...baseFilter,
      orderBy: 'amount',
      topN: 50,
      slowMovingDays: 30,
    });
    const prodRankByTerminal = reportSvc.getProductRankingReport({
      ...baseFilter,
      terminalId: 1,
      orderBy: 'amount',
      topN: 50,
      slowMovingDays: 30,
    });
    const catSales = reportSvc.getCategorySalesReport(baseFilter);
    const cashierPerf = reportSvc.getCashierPerformanceReport(baseFilter);
    const paySum = reportSvc.getPaymentSummaryReport(baseFilter);
    const shiftRep = reportSvc.getShiftAndSettlementReport(baseFilter);
    const refundRep = reportSvc.getRefundAnalysisReport(baseFilter);
    const profitByProd = reportSvc.getGrossProfitReport({ ...baseFilter, groupBy: 'product' });
    const profitByCat = reportSvc.getGrossProfitReport({ ...baseFilter, groupBy: 'category' });
    const profitByDate = reportSvc.getGrossProfitReport({ ...baseFilter, groupBy: 'date' });
    const jxcRep = reportSvc.getInventoryJxcReport({ ...baseFilter, page: 1, pageSize: 200 });
    const memRep = reportSvc.getMemberReport(baseFilter);
    const promoRep = reportSvc.getPromotionEffectReport(baseFilter);

    // A. 5 重系统内置交叉自检必须 100% 通过
    expect(dash.crossCheck.allMatched).toBe(true);
    for (const c of dash.crossCheck.checks) {
      expect(c.diff).toBe(0);
      expect(c.passed).toBe(true);
    }

    // B. 练习单已排除，正式订单数严格为 2 单，退货单数严格为 1 单
    const expectedTotalSales = calc1.payableAmountFen + calc2.payableAmountFen;
    expect(dash.kpi.orderCount).toBe(2);
    expect(dash.kpi.salesAmountFen).toBe(expectedTotalSales);
    expect(salesDetail.totalOrders).toBe(2);
    expect(salesDetail.sumPayableFen).toBe(expectedTotalSales);
    expect(paySum.totalSalesFen).toBe(expectedTotalSales);
    expect(cashierPerf.rows.reduce((s, r) => s + r.salesAmountFen, 0)).toBe(expectedTotalSales);

    // C. 退货总额跨 4 张报表完全一致
    expect(dash.kpi.refundAmountFen).toBe(partialRefundAmt);
    expect(refundRep.totalRefundAmountFen).toBe(partialRefundAmt);
    expect(paySum.totalRefundFen).toBe(partialRefundAmt);
    expect(refundRep.byReason[0]?.reasonCode).toBe('quality_issue');

    // D. 商品排行预聚合快速路径 vs 终端明细聚合路径 100% 分毫不差
    const fastNetSum = prodRankFast.topItems.reduce((s, i) => s + i.netAmountFen, 0);
    const termNetSum = prodRankByTerminal.topItems.reduce((s, i) => s + i.netAmountFen, 0);
    expect(fastNetSum).toBe(expectedTotalSales - partialRefundAmt);
    expect(termNetSum).toBe(fastNetSum);
    expect(prodRankFast.slowMovingItems.length).toBeGreaterThan(10); // 未售出的演示商品进入滞销清单

    // E. 分类报表、单品毛利报表、按日毛利报表的净销售额与总毛利额完全一致
    expect(catSales.totalNetAmountFen).toBe(fastNetSum);
    expect(profitByProd.totalNetSalesFen).toBe(fastNetSum);
    expect(profitByCat.totalNetSalesFen).toBe(fastNetSum);
    expect(profitByDate.totalNetSalesFen).toBe(fastNetSum);
    expect(profitByProd.totalGrossProfitFen).toBe(dash.kpi.grossProfitFen);
    expect(profitByCat.totalGrossProfitFen).toBe(dash.kpi.grossProfitFen);
    expect(profitByDate.totalGrossProfitFen).toBe(dash.kpi.grossProfitFen);

    // F. 进销存报表所有 SKU 均满足「期初 + 入库 − 出库 === 期末」
    expect(jxcRep.allBalanced).toBe(true);
    expect(jxcRep.rows.every((r) => r.balanced)).toBe(true);

    // G. 会员报表：会员消费 + 散客消费 === 销售总额，充值本金 === 30000 分
    expect(memRep.memberSalesFen + memRep.guestSalesFen).toBe(expectedTotalSales);
    expect(memRep.periodRechargePrincipalFen).toBe(30000);
    expect(paySum.totalRechargeFen).toBe(30000);
    expect(shiftRep.shifts.length).toBeGreaterThanOrEqual(1);

    // H. 促销效果报表：满减 1500 分 + 代金券 1000 分 准确归集
    expect(promoRep.totalPromoDiscountFen).toBe(1500);
    expect(promoRep.totalCouponDiscountFen).toBe(1000);

    // I. Excel 导出真实写入并回读核验
    const excelOutPath = path.join(tempDir, 'gross_profit_export.xlsx');
    const exportedCount = await reportSvc.exportReportToFile(
      {
        ...baseFilter,
        reportKind: 'gross_profit',
        groupBy: 'product',
        orderBy: 'amount',
        topN: 50,
        slowMovingDays: 30,
      },
      excelOutPath,
    );
    expect(exportedCount).toBe(profitByProd.rows.length);
    const wbCheck = new ExcelJS.Workbook();
    await wbCheck.xlsx.readFile(excelOutPath);
    expect(wbCheck.worksheets[0]?.name).toBe('毛利分析报表');

    // ==================== RBAC 毛利与成本权限物理脱敏验证 ====================
    // 新建自定义角色（仅拥有报表查看权限，不含 report.profit.view）
    const limitedRole = empSvc.saveRole({
      code: 'report_viewer_no_profit',
      name: '普通运营专员(无利润权限)',
      maxDiscountBp: 10000,
      remark: '测试成本毛利物理脱敏',
      permissionCodes: [
        'admin.access',
        'report.dashboard.view',
        'report.sales.view',
        'report.stock.view',
        'report.export',
      ],
    });
    empSvc.createEmployee({
      code: '2009',
      name: '小陈',
      password: 'chen1234',
      roleId: limitedRole.id,
      phone: '',
      maxDiscountBp: null,
      status: 1,
    });

    authSvc.logout();
    authSvc.login({ mode: 'password', code: '2009', password: 'chen1234' });

    const maskedDash = reportSvc.getDashboard({ ...baseFilter, trendDays: '7' });
    expect(maskedDash.meta.canViewProfit).toBe(false);
    expect(maskedDash.kpi.grossProfitFen).toBeNull();
    expect(maskedDash.kpi.netCostFen).toBeNull();
    expect(maskedDash.kpi.grossMarginBp).toBeNull();
    expect(maskedDash.trend.every((t) => t.grossProfitFen === null)).toBe(true);

    const maskedRank = reportSvc.getProductRankingReport({
      ...baseFilter,
      orderBy: 'profit',
      topN: 20,
      slowMovingDays: 30,
    });
    expect(maskedRank.topItems.every((i) => i.grossProfitFen === null && i.netCostFen === null)).toBe(
      true,
    );

    const maskedJxc = reportSvc.getInventoryJxcReport({ ...baseFilter, page: 1, pageSize: 50 });
    expect(maskedJxc.totalClosingCostFen).toBeNull();
    expect(maskedJxc.rows.every((r) => r.closingCostFen === null)).toBe(true);

    // 直接访问毛利报表或导出毛利 Excel 必须被拒绝
    expect(() => reportSvc.getGrossProfitReport({ ...baseFilter, groupBy: 'product' })).toThrow();
    await expect(
      reportSvc.exportReportToFile(
        {
          ...baseFilter,
          reportKind: 'gross_profit',
          groupBy: 'product',
          orderBy: 'amount',
          topN: 50,
          slowMovingDays: 30,
        },
        path.join(tempDir, 'denied.xlsx'),
      ),
    ).rejects.toThrow();
  });
});
