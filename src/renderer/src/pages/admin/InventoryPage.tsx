/**
 * 采购、库存盘点、报损报溢、库存流水与双预警综合管理中心（第 5 阶段完整闭环）
 */

import React, { useState } from 'react';
import { Card, Tabs } from 'antd';
import {
  AuditOutlined,
  DatabaseOutlined,
  HistoryOutlined,
  ShoppingOutlined,
} from '@ant-design/icons';
import type { StockAdjustReasonCode } from '@shared/types/inventory';
import { PurchaseTab } from './inventory/PurchaseTab';
import { StockOverviewAndLedgerTab } from './inventory/StockOverviewAndLedgerTab';
import { StocktakeAndAdjustTab } from './inventory/StocktakeAndAdjustTab';

export const InventoryPage: React.FC = () => {
  const [activeKey, setActiveKey] = useState<'overview' | 'purchase' | 'stocktake' | 'ledger'>(
    'overview',
  );
  const [stockTick, setStockTick] = useState(0);

  const [prefillReorder, setPrefillReorder] = useState<{
    skuId: number;
    barcode: string;
    productName: string;
  } | null>(null);

  const [prefillDamage, setPrefillDamage] = useState<{
    skuId: number;
    barcode: string;
    productName: string;
    reasonCode: StockAdjustReasonCode;
  } | null>(null);

  const [focusLedgerSku, setFocusLedgerSku] = useState<{
    skuId: number;
    productName: string;
  } | null>(null);

  const notifyStockChanged = (): void => {
    setStockTick((t) => t + 1);
  };

  return (
    <Card styles={{ body: { padding: '12px 20px 20px' } }}>
      <Tabs
        activeKey={activeKey}
        onChange={(k) => setActiveKey(k as typeof activeKey)}
        items={[
          {
            key: 'overview',
            label: (
              <span>
                <DatabaseOutlined /> 实时库存与预警看板
              </span>
            ),
            children: (
              <StockOverviewAndLedgerTab
                mode="overview"
                externalTick={stockTick}
                onJumpToLedgerForSku={(skuId, productName) => {
                  setFocusLedgerSku({ skuId, productName });
                  setActiveKey('ledger');
                }}
                onQuickReorder={(skuId, barcode, productName) => {
                  setPrefillReorder({ skuId, barcode, productName });
                  setActiveKey('purchase');
                }}
                onQuickDamage={(skuId, barcode, productName, reasonCode) => {
                  setPrefillDamage({ skuId, barcode, productName, reasonCode });
                  setActiveKey('stocktake');
                }}
              />
            ),
          },
          {
            key: 'purchase',
            label: (
              <span>
                <ShoppingOutlined /> 采购入库 / 采购退货
              </span>
            ),
            children: (
              <PurchaseTab
                prefillReorderSku={prefillReorder}
                onConsumedPrefill={() => setPrefillReorder(null)}
                onStockChanged={notifyStockChanged}
              />
            ),
          },
          {
            key: 'stocktake',
            label: (
              <span>
                <AuditOutlined /> 库存盘点 / 报损报溢
              </span>
            ),
            children: (
              <StocktakeAndAdjustTab
                prefillDamageSku={prefillDamage}
                onConsumedPrefill={() => setPrefillDamage(null)}
                onStockChanged={notifyStockChanged}
              />
            ),
          },
          {
            key: 'ledger',
            label: (
              <span>
                <HistoryOutlined /> 库存变动台账流水
              </span>
            ),
            children: (
              <StockOverviewAndLedgerTab
                mode="ledger"
                focusLedgerSku={focusLedgerSku}
                onClearFocusLedgerSku={() => setFocusLedgerSku(null)}
                externalTick={stockTick}
                onJumpToLedgerForSku={(skuId, productName) => {
                  setFocusLedgerSku({ skuId, productName });
                }}
                onQuickReorder={() => undefined}
                onQuickDamage={() => undefined}
              />
            ),
          },
        ]}
      />
    </Card>
  );
};
