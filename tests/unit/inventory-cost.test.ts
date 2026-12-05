import { describe, expect, it } from 'vitest';
import {
  calcPurchaseInMovingAverage,
  calcPurchaseReturnCost,
  calcStockTargetAdjustment,
  decodeBatchRemark,
  encodeBatchRemark,
  evaluateShelfLifeAlert,
} from '@shared/pricing/inventory-cost';
import {
  createStocktakeSchema,
  createSupplierPaymentSchema,
  queryInventorySchema,
  savePurchaseOrderSchema,
  saveStockAdjustSchema,
} from '@shared/validation/inventory-schemas';

describe('第 5 阶段纯函数单元测试：移动加权平均成本、负库存补录估值、盘点报损调账与保质期预警', () => {
  it('正常正库存与零库存采购入库时，移动加权平均成本与台账恒等式严格成立', () => {
    // 原有 100 件（总成本 ¥200.00 = 20000 分），新购入 100 件单价 ¥3.00（300 分）
    const r1 = calcPurchaseInMovingAverage({
      currentQtyMilli: 100_000,
      currentCostAmountFen: 20_000,
      inQtyMilli: 100_000,
      inUnitPriceFen: 300,
    });
    expect(r1.qtyAfterMilli).toBe(200_000);
    expect(r1.costAfterFen).toBe(50_000);
    expect(r1.unitCostAfterFen).toBe(250); // ¥2.50
    expect(r1.costBeforeFen + r1.costChangeFen).toBe(r1.costAfterFen);

    // 零库存建仓（自动清零任何历史 0 库存残余尾差）
    const rZero = calcPurchaseInMovingAverage({
      currentQtyMilli: 0,
      currentCostAmountFen: 1,
      inQtyMilli: 10_000,
      inUnitPriceFen: 420,
    });
    expect(rZero.costAfterFen).toBe(4200);
    expect(rZero.costBeforeFen + rZero.costChangeFen).toBe(rZero.costAfterFen);
  });

  it('便利店负库存“先卖后补录”场景：填平负库存后的在架正结余按本批新进价精准估值', () => {
    // 先负库存卖出 -2 件（暂估负成本 -400 分），随后补录采购 +10 件（新进价 250 分/件）-> 在架剩 8 件
    const crossPos = calcPurchaseInMovingAverage({
      currentQtyMilli: -2000,
      currentCostAmountFen: -400,
      inQtyMilli: 10_000,
      inUnitPriceFen: 250,
    });
    expect(crossPos.qtyAfterMilli).toBe(8000);
    expect(crossPos.costAfterFen).toBe(2000); // 8 件 × 250 分 = 2000 分
    expect(crossPos.costChangeFen).toBe(2400); // -400 + 2400 === 2000
    expect(crossPos.unitCostAfterFen).toBe(250);

    // 恰好填平为 0
    const crossZero = calcPurchaseInMovingAverage({
      currentQtyMilli: -3000,
      currentCostAmountFen: -600,
      inQtyMilli: 3000,
      inUnitPriceFen: 220,
    });
    expect(crossZero.qtyAfterMilli).toBe(0);
    expect(crossZero.costAfterFen).toBe(0);
    expect(crossZero.costBeforeFen + crossZero.costChangeFen).toBe(0);

    // 补录后仍为负库存 (-10 + 6 = -4)
    const stillNeg = calcPurchaseInMovingAverage({
      currentQtyMilli: -10_000,
      currentCostAmountFen: -2000,
      inQtyMilli: 6000,
      inUnitPriceFen: 250,
    });
    expect(stillNeg.qtyAfterMilli).toBe(-4000);
    expect(stillNeg.costAfterFen).toBe(-1000);
    expect(stillNeg.costBeforeFen + stillNeg.costChangeFen).toBe(-1000);

    expect(() =>
      calcPurchaseInMovingAverage({
        currentQtyMilli: 0,
        currentCostAmountFen: 0,
        inQtyMilli: 0,
        inUnitPriceFen: 100,
      }),
    ).toThrow('大于 0');
  });

  it('采购退货与盘点/报损目标库存调整恒等式校验', () => {
    const retPart = calcPurchaseReturnCost({
      currentQtyMilli: 20_000,
      currentCostAmountFen: 5000,
      returnQtyMilli: 5000,
      returnUnitPriceFen: 250,
    });
    expect(retPart.qtyAfterMilli).toBe(15_000);
    expect(retPart.costAfterFen).toBe(3750);
    expect(retPart.costBeforeFen + retPart.costChangeFen).toBe(retPart.costAfterFen);

    const retAll = calcPurchaseReturnCost({
      currentQtyMilli: 5000,
      currentCostAmountFen: 1253,
      returnQtyMilli: 5000,
      returnUnitPriceFen: 250,
    });
    expect(retAll.qtyAfterMilli).toBe(0);
    expect(retAll.costAfterFen).toBe(0);

    expect(() =>
      calcPurchaseReturnCost({
        currentQtyMilli: 1000,
        currentCostAmountFen: 200,
        returnQtyMilli: 2000,
        returnUnitPriceFen: 200,
      }),
    ).toThrow('不足以执行采购退货');

    // 盘盈 +2 件
    const stProfit = calcStockTargetAdjustment({
      currentQtyMilli: 10_000,
      currentCostAmountFen: 3000,
      targetQtyMilli: 12_000,
      fallbackUnitCostFen: 280,
    });
    expect(stProfit.qtyChangeMilli).toBe(2000);
    expect(stProfit.costChangeFen).toBe(600);
    expect(stProfit.costAfterFen).toBe(3600);

    // 盘亏 -3 件
    const stLoss = calcStockTargetAdjustment({
      currentQtyMilli: 10_000,
      currentCostAmountFen: 3000,
      targetQtyMilli: 7000,
      fallbackUnitCostFen: 280,
    });
    expect(stLoss.qtyChangeMilli).toBe(-3000);
    expect(stLoss.costAfterFen).toBe(2100);
  });

  it('生产日期标签编解码与保质期临期/过期预警分级准确', () => {
    const encoded = encodeBatchRemark('2026-12-01', '鲜奶冷链批次');
    expect(encoded).toBe('[PROD:2026-12-01] 鲜奶冷链批次');
    expect(decodeBatchRemark(encoded)).toEqual({
      productionDate: '2026-12-01',
      remark: '鲜奶冷链批次',
    });
    expect(decodeBatchRemark('普通备注')).toEqual({
      productionDate: null,
      remark: '普通备注',
    });

    // 7 天保质期，2026-12-01 生产，当前 2026-12-06 -> 剩 2 天 -> near_expiry
    const near = evaluateShelfLifeAlert({
      qtyMilli: 5000,
      shelfLifeDays: 7,
      productionDateYmd: '2026-12-01',
      fallbackInAtMs: null,
      currentBizDateYmd: '2026-12-06',
    });
    expect(near).toEqual({ expiryAlert: 'near_expiry', daysToExpiry: 2 });

    // 当前 2026-12-09 -> 已超期 1 天 -> expired
    const exp = evaluateShelfLifeAlert({
      qtyMilli: 5000,
      shelfLifeDays: 7,
      productionDateYmd: '2026-12-01',
      fallbackInAtMs: null,
      currentBizDateYmd: '2026-12-09',
    });
    expect(exp).toEqual({ expiryAlert: 'expired', daysToExpiry: -1 });

    // 库存为 0 时不触发临期告警
    expect(
      evaluateShelfLifeAlert({
        qtyMilli: 0,
        shelfLifeDays: 7,
        productionDateYmd: '2026-11-01',
        fallbackInAtMs: null,
        currentBizDateYmd: '2026-12-09',
      }).expiryAlert,
    ).toBe('none');
  });

  it('第 5 阶段 Zod 校验器正常解析默认值与约束', () => {
    expect(queryInventorySchema.parse({}).alertFilter).toBe('all');
    expect(
      savePurchaseOrderSchema.parse({
        type: 'in',
        supplierId: 1,
        items: [{ skuId: 1, qtyMilli: 5000, priceFen: 200 }],
      }).autoApprove,
    ).toBe(false);
    expect(createStocktakeSchema.parse({ scopeType: 'full' }).freezeSales).toBe(false);
    expect(
      saveStockAdjustSchema.parse({
        type: 'damage',
        reasonCode: 'expired',
        items: [{ skuId: 1, qtyMilli: 1000 }],
      }).type,
    ).toBe('damage');
    expect(
      createSupplierPaymentSchema.parse({ supplierId: 1, amountFen: 10000 }).payMethod,
    ).toBe('cash');
  });
});
