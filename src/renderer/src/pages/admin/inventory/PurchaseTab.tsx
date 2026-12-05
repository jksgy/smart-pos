/**
 * 采购入库单（CG）与采购退货单（CT）管理页签：
 * 支持选择供应商、扫码/拼音添加商品、录入进价与生产日期、保存草稿、审核生效（自动重算移动加权平均成本并挂应付账）
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  BarcodeOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  EyeOutlined,
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { divRound, fenToYuanString, milliToQtyString, qtyToMilli, yuanToFen } from '@shared/money';
import type { PurchaseOrderDTO, PurchaseOrderType } from '@shared/types/inventory';
import type { PosSkuHitDTO, SupplierDTO } from '@shared/types/product';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useHasPermission } from '../../../components/PermissionGuard';

interface DraftPoRow {
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  unitName: string;
  isWeighted: boolean;
  qtyInput: number;
  priceYuanInput: number;
  productionDate: string;
  remark: string;
}

export interface PurchaseTabProps {
  prefillReorderSku?: { skuId: number; barcode: string; productName: string } | null;
  onConsumedPrefill?: () => void;
  onStockChanged: () => void;
}

export const PurchaseTab: React.FC<PurchaseTabProps> = ({
  prefillReorderSku,
  onConsumedPrefill,
  onStockChanged,
}) => {
  const canCreateIn = useHasPermission('stock.purchase.create');
  const canApproveIn = useHasPermission('stock.purchase.approve');
  const canCreateRet = useHasPermission('stock.return.create');
  const canApproveRet = useHasPermission('stock.return.approve');

  const [typeFilter, setTypeFilter] = useState<'all' | 'in' | 'return'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'draft' | 'approved' | 'void'>('all');
  const [supplierFilter, setSupplierFilter] = useState<number | null>(null);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [tick, setTick] = useState(0);

  const [orders, setOrders] = useState<PurchaseOrderDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [suppliers, setSuppliers] = useState<SupplierDTO[]>([]);

  // 新建/编辑采购单抽屉状态
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [poType, setPoType] = useState<PurchaseOrderType>('in');
  const [poSupplierId, setPoSupplierId] = useState<number | null>(null);
  const [poRemark, setPoRemark] = useState('');
  const [scanKeyword, setScanKeyword] = useState('');
  const [searchCandidates, setSearchCandidates] = useState<PosSkuHitDTO[]>([]);
  const [rows, setRows] = useState<DraftPoRow[]>([]);
  const [saving, setSaving] = useState(false);

  // 查看详情弹窗
  const [detailDto, setDetailDto] = useState<PurchaseOrderDTO | null>(null);

  useEffect(() => {
    let active = true;
    invokeIpc('supplier:list', { keyword: '', includeDisabled: false }).then((res) => {
      if (active && res.ok) {
        setSuppliers(res.data);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    invokeIpc('purchase:query', {
      page,
      pageSize: 15,
      type: typeFilter,
      status: statusFilter,
      supplierId: supplierFilter,
      keyword: keyword.trim(),
    }).then((res) => {
      if (active && res.ok) {
        setOrders(res.data.items);
        setTotal(res.data.total);
      }
    });
    return () => {
      active = false;
    };
  }, [page, typeFilter, statusFilter, supplierFilter, keyword, tick]);

  // 支持从库存预警页签点击“一键补货采购”自动打开新建入库单
  useEffect(() => {
    if (!prefillReorderSku) return;
    let active = true;
    invokeIpc('product:lookupBarcode', { barcode: prefillReorderSku.barcode }).then((res) => {
      if (!active) return;
      const hit = res.ok ? res.data.hit : null;
      setEditingId(undefined);
      setPoType('in');
      setPoSupplierId(suppliers[0]?.id ?? null);
      setPoRemark('低库存预警补货入库');
      setRows([
        {
          skuId: prefillReorderSku.skuId,
          barcode: prefillReorderSku.barcode,
          productName: prefillReorderSku.productName,
          specText: hit?.specText ?? '',
          unitName: hit?.unitName ?? '',
          isWeighted: hit?.productType === 'weighted',
          qtyInput: 20,
          priceYuanInput: hit ? Number(fenToYuanString(Math.round(hit.retailPrice * 0.7))) : 1,
          productionDate: '',
          remark: '',
        },
      ]);
      setDrawerOpen(true);
      onConsumedPrefill?.();
    });
    return () => {
      active = false;
    };
  }, [prefillReorderSku, suppliers, onConsumedPrefill]);

  const openNewDrawer = (type: PurchaseOrderType): void => {
    setEditingId(undefined);
    setPoType(type);
    setPoSupplierId(suppliers[0]?.id ?? null);
    setPoRemark('');
    setRows([]);
    setSearchCandidates([]);
    setScanKeyword('');
    setDrawerOpen(true);
  };

  const openEditDraft = async (id: string): Promise<void> => {
    const res = await invokeIpc('purchase:detail', { id });
    if (!res.ok) return showAppError(res.error);
    const d = res.data;
    setEditingId(d.id);
    setPoType(d.type);
    setPoSupplierId(d.supplierId);
    setPoRemark(d.remark);
    setRows(
      (d.items ?? []).map((it) => ({
        skuId: it.skuId,
        barcode: it.barcode,
        productName: it.productName,
        specText: it.specText,
        unitName: it.unitName,
        isWeighted: it.isWeighted,
        qtyInput: Number(milliToQtyString(it.qtyMilli, it.isWeighted)),
        priceYuanInput: Number(fenToYuanString(it.priceFen)),
        productionDate: it.productionDate ?? '',
        remark: it.remark,
      })),
    );
    setDrawerOpen(true);
  };

  const appendSkuHit = (hit: PosSkuHitDTO): void => {
    if (hit.productType === 'combo' || hit.productType === 'service') {
      message.warning(`「${hit.name}」为组合套餐或服务项，请采购其包含的实物子商品`);
      return;
    }
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.skuId === hit.skuId);
      if (idx >= 0) {
        return prev.map((r, i) => (i === idx ? { ...r, qtyInput: r.qtyInput + 1 } : r));
      }
      return [
        ...prev,
        {
          skuId: hit.skuId,
          barcode: hit.primaryBarcode,
          productName: hit.name,
          specText: hit.specText,
          unitName: hit.unitName,
          isWeighted: hit.productType === 'weighted',
          qtyInput: 10,
          priceYuanInput: Number(fenToYuanString(Math.round(hit.retailPrice * 0.7))),
          productionDate: '',
          remark: '',
        },
      ];
    });
    setSearchCandidates([]);
    setScanKeyword('');
  };

  const handleScanOrSearch = async (): Promise<void> => {
    const q = scanKeyword.trim();
    if (!q) return;
    const bc = await invokeIpc('product:lookupBarcode', { barcode: q });
    if (bc.ok && bc.data.hit) {
      appendSkuHit(bc.data.hit);
      return;
    }
    const fast = await invokeIpc('product:fastSearch', { keyword: q, limit: 12 });
    if (fast.ok && fast.data.items.length === 1 && fast.data.items[0]) {
      appendSkuHit(fast.data.items[0]);
      return;
    }
    if (fast.ok && fast.data.items.length > 1) {
      setSearchCandidates(fast.data.items);
      return;
    }
    message.warning(`未找到条码或关键字「${q}」对应的商品`);
  };

  const draftTotalFen = useMemo(
    () =>
      rows.reduce((sum, r) => {
        try {
          const qMilli = qtyToMilli(r.qtyInput, r.isWeighted);
          const pFen = yuanToFen(r.priceYuanInput);
          return sum + divRound(pFen * qMilli, 1000);
        } catch {
          return sum;
        }
      }, 0),
    [rows],
  );

  const handleSaveOrder = async (autoApprove: boolean): Promise<void> => {
    if (!poSupplierId) {
      message.warning('请选择供应商');
      return;
    }
    if (rows.length === 0) {
      message.warning('请至少添加一行商品');
      return;
    }

    let formattedItems: Array<{
      skuId: number;
      qtyMilli: number;
      priceFen: number;
      productionDate: string;
      remark: string;
    }>;
    try {
      formattedItems = rows.map((r) => ({
        skuId: r.skuId,
        qtyMilli: qtyToMilli(r.qtyInput, r.isWeighted),
        priceFen: yuanToFen(r.priceYuanInput),
        productionDate: r.productionDate.trim(),
        remark: r.remark.trim(),
      }));
    } catch (err) {
      message.error(err instanceof Error ? err.message : '数量或进价格式不正确');
      return;
    }

    setSaving(true);
    const res = await invokeIpc('purchase:save', {
      id: editingId,
      type: poType,
      supplierId: poSupplierId,
      remark: poRemark.trim(),
      items: formattedItems,
      autoApprove,
    });
    setSaving(false);

    if (!res.ok) return showAppError(res.error);
    message.success(
      autoApprove
        ? `单据 ${res.data.orderNo} 已保存并审核入账，库存与加权平均成本已实时更新！`
        : `草稿单 ${res.data.orderNo} 已保存`,
    );
    setDrawerOpen(false);
    setTick((t) => t + 1);
    if (autoApprove) onStockChanged();
  };

  const handleApproveExisting = async (id: string): Promise<void> => {
    const res = await invokeIpc('purchase:approve', { id });
    if (!res.ok) return showAppError(res.error);
    message.success(`单据 ${res.data.orderNo} 审核通过，库存与供应商往来账已同步更新！`);
    setTick((t) => t + 1);
    onStockChanged();
  };

  const handleVoidExisting = async (id: string): Promise<void> => {
    const res = await invokeIpc('purchase:void', { id });
    if (!res.ok) return showAppError(res.error);
    message.success('草稿单已作废');
    setTick((t) => t + 1);
  };

  const canAutoApproveCurrent = poType === 'in' ? canApproveIn : canApproveRet;

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          marginBottom: 14,
        }}
      >
        <Space wrap>
          <Radio.Group
            value={typeFilter}
            onChange={(e) => {
              setPage(1);
              setTypeFilter(e.target.value as typeof typeFilter);
            }}
            optionType="button"
            buttonStyle="solid"
          >
            <Radio.Button value="all">全部单据</Radio.Button>
            <Radio.Button value="in">采购入库单 (CG)</Radio.Button>
            <Radio.Button value="return">采购退货单 (CT)</Radio.Button>
          </Radio.Group>

          <Select
            style={{ width: 130 }}
            value={statusFilter}
            onChange={(v) => {
              setPage(1);
              setStatusFilter(v);
            }}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'draft', label: '待审核草稿' },
              { value: 'approved', label: '已审核入账' },
              { value: 'void', label: '已作废' },
            ]}
          />

          <Select
            allowClear
            placeholder="筛选供应商"
            style={{ width: 190 }}
            value={supplierFilter}
            onChange={(v) => {
              setPage(1);
              setSupplierFilter(v ?? null);
            }}
            options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
          />

          <Input
            allowClear
            placeholder="搜索单号"
            style={{ width: 170 }}
            value={keyword}
            onChange={(e) => {
              setPage(1);
              setKeyword(e.target.value);
            }}
          />

          <Button icon={<ReloadOutlined />} onClick={() => setTick((t) => t + 1)}>
            刷新
          </Button>
        </Space>

        <Space>
          {canCreateIn && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => openNewDrawer('in')}>
              新建采购入库单
            </Button>
          )}
          {canCreateRet && (
            <Button danger icon={<PlusOutlined />} onClick={() => openNewDrawer('return')}>
              新建采购退货单
            </Button>
          )}
        </Space>
      </div>

      <Table
        rowKey="id"
        size="middle"
        dataSource={orders}
        pagination={{
          current: page,
          pageSize: 15,
          total,
          onChange: setPage,
        }}
        columns={[
          {
            title: '单据编号',
            dataIndex: 'orderNo',
            width: 155,
            render: (v: string) => <strong>{v}</strong>,
          },
          {
            title: '单据类型',
            dataIndex: 'type',
            width: 110,
            render: (t: PurchaseOrderType) =>
              t === 'in' ? <Tag color="blue">采购入库</Tag> : <Tag color="volcano">采购退货</Tag>,
          },
          { title: '供应商', dataIndex: 'supplierName', width: 190 },
          {
            title: '单据总金额',
            dataIndex: 'totalAmountFen',
            align: 'right',
            render: (v: number, r) => (
              <strong style={{ color: r.type === 'in' ? '#0f172a' : '#dc2626' }}>
                {fenToYuanString(v, true)}
              </strong>
            ),
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 105,
            render: (s: string) =>
              s === 'approved' ? (
                <Tag color="success">已审核生效</Tag>
              ) : s === 'draft' ? (
                <Tag color="processing">草稿待审</Tag>
              ) : (
                <Tag>已作废</Tag>
              ),
          },
          { title: '制单人', dataIndex: 'createdByName', width: 90 },
          { title: '审核人', dataIndex: 'approvedByName', width: 90, render: (v: string | null) => v || '-' },
          {
            title: '创建时间',
            dataIndex: 'createdAt',
            width: 165,
            render: (v: number) => formatDateTime(v),
          },
          {
            title: '操作',
            width: 240,
            render: (_, r) => (
              <Space size={6}>
                <Button
                  size="small"
                  icon={<EyeOutlined />}
                  onClick={() => {
                    invokeIpc('purchase:detail', { id: r.id }).then((res) => {
                      if (res.ok) setDetailDto(res.data);
                      else showAppError(res.error);
                    });
                  }}
                >
                  明细
                </Button>
                {r.status === 'draft' && (
                  <>
                    <Button size="small" onClick={() => void openEditDraft(r.id)}>
                      编辑
                    </Button>
                    {((r.type === 'in' && canApproveIn) ||
                      (r.type === 'return' && canApproveRet)) && (
                      <Popconfirm
                        title={`确认审核${r.type === 'in' ? '入库' : '退货'}单 ${r.orderNo} 吗？审核后将更新库存与加权成本。`}
                        onConfirm={() => void handleApproveExisting(r.id)}
                      >
                        <Button size="small" type="primary" icon={<CheckCircleOutlined />}>
                          审核
                        </Button>
                      </Popconfirm>
                    )}
                    <Popconfirm
                      title="确定作废该草稿单吗？"
                      onConfirm={() => void handleVoidExisting(r.id)}
                    >
                      <Button size="small" danger icon={<StopOutlined />} />
                    </Popconfirm>
                  </>
                )}
              </Space>
            ),
          },
        ]}
      />

      {/* 新建 / 编辑采购单抽屉 */}
      <Drawer
        open={drawerOpen}
        title={
          editingId
            ? `编辑${poType === 'in' ? '采购入库' : '采购退货'}草稿单`
            : poType === 'in'
              ? '新建采购入库单（审核后自动重算移动加权平均成本）'
              : '新建采购退货单（退回供应商并冲减库存与应付账）'
        }
        width={900}
        onClose={() => setDrawerOpen(false)}
        extra={
          <Space>
            <Button onClick={() => setDrawerOpen(false)}>取消</Button>
            <Button loading={saving} onClick={() => void handleSaveOrder(false)}>
              保存草稿
            </Button>
            {canAutoApproveCurrent && (
              <Button
                type="primary"
                loading={saving}
                icon={<CheckCircleOutlined />}
                onClick={() => void handleSaveOrder(true)}
              >
                保存并立即审核入账
              </Button>
            )}
          </Space>
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={
            poType === 'in'
              ? '提示：支持扫单品条码或整箱条码（整箱入库自动按换算比折算到单品库存），可选填生产日期以便系统自动监控保质期临期预警。'
              : '提示：采购退货审核后将扣减当前库存，并同步冲减对应供应商的应付款余额。'
          }
        />

        <Space wrap style={{ marginBottom: 12, width: '100%' }}>
          <span>供应商：</span>
          <Select
            style={{ width: 240 }}
            value={poSupplierId}
            onChange={setPoSupplierId}
            placeholder="请选择供货商"
            options={suppliers.map((s) => ({
              value: s.id,
              label: `${s.name} (应付:${fenToYuanString(s.payableAmount, true)})`,
            }))}
          />
          <span>单据备注：</span>
          <Input
            style={{ width: 320 }}
            value={poRemark}
            onChange={(e) => setPoRemark(e.target.value)}
            placeholder="如：周三常规补货 / 临期协商退回厂家"
          />
        </Space>

        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <Input
            size="large"
            prefix={<BarcodeOutlined />}
            value={scanKeyword}
            onChange={(e) => setScanKeyword(e.target.value)}
            onPressEnter={() => void handleScanOrSearch()}
            placeholder="扫描商品条码，或输入商品拼音首字母 / 名称按回车添加"
          />
          <Button size="large" type="primary" onClick={() => void handleScanOrSearch()}>
            添加商品
          </Button>
        </div>

        {searchCandidates.length > 0 && (
          <div
            style={{
              marginBottom: 12,
              padding: 8,
              background: '#eff6ff',
              borderRadius: 6,
              border: '1px solid #bfdbfe',
            }}
          >
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              匹配到多个商品，请点击选择加入单据：
            </Typography.Text>
            <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {searchCandidates.map((c) => (
                <Button key={c.skuId} size="small" onClick={() => appendSkuHit(c)}>
                  {c.name} {c.specText ? `(${c.specText})` : ''} · 售价{fenToYuanString(c.retailPrice, true)}
                </Button>
              ))}
            </div>
          </div>
        )}

        <Table
          rowKey="skuId"
          size="small"
          pagination={false}
          dataSource={rows}
          locale={{ emptyText: '请扫码或搜索添加采购商品明细' }}
          columns={[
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
              title: '数量',
              width: 120,
              render: (_, r, idx) => (
                <InputNumber
                  size="small"
                  min={r.isWeighted ? 0.001 : 1}
                  step={r.isWeighted ? 0.5 : 1}
                  precision={r.isWeighted ? 3 : 0}
                  value={r.qtyInput}
                  onChange={(v) => {
                    const next = v ?? 1;
                    setRows((prev) =>
                      prev.map((it, i) => (i === idx ? { ...it, qtyInput: next } : it)),
                    );
                  }}
                  style={{ width: '100%' }}
                />
              ),
            },
            {
              title: `${poType === 'in' ? '进货' : '退货'}单价(元)`,
              width: 130,
              render: (_, r, idx) => (
                <InputNumber
                  size="small"
                  min={0}
                  precision={2}
                  prefix="¥"
                  value={r.priceYuanInput}
                  onChange={(v) => {
                    const next = v ?? 0;
                    setRows((prev) =>
                      prev.map((it, i) => (i === idx ? { ...it, priceYuanInput: next } : it)),
                    );
                  }}
                  style={{ width: '100%' }}
                />
              ),
            },
            {
              title: '行小计',
              width: 105,
              align: 'right',
              render: (_, r) => {
                try {
                  const amt = divRound(
                    yuanToFen(r.priceYuanInput) * qtyToMilli(r.qtyInput, r.isWeighted),
                    1000,
                  );
                  return <strong>{fenToYuanString(amt, true)}</strong>;
                } catch {
                  return '-';
                }
              },
            },
            ...(poType === 'in'
              ? [
                  {
                    title: '生产日期 (选填)',
                    width: 145,
                    render: (_: unknown, r: DraftPoRow, idx: number) => (
                      <Input
                        size="small"
                        placeholder="YYYY-MM-DD"
                        value={r.productionDate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setRows((prev) =>
                            prev.map((it, i) => (i === idx ? { ...it, productionDate: val } : it)),
                          );
                        }}
                      />
                    ),
                  },
                ]
              : []),
            {
              title: '移除',
              width: 55,
              align: 'center',
              render: (_, __, idx) => (
                <Button
                  size="small"
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => setRows((prev) => prev.filter((___, i) => i !== idx))}
                />
              ),
            },
          ]}
        />

        <div
          style={{
            marginTop: 14,
            textAlign: 'right',
            fontSize: 16,
            fontWeight: 800,
          }}
        >
          共 {rows.length} 项商品 · 单据合计金额：{' '}
          <span style={{ fontSize: 24, color: '#dc2626' }}>
            {fenToYuanString(draftTotalFen, true)}
          </span>
        </div>
      </Drawer>

      {/* 查看采购单详情弹窗 */}
      <Modal
        open={Boolean(detailDto)}
        title={`采购单详情 — ${detailDto?.orderNo ?? ''}`}
        onCancel={() => setDetailDto(null)}
        footer={<Button onClick={() => setDetailDto(null)}>关闭</Button>}
        width={780}
      >
        {detailDto && (
          <>
            <Descriptions bordered size="small" column={3} style={{ marginBottom: 12 }}>
              <Descriptions.Item label="供应商">{detailDto.supplierName}</Descriptions.Item>
              <Descriptions.Item label="单据类型">
                {detailDto.type === 'in' ? '采购入库单' : '采购退货单'}
              </Descriptions.Item>
              <Descriptions.Item label="单据总额">
                <strong>{fenToYuanString(detailDto.totalAmountFen, true)}</strong>
              </Descriptions.Item>
              <Descriptions.Item label="制单人">{detailDto.createdByName || '-'}</Descriptions.Item>
              <Descriptions.Item label="审核人">
                {detailDto.approvedByName || '未审核'}
              </Descriptions.Item>
              <Descriptions.Item label="备注">{detailDto.remark || '-'}</Descriptions.Item>
            </Descriptions>

            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={detailDto.items ?? []}
              columns={[
                { title: '行号', dataIndex: 'lineNo', width: 55 },
                { title: '条码', dataIndex: 'barcode', width: 135 },
                { title: '商品名称', dataIndex: 'productName' },
                {
                  title: '数量',
                  width: 95,
                  align: 'right',
                  render: (_, r) =>
                    `${milliToQtyString(r.qtyMilli, r.isWeighted)} ${r.unitName || ''}`,
                },
                {
                  title: '单价',
                  dataIndex: 'priceFen',
                  width: 95,
                  align: 'right',
                  render: (v: number) => fenToYuanString(v, true),
                },
                {
                  title: '金额',
                  dataIndex: 'amountFen',
                  width: 105,
                  align: 'right',
                  render: (v: number) => <strong>{fenToYuanString(v, true)}</strong>,
                },
                {
                  title: '生产日期',
                  dataIndex: 'productionDate',
                  width: 110,
                  render: (v: string | null) => v || '-',
                },
              ]}
            />
          </>
        )}
      </Modal>
    </div>
  );
};
