/**
 * 实时库存快照、进销存台账平衡自检、低/高库存与保质期临期预警看板、以及全量库存变动流水台账页签
 */

import React, { useEffect, useState } from 'react';
import {
  Button,
  Card,
  Input,
  Radio,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
} from 'antd';
import {
  CheckCircleOutlined,
  HistoryOutlined,
  PlusCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { fenToYuanString, milliToQtyString } from '@shared/money';
import {
  InventoryLedgerItemDTO,
  InventoryOverviewItemDTO,
  InventorySummaryBannerDTO,
  LEDGER_BIZ_TYPE_LABELS,
  StockAdjustReasonCode,
} from '@shared/types/inventory';
import type { CategoryNodeDTO, SupplierDTO } from '@shared/types/product';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc } from '../../../api/ipc-client';

function flattenCats(
  nodes: CategoryNodeDTO[],
  prefix = '',
): Array<{ value: number; label: string }> {
  const out: Array<{ value: number; label: string }> = [];
  for (const n of nodes) {
    const label = prefix ? `${prefix} / ${n.name}` : n.name;
    out.push({ value: n.id, label });
    if (n.children && n.children.length > 0) out.push(...flattenCats(n.children, label));
  }
  return out;
}

export interface StockOverviewAndLedgerTabProps {
  mode: 'overview' | 'ledger';
  focusLedgerSku?: { skuId: number; productName: string } | null;
  onClearFocusLedgerSku?: () => void;
  onJumpToLedgerForSku: (skuId: number, productName: string) => void;
  onQuickReorder: (skuId: number, barcode: string, productName: string) => void;
  onQuickDamage: (
    skuId: number,
    barcode: string,
    productName: string,
    reasonCode: StockAdjustReasonCode,
  ) => void;
  externalTick: number;
}

