import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { CartLineInput, CartSnapshot } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { generateUuidV7 } from '@shared/utils/uuid';
import { sessionManager } from '@main/app/session-manager';
import { closeDatabase, DbContext, initDatabase } from '@main/db/client';
import * as schema from '@main/db/schema';
import { PosService } from '@main/services/pos-service';
import { ProductService } from '@main/services/product-service';
import { PromotionService } from '@main/services/promotion-service';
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

describe('第 7 阶段集成测试：促销活动 CRUD、3级分类展开、会员累计限购、预制代金券核销与整单全退恢复', () => {
  let ctx: DbContext;
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase7-'));
    initAppPaths(tempDir);
    ctx = initDatabase({ dbPath: ':memory:' });
    sessionManager.clear();

    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '好邻居促销测试店',
      storeShortName: '好邻居',
      storeAddress: '幸福路88号',
      storePhone: '010-88886666',
      receiptFooter: '感谢惠顾',
      terminalCode: '01',
      terminalName: '1号收银机',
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

  it('完成第二件半价+整单满减+预制代金券核销、防重复核销、会员累计限购追踪、防删保护与全退恢复券全闭环', () => {
    const promoSvc = new PromotionService(ctx);
    const prodSvc = new ProductService(ctx);
    const posSvc = new PosService(ctx);
    const refundSvc = new RefundService(ctx);

    const doveChoc = prodSvc.lookupBarcode({ barcode: '6914973604017' }).hit!; // 德芙巧克力 ¥8.90
    const boxCola = prodSvc.fastSearch({ keyword: 'P00049', limit: 5 }).items[0]!; // 整箱可乐

    // 1. 新建两条活动：① 德芙每会员限购 2 件特价 ¥5.00；② 全场满 100 元立减 15 元
    const specialPromo = promoSvc.savePromotion({
      name: '德芙会员限购2件5元特价',
      type: 'special_price',
      status: 'active',
      priority: 10,
      stackMode: 'exclusive',
      targetType: 'member',
      targetLevelIds: [],
      startAt: null,
      endAt: null,
      weekdays: 127,
      timeRanges: [],
      limitPerOrderMilli: null,
      limitPerMemberMilli: 2000, // 每会员活动期内限购 2 件
      printName: '德芙限购特价',
      remark: '',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 500,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
      scopes: [{ scopeType: 'sku', refId: doveChoc.skuId, groupKey: null, qtyMilli: null }],
    });

    const fullReducePromo = promoSvc.savePromotion({
      name: '全场满100减15',
      type: 'full_reduce',
      status: 'active',
      priority: 100,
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

    // 2. 预制生成一张满 50 减 12 的代金券 CP777888，并批量生成 5 张随机券
    promoSvc.createCoupons({
      customCode: 'CP777888',
      prefix: 'CP',
      count: 1,
      faceAmountFen: 1200,
      minAmountFen: 5000,
      validFrom: null,
      validTo: null,
    });
    const batchRes = promoSvc.createCoupons({
      prefix: 'BATCH',
      count: 5,
      faceAmountFen: 500,
      minAmountFen: 0,
      validFrom: null,
      validTo: null,
    });
    expect(batchRes.createdCount).toBe(5);

    const verifiedCoupon = promoSvc.verifyCouponForPos({
      code: 'cp777888',
      currentSubtotalFen: 8000,
    });
    expect(verifiedCoupon.faceAmountFen).toBe(1200);

    // 3. 快速建档绑定一位新会员进行第 1 笔结账：买 2 盒德芙(享特价 ¥5×2=¥10) + 2 箱可乐(超 ¥100 触发满100减15) + 核销 CP777888 减 ¥12
    const posMember = posSvc.quickCreateMember({ phone: '13911112222', name: '王促销' });
    const boot = promoSvc.getPosPromoBootstrap();
    const nowMs = Date.now();

    const cart1: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [hitToLine(doveChoc, 2000), hitToLine(boxCola, 2000)],
      member: posMember,
      orderAdjustment: { mode: 'none' },
      appliedCoupons: [verifiedCoupon],
      isPractice: false,
      remark: '促销+代金券集成验证',
      updatedAt: nowMs,
    };

    const calc1 = calculateCart(cart1.lines, posMember, cart1.orderAdjustment, {
      roundingMode: 'none',
      promotions: boot.promotions,
      appliedCoupons: cart1.appliedCoupons,
      nowMs,
      conflictResolution: boot.conflictResolution,
      memberPromoUsedQtyMap: promoSvc.getMemberPromoUsage({ memberId: posMember.id }),
    });
    expect(calc1.promoDiscountFen).toBe(2 * (doveChoc.retailPrice - 500) + 1500);
    expect(calc1.couponDiscountFen).toBe(1200);

    const out1 = posSvc.submitCheckout({
      cart: cart1,
      expectedPayableFen: calc1.payableAmountFen,
      payments: [{ payMethod: 'cash', tenderedAmountFen: calc1.payableAmountFen }],
    });
    expect(out1.orderNo).toBeTruthy();
    expect(out1.printPreviewText).toContain('满100减15');
    expect(out1.printPreviewText).toContain('CP777888');

    // 核验订单表 promo_discount / coupon_discount 及分摊明细均已落库
    const orderRow1 = ctx.db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, out1.orderId))
      .get()!;
    expect(orderRow1.promoDiscount).toBe(calc1.promoDiscountFen);
    expect(orderRow1.couponDiscount).toBe(1200);

    // 4. 同一张代金券再次查验或提交必须被拦截（已核销状态为 used）
    expect(() => promoSvc.verifyCouponForPos({ code: 'CP777888' })).toThrow(/已被核销使用/);

    // 5. 已产生历史成交订单的促销活动禁止物理删除（保护报表归因完整性）
    expect(() => promoSvc.deletePromotion(fullReducePromo.id)).toThrow(/禁止物理删除/);

    // 6. 同一会员再次购买德芙巧克力时：因前单已用满 2 件限购配额，本单不再享受 ¥5 特价！
    const usageMapAfter = promoSvc.getMemberPromoUsage({ memberId: posMember.id });
    expect(usageMapAfter[specialPromo.id]).toBe(2000);

    const calc2 = calculateCart([hitToLine(doveChoc, 1000)], posMember, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: promoSvc.getPosPromoBootstrap().promotions,
      nowMs: Date.now(),
      memberPromoUsedQtyMap: usageMapAfter,
    });
    // 特价不再触发（promoDiscountFen === 0）
    expect(calc2.promoDiscountFen).toBe(0);

    // 7. 将第 1 笔订单整单全部退货后：预制代金券 CP777888 自动恢复为 unused 可再次使用，会员限购额度也同步释放！
    const refLookup = refundSvc.lookupRefundableOrder({ orderNo: out1.orderNo });
    refundSvc.submitWithOrder({
      originOrderId: refLookup.orderId,
      items: refLookup.items.map((it) => ({
        originItemId: it.originItemId,
        qtyMilli: it.remainingQtyMilli,
      })),
      stockMode: 'restock',
      reasonCode: 'customer_return',
      reason: '整单全退验证恢复预制券与释放会员限购配额',
      payments: [{ payMethod: 'cash', amountFen: refLookup.payableAmountFen }],
    });

    const restoredCoupon = promoSvc.verifyCouponForPos({ code: 'CP777888', currentSubtotalFen: 9000 });
    expect(restoredCoupon.code).toBe('CP777888');
    expect(promoSvc.getMemberPromoUsage({ memberId: posMember.id })[specialPromo.id] ?? 0).toBe(0);
  });
});
