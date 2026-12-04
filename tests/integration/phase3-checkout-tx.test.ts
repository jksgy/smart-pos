import fs from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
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
import { SettingService } from '@main/services/setting-service';
import { SetupService } from '@main/services/setup-service';
import { initAppPaths } from '@main/utils/paths';

function hitToCartLine(hit: PosSkuHitDTO, qtyMilli = 1000, isGift = false): CartLineInput {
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
    isGift,
    manualUnitPriceFen: null,
    manualDiscountBp: null,
    fixedWeightedAmountFen: null,
    priceChangedBy: null,
  };
}

describe('第 3 阶段集成测试：收银结账原子事务、拆零/组合扣库存、挂单持久化、防重幂等、异常回滚与小票打印', () => {
  let ctx: DbContext;
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase3-'));
    initAppPaths(tempDir);
    ctx = initDatabase({ dbPath: ':memory:' });
    sessionManager.clear();

    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '好邻居收银测试店',
      storeShortName: '好邻居',
      storeAddress: '人民路100号',
      storePhone: '010-66668888',
      receiptFooter: '凭小票7日内退换',
      terminalCode: '01',
      terminalName: '1号主收银台',
      adminCode: '1001',
      adminName: '张店主',
      adminPassword: 'owner888',
      adminPhone: '',
      printerConnectionType: 'simulator',
      printerPaperWidth: 80,
      printerTarget: '模拟80mm热敏打印机',
      generateDemoData: true,
    });
  });

  afterEach(() => {
    sessionManager.clear();
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('完成 10+ 笔多挂单取单、拆零整箱+组合套餐混合结账、组合支付找零、小票打印重打及防重复提交验证', async () => {
    const posSvc = new PosService(ctx);
    const prodSvc = new ProductService(ctx);
    const authSvc = new AuthService(ctx);

    // 切换为收银员 1003 上班并登记 200 元备用金
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1003', password: '123456' });
    const shift = posSvc.openShift({ openingCashFen: 20000 });
    expect(shift.openingCashFen).toBe(20000);

    // 1. 收银员遇到未知条码 -> 店长单次授权现场快速建档
    const grant = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.quick_create_product',
    });
    const newProdHit = posSvc.quickCreateProduct({
      barcode: '6988888000019',
      name: '现场新到网红冰茶',
      retailPriceFen: 450,
      unitName: '瓶',
      isWeighted: false,
      grantToken: grant.grantToken,
    });
    expect(newProdHit.retailPrice).toBe(450);

    // 2. 连续挂单 11 笔（验证需求 >= 10 笔挂单能力）并取回第 1 笔
    let firstSuspendId = '';
    for (let i = 1; i <= 11; i++) {
      const snap: CartSnapshot = {
        cartId: generateUuidV7(),
        lines: [hitToCartLine(newProdHit, i * 1000)],
        member: null,
        orderAdjustment: { mode: 'none' },
        isPractice: false,
        remark: `挂单顾客#${i}`,
        updatedAt: Date.now(),
      };
      const so = posSvc.suspendCart({ cart: snap, remark: snap.remark });
      if (i === 1) firstSuspendId = so.id;
    }
    expect(posSvc.listSuspended()).toHaveLength(11);
    const resumed = posSvc.resumeSuspended(firstSuspendId);
    expect(resumed.remark).toBe('挂单顾客#1');
    expect(posSvc.listSuspended()).toHaveLength(10);

    // 3. 准备一笔涵盖【单瓶可乐 + 整箱24瓶拆零装 + 追剧组合套餐(可乐+薯片) + 赠品】的综合购物车
    const colaHit = prodSvc.lookupBarcode({ barcode: '6901939621257' }).hit!; // 期初 120 瓶 (120000)
    const laysHit = prodSvc.lookupBarcode({ barcode: '6924743910018' }).hit!; // 期初 50 袋 (50000)
    const boxColaHit = prodSvc.fastSearch({ keyword: 'P00049', limit: 5 }).items[0]!; // 1箱=24瓶可乐
    const comboHit = prodSvc.fastSearch({ keyword: 'P00050', limit: 5 }).items[0]!; // 1份=1瓶可乐+1袋薯片

    // 按手机后 4 位 "8001" 搜索演示金卡会员
    const members = posSvc.searchMember({ keyword: '8001' });
    expect(members.length).toBeGreaterThanOrEqual(1);
    const vipMember = members[0]!;
    const pointsBefore = vipMember.points;

    const checkoutLines: CartLineInput[] = [
      hitToCartLine(colaHit, 2000, false), // 2 瓶可乐
      hitToCartLine(boxColaHit, 1000, false), // 1 箱可乐 -> 扣减 24 瓶可乐基础库存
      hitToCartLine(comboHit, 2000, false), // 2 份套餐 -> 扣减 2 瓶可乐 + 2 袋薯片
      hitToCartLine(newProdHit, 1000, true), // 1 瓶网红冰茶标记为赠品（0 元，但扣 1 瓶库存）
    ];

    const calc = calculateCart(
      checkoutLines,
      vipMember,
      { mode: 'none' },
      { roundingMode: 'none' },
    );

    const checkoutCart: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: checkoutLines,
      member: vipMember,
      orderAdjustment: { mode: 'none' },
      isPractice: false,
      remark: '综合测试单',
      updatedAt: Date.now(),
    };

    // 先存入实时购物车，验证结账后自动清空
    posSvc.saveCurrentCart(checkoutCart);
    expect(posSvc.getInitData().restoredCart).not.toBeNull();

    // 4. 提交组合支付结账：微信 ¥50.00 (5000 分) + 现金实收 ¥100.00 (10000 分)
    const t0 = performance.now();
    const res = posSvc.submitCheckout({
      cart: checkoutCart,
      expectedPayableFen: calc.payableAmountFen,
      payments: [
        { payMethod: 'wechat', tenderedAmountFen: 5000 },
        { payMethod: 'cash', tenderedAmountFen: 10000 },
      ],
    });
    const checkoutElapsed = performance.now() - t0;

    // 性能指标要求：结账保存 + 发送打印 <= 1000ms
    expect(checkoutElapsed).toBeLessThan(1000);
    expect(res.orderNo).toHaveLength(15);
    expect(res.orderNo.startsWith('01')).toBe(true);
    expect(res.changeAmountFen).toBe(15000 - calc.payableAmountFen);
    expect(res.drawerOpened).toBe(true);
    expect(res.printPreviewText).toContain(res.orderNo);

    // 验证库存精准扣减：
    // 可口可乐总共应扣：2(单瓶) + 24(整箱拆零) + 2(组合套餐子项) = 28 瓶 (28000) -> 剩余 120000 - 28000 = 92000！
    const colaInv = ctx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, colaHit.skuId))
      .get()!;
    expect(colaInv.qty).toBe(92000);

    // 乐事薯片应扣：2(组合套餐子项) = 2000 -> 剩余 50000 - 2000 = 48000！
    const laysInv = ctx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, laysHit.skuId))
      .get()!;
    expect(laysInv.qty).toBe(48000);

    // 赠品冰茶应扣 1 瓶：0 - 1000 = -1000（允许负库存下正常扣为负）
    const teaInv = ctx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, newProdHit.skuId))
      .get()!;
    expect(teaInv.qty).toBe(-1000);

    // 验证会员积分已发放、实时购物车已清空
    const memberAfter = posSvc.searchMember({ keyword: vipMember.phone })[0]!;
    expect(memberAfter.points).toBe(pointsBefore + res.pointsEarned);
    expect(posSvc.getInitData().restoredCart).toBeNull();

    // 5. 幂等防重复提交验证：用相同 cartId 再次调用 submitCheckout，库存绝不二次扣减！
    const dupRes = posSvc.submitCheckout({
      cart: checkoutCart,
      expectedPayableFen: calc.payableAmountFen,
      payments: [
        { payMethod: 'wechat', tenderedAmountFen: 5000 },
        { payMethod: 'cash', tenderedAmountFen: 10000 },
      ],
    });
    expect(dupRes.orderNo).toBe(res.orderNo);
    const colaInvAfterDup = ctx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, colaHit.skuId))
      .get()!;
    expect(colaInvAfterDup.qty).toBe(92000);

    // 6. 重打上一单小票验证（包含【重 打 小 票】标识且不弹钱箱）
    const reprinted = await posSvc.reprintReceipt({});
    expect(reprinted.previewText).toContain('【重 打 小 票】');
    expect(reprinted.receipt.orderNo).toBe(res.orderNo);
  });

  it('禁止负库存时若第 2 行库存不足，整个结账事务必须 100% 原子回滚（第 1 行库存与订单均无残留）', () => {
    const settingSvc = new SettingService(ctx);
    const prodSvc = new ProductService(ctx);
    const posSvc = new PosService(ctx);

    // 关闭“允许负库存销售”
    const currentBiz = new SetupService(ctx).getBootstrapStatus('0.3.0', '').businessSettings;
    settingSvc.updateBusinessSettings({
      ...currentBiz,
      allowNegativeStock: false,
    });

    const waterHit = prodSvc.lookupBarcode({ barcode: '6921168509256' }).hit!; // 农夫山泉 期初 240 瓶
    const bagHit = prodSvc.lookupBarcode({ barcode: '6903148188019' }).hit!; // 维达抽纸 期初 100 包

    const lines = [
      hitToCartLine(waterHit, 5000), // 买 5 瓶水（充足）
      hitToCartLine(bagHit, 999000), // 买 999 包抽纸（超卖缺货，触发中途失败！）
    ];
    const calc = calculateCart(lines, null, { mode: 'none' }, { roundingMode: 'none' });
    const orderCountBefore = ctx.db.select().from(schema.salesOrder).all().length;

    expect(() =>
      posSvc.submitCheckout({
        cart: {
          cartId: generateUuidV7(),
          lines,
          member: null,
          orderAdjustment: { mode: 'none' },
          isPractice: false,
          remark: '测试回滚单',
          updatedAt: Date.now(),
        },
        expectedPayableFen: calc.payableAmountFen,
        payments: [{ payMethod: 'cash', tenderedAmountFen: calc.payableAmountFen }],
      }),
    ).toThrow(/库存不足/);

    // 断言原子回滚：第 1 行的农夫山泉库存仍为 240,000，无任何新增订单！
    const waterInv = ctx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, waterHit.skuId))
      .get()!;
    expect(waterInv.qty).toBe(240000);
    expect(ctx.db.select().from(schema.salesOrder).all().length).toBe(orderCountBefore);
  });

  it('练习模式结账不扣减库存、不计入按日销售汇总表，且小票带练习水印', () => {
    const prodSvc = new ProductService(ctx);
    const posSvc = new PosService(ctx);

    const spriteHit = prodSvc.lookupBarcode({ barcode: '6901939621318' }).hit!; // 雪碧 期初 80,000
    const lines = [hitToCartLine(spriteHit, 3000)];
    const calc = calculateCart(lines, null, { mode: 'none' }, { roundingMode: 'none' });

    const res = posSvc.submitCheckout({
      cart: {
        cartId: generateUuidV7(),
        lines,
        member: null,
        orderAdjustment: { mode: 'none' },
        isPractice: true,
        remark: '新员工练习单',
        updatedAt: Date.now(),
      },
      expectedPayableFen: calc.payableAmountFen,
      payments: [{ payMethod: 'cash', tenderedAmountFen: calc.payableAmountFen }],
    });

    expect(res.printPreviewText).toContain('练习/培训模式');
    const spriteInv = ctx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, spriteHit.skuId))
      .get()!;
    expect(spriteInv.qty).toBe(80000);
    expect(ctx.db.select().from(schema.dailySalesSummary).all()).toHaveLength(0);
  });
});