export const StockOverviewAndLedgerTab: React.FC<StockOverviewAndLedgerTabProps> = ({
  mode,
  focusLedgerSku,
  onClearFocusLedgerSku,
  onJumpToLedgerForSku,
  onQuickReorder,
  onQuickDamage,
  externalTick,
}) => {
  // 实时库存筛选状态
  const [alertFilter, setAlertFilter] = useState<
    'all' | 'low' | 'high' | 'negative' | 'near_expiry' | 'expired' | 'frozen'
  >('all');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [localTick, setLocalTick] = useState(0);

  const [invItems, setInvItems] = useState<InventoryOverviewItemDTO[]>([]);
  const [invTotal, setInvTotal] = useState(0);
  const [summary, setSummary] = useState<InventorySummaryBannerDTO | null>(null);
  const [catOptions, setCatOptions] = useState<Array<{ value: number; label: string }>>([]);
  const [suppliers, setSuppliers] = useState<SupplierDTO[]>([]);

  // 台账流水筛选状态
  const [lgBizType, setLgBizType] = useState('');
  const [lgBizDate, setLgBizDate] = useState('');
  const [lgKeyword, setLgKeyword] = useState('');
  const [lgPage, setLgPage] = useState(1);
  const [lgItems, setLgItems] = useState<InventoryLedgerItemDTO[]>([]);
  const [lgTotal, setLgTotal] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([
      invokeIpc('category:tree'),
      invokeIpc('supplier:list', { keyword: '', includeDisabled: false }),
    ]).then(([cRes, sRes]) => {
      if (!active) return;
      if (cRes.ok) setCatOptions(flattenCats(cRes.data));
      if (sRes.ok) setSuppliers(sRes.data);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (mode === 'overview') {
      invokeIpc('stock:queryInventory', {
        page,
        pageSize: 15,
        keyword: keyword.trim(),
        categoryId,
        supplierId,
        alertFilter,
      }).then((res) => {
        if (active && res.ok) {
          setInvItems(res.data.items);
          setInvTotal(res.data.total);
          setSummary(res.data.summary);
        }
      });
    } else {
      invokeIpc('stock:queryLedger', {
        page: lgPage,
        pageSize: 18,
        skuId: focusLedgerSku?.skuId ?? null,
        bizType: lgBizType,
        bizDate: lgBizDate.trim(),
        keyword: lgKeyword.trim(),
      }).then((res) => {
        if (active && res.ok) {
          setLgItems(res.data.items);
          setLgTotal(res.data.total);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [
    mode,
    page,
    keyword,
    categoryId,
    supplierId,
    alertFilter,
    lgPage,
    focusLedgerSku,
    lgBizType,
    lgBizDate,
    lgKeyword,
    localTick,
    externalTick,
  ]);

  if (mode === 'ledger') {
    return (
      <div>
        <Space wrap style={{ marginBottom: 14 }}>
          {focusLedgerSku && (
            <Tag
              color="blue"
              closable
              onClose={() => {
                setLgPage(1);
                onClearFocusLedgerSku?.();
              }}
              style={{ fontSize: 13, padding: '4px 10px' }}
            >
              仅看商品：{focusLedgerSku.productName}
            </Tag>
          )}
          <Select
            allowClear
            placeholder="筛选业务类型"
            style={{ width: 165 }}
            value={lgBizType || undefined}
            onChange={(v) => {
              setLgPage(1);
              setLgBizType(v ?? '');
            }}
            options={Object.entries(LEDGER_BIZ_TYPE_LABELS).map(([k, label]) => ({
              value: k,
              label,
            }))}
          />
          <Input
            allowClear
            placeholder="营业日 YYYY-MM-DD"
            style={{ width: 155 }}
            value={lgBizDate}
            onChange={(e) => {
              setLgPage(1);
              setLgBizDate(e.target.value);
            }}
          />
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索单据号 / 条码 / 商品名 / 拼音"
            style={{ width: 260 }}
            value={lgKeyword}
            onChange={(e) => {
              setLgPage(1);
              setLgKeyword(e.target.value);
            }}
          />
          <Button icon={<ReloadOutlined />} onClick={() => setLocalTick((t) => t + 1)}>
            刷新流水
          </Button>
        </Space>

        <Table
          rowKey="id"
          size="middle"
          dataSource={lgItems}
          pagination={{
            current: lgPage,
            pageSize: 18,
            total: lgTotal,
            onChange: setLgPage,
          }}
          columns={[
            { title: '流水ID', dataIndex: 'id', width: 75 },
            { title: '条码', dataIndex: 'barcode', width: 135 },
            {
              title: '商品名称',
              render: (_, r) => (
                <span>
                  <strong>{r.productName}</strong>
                  {r.specText ? ` (${r.specText})` : ''}
                </span>
              ),
            },
            {
              title: '单据类型',
              dataIndex: 'bizTypeLabel',
              width: 125,
              render: (label: string, r) => (
                <Tag color={r.qtyChangeMilli >= 0 ? 'green' : 'volcano'}>{label}</Tag>
              ),
            },
            { title: '关联单号', dataIndex: 'bizNo', width: 155 },
            {
              title: '变动数量',
              width: 105,
              align: 'right',
              render: (_, r) => (
                <strong style={{ color: r.qtyChangeMilli >= 0 ? '#16a34a' : '#dc2626' }}>
                  {r.qtyChangeMilli >= 0 ? '+' : ''}
                  {milliToQtyString(r.qtyChangeMilli, r.isWeighted)}
                </strong>
              ),
            },
            {
              title: '变动后结存',
              width: 105,
              align: 'right',
              render: (_, r) => <strong>{milliToQtyString(r.qtyAfterMilli, r.isWeighted)}</strong>,
            },
            {
              title: '变动后总成本',
              width: 115,
              align: 'right',
              render: (_, r) =>
                r.costAmountAfterFen !== null
                  ? fenToYuanString(r.costAmountAfterFen, true)
                  : '***',
            },
            { title: '操作人', dataIndex: 'operatorName', width: 90, render: (v: string | null) => v || '系统' },
            {
              title: '发生时间',
              dataIndex: 'createdAt',
              width: 165,
              render: (v: number) => formatDateTime(v),
            },
          ]}
        />
      </div>
    );
  }

  return (
    <div>
      {summary && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(5, 1fr)',
            gap: 10,
            marginBottom: 14,
          }}
        >
          <Card size="small">
            <Statistic
              title={`实物 SKU 总数 (${summary.totalSkuCount} 种) · 零售市值`}
              value={fenToYuanString(summary.totalRetailValueFen, true)}
              valueStyle={{ fontSize: 20, fontWeight: 800 }}
            />
          </Card>
          <Card size="small">
            <Statistic
              title="当前库存加权总成本"
              value={
                summary.totalCostValueFen !== null
                  ? fenToYuanString(summary.totalCostValueFen, true)
                  : '无权限隐藏'
              }
              valueStyle={{ fontSize: 20, fontWeight: 800, color: '#2563eb' }}
            />
          </Card>
          <Card
            size="small"
            style={{ cursor: 'pointer' }}
            onClick={() => {
              setPage(1);
              setAlertFilter('low');
            }}
          >
            <Statistic
              title="低于安全下限 / 负库存"
              value={`${summary.lowStockCount} / ${summary.negativeStockCount} 种`}
              valueStyle={{
                fontSize: 20,
                fontWeight: 800,
                color: summary.lowStockCount > 0 ? '#dc2626' : '#16a34a',
              }}
            />
          </Card>
          <Card
            size="small"
            style={{ cursor: 'pointer' }}
            onClick={() => {
              setPage(1);
              setAlertFilter(summary.expiredCount > 0 ? 'expired' : 'near_expiry');
            }}
          >
            <Statistic
              title="保质期临期 / 已过期预警"
              value={`${summary.nearExpiryCount} / ${summary.expiredCount} 种`}
              valueStyle={{
                fontSize: 20,
                fontWeight: 800,
                color:
                  summary.expiredCount + summary.nearExpiryCount > 0 ? '#d97706' : '#16a34a',
              }}
            />
          </Card>
          <Card
            size="small"
            style={{
              background: summary.ledgerBalanced ? '#f0fdf4' : '#fef2f2',
              borderColor: summary.ledgerBalanced ? '#86efac' : '#fca5a5',
            }}
          >
            <Statistic
              title="进销存台账恒等式自检"
              value={summary.ledgerBalanced ? '100% 平衡' : `${summary.unbalancedSkuCount} 项差异`}
              prefix={
                summary.ledgerBalanced ? <CheckCircleOutlined /> : <WarningOutlined />
              }
              valueStyle={{
                fontSize: 19,
                fontWeight: 900,
                color: summary.ledgerBalanced ? '#15803d' : '#dc2626',
              }}
            />
          </Card>
        </div>
      )}

      <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <Radio.Group
          value={alertFilter}
          onChange={(e) => {
            setPage(1);
            setAlertFilter(e.target.value as typeof alertFilter);
          }}
          optionType="button"
          buttonStyle="solid"
        >
          <Radio.Button value="all">全部商品</Radio.Button>
          <Radio.Button value="low">低于库存下限 ({summary?.lowStockCount ?? 0})</Radio.Button>
          <Radio.Button value="negative">负库存 ({summary?.negativeStockCount ?? 0})</Radio.Button>
          <Radio.Button value="high">超出上限 ({summary?.highStockCount ?? 0})</Radio.Button>
          <Radio.Button value="near_expiry">保质期临期 ({summary?.nearExpiryCount ?? 0})</Radio.Button>
          <Radio.Button value="expired">已过期 ({summary?.expiredCount ?? 0})</Radio.Button>
          <Radio.Button value="frozen">盘点冻结 ({summary?.frozenCount ?? 0})</Radio.Button>
        </Radio.Group>

        <Space wrap>
          <Select
            allowClear
            placeholder="按分类筛选"
            style={{ width: 175 }}
            value={categoryId}
            onChange={(v) => {
              setPage(1);
              setCategoryId(v ?? null);
            }}
            options={catOptions}
          />
          <Select
            allowClear
            placeholder="按供应商筛选"
            style={{ width: 175 }}
            value={supplierId}
            onChange={(v) => {
              setPage(1);
              setSupplierId(v ?? null);
            }}
            options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
          />
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="条码 / 编码 / 拼音 / 名称"
            style={{ width: 210 }}
            value={keyword}
            onChange={(e) => {
              setPage(1);
              setKeyword(e.target.value);
            }}
          />
          <Button icon={<ReloadOutlined />} onClick={() => setLocalTick((t) => t + 1)}>
            刷新
          </Button>
        </Space>
      </div>

      <Table
        rowKey="skuId"
        size="middle"
        dataSource={invItems}
        pagination={{
          current: page,
          pageSize: 15,
          total: invTotal,
          onChange: setPage,
        }}
        columns={[
          { title: '条码', dataIndex: 'barcode', width: 135 },
          {
            title: '商品名称',
            render: (_, r) => (
              <span>
                {r.frozen && <Tag color="error">盘点冻结</Tag>}
                <strong>{r.productName}</strong>
                {r.specText ? ` (${r.specText})` : ''}
              </span>
            ),
          },
          { title: '分类', dataIndex: 'categoryName', width: 115 },
          {
            title: '当前库存',
            width: 115,
            align: 'right',
            render: (_, r) => (
              <strong
                style={{
                  color:
                    r.qtyMilli < 0 || r.stockAlert === 'low'
                      ? '#dc2626'
                      : '#0f172a',
                }}
              >
                {milliToQtyString(r.qtyMilli, r.isWeighted)} {r.unitName}
              </strong>
            ),
          },
          {
            title: '加权成本单价 / 总额',
            width: 165,
            align: 'right',
            render: (_, r) =>
              r.unitCostFen !== null && r.costAmountFen !== null
                ? `${fenToYuanString(r.unitCostFen, true)} / ${fenToYuanString(r.costAmountFen, true)}`
                : '***',
          },
          {
            title: '零售总值',
            dataIndex: 'retailValueFen',
            width: 105,
            align: 'right',
            render: (v: number) => fenToYuanString(v, true),
          },
          {
            title: '库存与效期状态',
            width: 175,
            render: (_, r) => (
              <Space size={4} wrap>
                {r.stockAlert === 'negative' && <Tag color="red">负库存待补录</Tag>}
                {r.stockAlert === 'low' && <Tag color="volcano">低于下限</Tag>}
                {r.stockAlert === 'high' && <Tag color="gold">高于上限</Tag>}
                {r.expiryAlert === 'expired' && (
                  <Tag color="error">已过期({Math.abs(r.daysToExpiry ?? 0)}天)</Tag>
                )}
                {r.expiryAlert === 'near_expiry' && (
                  <Tag color="warning">剩{r.daysToExpiry}天过期</Tag>
                )}
                {r.stockAlert === 'normal' && r.expiryAlert === 'none' && (
                  <Tag color="success">正常</Tag>
                )}
              </Space>
            ),
          },
          {
            title: '快捷操作',
            width: 215,
            render: (_, r) => (
              <Space size={4}>
                <Button
                  size="small"
                  icon={<HistoryOutlined />}
                  onClick={() => onJumpToLedgerForSku(r.skuId, r.productName)}
                >
                  流水
                </Button>
                <Button
                  size="small"
                  type="link"
                  icon={<PlusCircleOutlined />}
                  onClick={() => onQuickReorder(r.skuId, r.barcode, r.productName)}
                >
                  补货
                </Button>
                {(r.expiryAlert === 'expired' || r.expiryAlert === 'near_expiry') && (
                  <Button
                    size="small"
                    type="link"
                    danger
                    onClick={() => onQuickDamage(r.skuId, r.barcode, r.productName, 'expired')}
                  >
                    过期报损
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />
    </div>
  );
};
