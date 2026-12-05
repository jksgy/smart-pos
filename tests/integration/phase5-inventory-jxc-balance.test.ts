import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CartLineInput } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { computeBizDate } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import { sessionManager } from '@main/app/session-manager';
import { closeDatabase, DbContext, initDatabase } from '@main/db/client';
import * as schema from '@main/db/schema';
import { AuthService } from '@main/services/auth-service';
import { CatalogService } from '@main/services/catalog-service';
import { PosService } from '@main/services/pos-service';
import { ProductService } from '@main/services/product-service';
import { PurchaseService } from '@main/services/purchase-service';
import { SetupService } from '@main/services/setup-service';
import { StockQueryService } from '@main/services/stock-query-service';
import { StocktakeAndAdjustService } from '@main/services/stocktake-adjust-service';
import { initAppPaths } from '@main/utils/paths';

function toSimpleLine(hit: PosSkuHitDTO, qtyMilli = 1000): CartLineInput {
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

describe('第 5 阶段集成测试：采购加权成本、整箱折算、供应商往来、多人分区盘点冻结、报损报溢、效期预警与进销存100%平衡', () => {
  let ctx: DbContext;
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase5-'));
    initAppPaths(tempDir);
    ctx = initDatabase({ dbPath: ':memory:' });
    sessionManager.clear();

    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '好邻居生鲜便利店',
      storeShortName: '好邻居',
      storeAddress: '商业街1号',
      storePhone: '010-12345678',
      receiptFooter: '谢谢惠顾',
      terminalCode: '01',
      terminalName: '主收银机',
      adminCode: '1001',
      adminName: '李店主',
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

  it('全链路进销存闭环后，所有商品 Σ库存流水变动 100% 严格等于当前库存快照与成本快照', () => {
    const authSvc = new AuthService(ctx);
    const catSvc = new CatalogService(ctx);
    const prodSvc = new ProductService(ctx);
    const purchaseSvc = new PurchaseService(ctx);
    const stAdjSvc = new StocktakeAndAdjustService(ctx);
    const stockQuerySvc = new StockQueryService(ctx);
    const posSvc = new PosService(ctx);

    const suppliers = catSvc.listSuppliers({ keyword: '', includeDisabled: false });
    const sup = suppliers[0]!;

    const colaHit = prodSvc.lookupBarcode({ barcode: '6901939621257' }).hit!; // 期初 120 瓶
    const boxColaHit = prodSvc.fastSearch({ keyword: 'P00049', limit: 5 }).items[0]!; // 1箱=24瓶可乐
    const laysHit = prodSvc.lookupBarcode({ barcode: '6924743910018' }).hit!; // 期初 50 袋

    // 为薯片设置 10 天保质期以验证临期预警
    ctx.db
      .update(schema.product)
      .set({ shelfLifeDays: 10 })
      .where(eq(schema.product.id, laysHit.productId))
      .run();

    // 1. 库管 1004 登录：无查看成本利润权限，库存列表成本字段必须脱敏为 null，但可正常建采购入库单并审核
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1004', password: '123456' });
    const keeperInv = stockQuerySvc.queryInventory({
      page: 1,
      pageSize: 10,
      keyword: '可口可乐',
      alertFilter: 'all',
    });
    expect(keeperInv.summary.totalCostValueFen).toBeNull();
    expect(keeperInv.items[0]!.unitCostFen).toBeNull();

    // 计算一个距离今天仅剩 2 天过期的生产日期（10 天保质期，8 天前生产）
    const todayYmd = computeBizDate(Date.now(), '00:00');
    const eightDaysAgoMs = Date.parse(`${todayYmd}T00:00:00Z`) - 8 * 86_400_000;
    const nearExpProdDate = new Date(eightDaysAgoMs).toISOString().slice(0, 10);

    // 库管创建采购入库单：2 箱可乐（自动折算 48 瓶，每箱 ¥52.80 = 5280 分） + 30 袋薯片（带临期生产日期）
    const poIn = purchaseSvc.savePurchaseOrder({
      type: 'in',
      supplierId: sup.id,
      remark: '周四酒水零食补货',
      items: [
        { skuId: boxColaHit.skuId, qtyMilli: 2000, priceFen: 5280, productionDate: '', remark: '' },
        {
          skuId: laysHit.skuId,
          qtyMilli: 30_000,
          priceFen: 420,
          productionDate: nearExpProdDate,
          remark: '鲜食批次',
        },
      ],
      autoApprove: true,
    });
    expect(poIn.status).toBe('approved');

    // 可乐库存：120 + 2×24 = 168 瓶 (168,000)；薯片库存：50 + 30 = 80 袋 (80,000)
    expect(
      ctx.db.select().from(schema.inventory).where(eq(schema.inventory.skuId, colaHit.skuId)).get()!
        .qty,
    ).toBe(168_000);
    expect(
      ctx.db.select().from(schema.inventory).where(eq(schema.inventory.skuId, laysHit.skuId)).get()!
        .qty,
    ).toBe(80_000);

    // 2. 切换为店主 1001：执行采购退货（CT）+ 供应商结算付款（FK），校验供应商应付余额闭环
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1001', password: 'owner888' });

    const poRet = purchaseSvc.savePurchaseOrder({
      type: 'return',
      supplierId: sup.id,
      remark: '退回 5 袋挤压薯片',
      items: [{ skuId: laysHit.skuId, qtyMilli: 5000, priceFen: 420, productionDate: '', remark: '' }],
      autoApprove: true,
    });
    expect(poRet.status).toBe('approved');

    const payDoc = purchaseSvc.createSupplierPayment({
      supplierId: sup.id,
      amountFen: 10_000, // 支付 ¥100.00
      payMethod: 'bankcard',
      remark: '部分货款转账',
    });
    const supNow = ctx.db.select().from(schema.supplier).where(eq(schema.supplier.id, sup.id)).get()!;
    expect(supNow.payableAmount).toBe(poIn.totalAmountFen - poRet.totalAmountFen - payDoc.amountFen);

    // 3. 发起抽盘单并开启【盘点期间冻结前台销售】
    const st = stAdjSvc.createStocktake({
      scopeType: 'sample',
      sampleSkuIds: [colaHit.skuId, laysHit.skuId],
      freezeSales: true,
      remark: '饮品膨化抽盘',
    });
    expect(st.freezeSales).toBe(true);

    // 盘点冻结期间，收银台尝试销售可乐必须被安全拦截！
    expect(() =>
      posSvc.submitCheckout({
        cart: {
          cartId: generateUuidV7(),
          lines: [toSimpleLine(colaHit, 1000)],
          member: null,
          orderAdjustment: { mode: 'none' },
          isPractice: false,
          remark: '',
          updatedAt: Date.now(),
        },
        expectedPayableFen: colaHit.retailPrice,
        payments: [{ payMethod: 'cash', tenderedAmountFen: colaHit.retailPrice }],
      }),
    ).toThrow(/盘点冻结/);

    // 多人分区扫码累加：前场货架扫 120 瓶可乐 + 后仓扫 2 箱整箱码（48 瓶） + 额外发现盘盈 2 瓶 = 170 瓶（盘盈 +2 瓶）
    stAdjSvc.recordStocktakeScan({
      stocktakeId: st.id,
      skuId: colaHit.skuId,
      qtyMilli: 120_000,
      zone: '前场货架A区',
    });
    stAdjSvc.recordStocktakeScan({
      stocktakeId: st.id,
      skuId: boxColaHit.skuId, // 整箱条码自动按 24 倍累加！
      qtyMilli: 2000,
      zone: '后仓备货区',
    });
    const afterScans = stAdjSvc.recordStocktakeScan({
      stocktakeId: st.id,
      skuId: colaHit.skuId,
      qtyMilli: 2000,
      zone: '收银台冷柜',
    });
    const colaStItem = afterScans.items!.find((i) => i.skuId === colaHit.skuId)!;
    expect(colaStItem.countedQtyMilli).toBe(170_000);
    expect(colaStItem.diffQtyMilli).toBe(2000); // 账面 168，实盘 170，盘盈 +2 瓶

    // 薯片账面 75 袋，人工核定实盘 74 袋（盘亏 -1 袋）
    stAdjSvc.setStocktakeItemCount({
      stocktakeId: st.id,
      skuId: laysHit.skuId,
      countedQtyMilli: 74_000,
      zone: '人工复核',
    });

    const approvedSt = stAdjSvc.approveStocktake({
      stocktakeId: st.id,
      fillUncountedWithBook: true,
    });
    expect(approvedSt.status).toBe('approved');
    expect(approvedSt.profitQtyMilli).toBe(2000);
    expect(approvedSt.lossQtyMilli).toBe(1000);

    // 审核完成后销售冻结自动解除，收银结账恢复畅通！
    const posSale = posSvc.submitCheckout({
      cart: {
        cartId: generateUuidV7(),
        lines: [toSimpleLine(colaHit, 2000)],
        member: null,
        orderAdjustment: { mode: 'none' },
        isPractice: false,
        remark: '盘点解冻后正常销售',
        updatedAt: Date.now(),
      },
      expectedPayableFen: colaHit.retailPrice * 2,
      payments: [{ payMethod: 'cash', tenderedAmountFen: colaHit.retailPrice * 2 }],
    });
    expect(posSale.orderNo).toBeTruthy();

    // 4. 商品报损单（BS）与商品报溢单（BY）
    const dmg = stAdjSvc.saveStockAdjust({
      type: 'damage',
      reasonCode: 'expired',
      remark: '临期下架试吃报损',
      items: [{ skuId: laysHit.skuId, qtyMilli: 2000, remark: '2袋破损' }],
      autoApprove: true,
    });
    expect(dmg.status).toBe('approved');

    const ovf = stAdjSvc.saveStockAdjust({
      type: 'overflow',
      reasonCode: 'other',
      remark: '厂家随箱搭赠多发1瓶',
      items: [{ skuId: colaHit.skuId, qtyMilli: 1000, remark: '' }],
      autoApprove: true,
    });
    expect(ovf.status).toBe('approved');

    // 5. 校验保质期临期预警摘要与筛选（薯片距过期仅剩 2 天）
    const digest = stockQuerySvc.getAlertDigest();
    expect(digest.nearExpiryCount).toBeGreaterThanOrEqual(1);
    const nearPage = stockQuerySvc.queryInventory({
      page: 1,
      pageSize: 20,
      keyword: '',
      alertFilter: 'near_expiry',
    });
    expect(nearPage.items.some((i) => i.skuId === laysHit.skuId)).toBe(true);

    // 6. 终极验收铁律：全店所有商品 进销存台账恒等式（Σ流水变动 === 当前库存快照 & Σ成本变动 === 当前成本快照）100% 平衡！
    const fullCheck = stockQuerySvc.queryInventory({
      page: 1,
      pageSize: 100,
      keyword: '',
      alertFilter: 'all',
    });
    expect(fullCheck.summary.ledgerBalanced).toBe(true);
    expect(fullCheck.summary.unbalancedSkuCount).toBe(0);

    // 查询可乐的完整库存变动台账流水（包含 init / purchase_in / stocktake / sale / overflow）
    const colaLedger = stockQuerySvc.queryInventoryLedger({
      page: 1,
      pageSize: 50,
      skuId: colaHit.skuId,
      keyword: '',
      bizType: '',
      bizDate: '',
    });
    expect(colaLedger.total).toBe(5);
  });
});
