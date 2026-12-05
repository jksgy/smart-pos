/**
 * 库存盘点（全盘/分类盘/抽盘、多人分区扫码累加、销售冻结、盈亏审核）与商品报损/报溢管理页签
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Drawer,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  BarcodeOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  EyeOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { fenToYuanString, milliToQtyString, qtyToMilli } from '@shared/money';
import {
  STOCK_ADJUST_REASONS,
  StockAdjustDTO,
  StockAdjustReasonCode,
  StockAdjustType,
  StocktakeDTO,
  StocktakeScopeType,
} from '@shared/types/inventory';
import type { CategoryNodeDTO, PosSkuHitDTO } from '@shared/types/product';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useHasPermission } from '../../../components/PermissionGuard';

function flattenCategories(
  nodes: CategoryNodeDTO[],
  prefix = '',
): Array<{ value: number; label: string }> {
  const out: Array<{ value: number; label: string }> = [];
  for (const n of nodes) {
    const label = prefix ? `${prefix} / ${n.name}` : n.name;
    out.push({ value: n.id, label });
    if (n.children && n.children.length > 0) {
      out.push(...flattenCategories(n.children, label));
    }
  }
  return out;
}

export interface StocktakeAndAdjustTabProps {
  prefillDamageSku?: { skuId: number; barcode: string; productName: string; reasonCode: StockAdjustReasonCode } | null;
  onConsumedPrefill?: () => void;
  onStockChanged: () => void;
}

export const StocktakeAndAdjustTab: React.FC<StocktakeAndAdjustTabProps> = ({
  prefillDamageSku,
  onConsumedPrefill,
  onStockChanged,
}) => {
  const canCreateSt = useHasPermission('stock.stocktake.create');
  const canApproveSt = useHasPermission('stock.stocktake.approve');
  const canCreateAdj = useHasPermission('stock.adjust.create');
  const canApproveAdj = useHasPermission('stock.adjust.approve');

  const [subTab, setSubTab] = useState<'stocktake' | 'adjust'>('stocktake');
  const [tick, setTick] = useState(0);

  // ==================== 盘点列表与新建状态 ====================
  const [stStatusFilter, setStStatusFilter] = useState<'all' | 'counting' | 'approved' | 'void'>('all');
  const [stList, setStList] = useState<StocktakeDTO[]>([]);
  const [stTotal, setStTotal] = useState(0);
  const [stPage, setStPage] = useState(1);

  const [createStOpen, setCreateStOpen] = useState(false);
  const [scopeType, setScopeType] = useState<StocktakeScopeType>('full');
  const [scopeCategoryId, setScopeCategoryId] = useState<number | undefined>(undefined);
  const [sampleScanKw, setSampleScanKw] = useState('');
  const [sampleSkus, setSampleSkus] = useState<Array<{ skuId: number; name: string; barcode: string }>>([]);
  const [freezeSales, setFreezeSales] = useState(false);
  const [stRemark, setStRemark] = useState('');
  const [catOptions, setCatOptions] = useState<Array<{ value: number; label: string }>>([]);

  // 盘点工作台抽屉状态
  const [activeSt, setActiveSt] = useState<StocktakeDTO | null>(null);
  const [scanZone, setScanZone] = useState('前场货架A区');
  const [scanBarcodeInput, setScanBarcodeInput] = useState('');
  const [scanStepQty, setScanStepQty] = useState<number>(1);
  const [fillUncounted, setFillUncounted] = useState(true);

  // ==================== 报损/报溢状态 ====================
  const [adjTypeFilter, setAdjTypeFilter] = useState<'all' | 'damage' | 'overflow'>('all');
  const [adjList, setAdjList] = useState<StockAdjustDTO[]>([]);
  const [adjTotal, setAdjTotal] = useState(0);
  const [adjPage, setAdjPage] = useState(1);

  const [adjDrawerOpen, setAdjDrawerOpen] = useState(false);
  const [adjType, setAdjType] = useState<StockAdjustType>('damage');
  const [adjReason, setAdjReason] = useState<StockAdjustReasonCode>('broken');
  const [adjRemark, setAdjRemark] = useState('');
  const [adjScanKw, setAdjScanKw] = useState('');
  const [adjRows, setAdjRows] = useState<
    Array<{
      skuId: number;
      barcode: string;
      productName: string;
      isWeighted: boolean;
      qtyInput: number;
      remark: string;
    }>
  >([]);
  const [adjDetail, setAdjDetail] = useState<StockAdjustDTO | null>(null);

  useEffect(() => {
    let active = true;
    invokeIpc('category:tree').then((res) => {
      if (active && res.ok) {
        setCatOptions(flattenCategories(res.data));
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (subTab === 'stocktake') {
      invokeIpc('stocktake:query', {
        page: stPage,
        pageSize: 12,
        status: stStatusFilter,
      }).then((res) => {
        if (active && res.ok) {
          setStList(res.data.items);
          setStTotal(res.data.total);
        }
      });
    } else {
      invokeIpc('stockAdjust:query', {
        page: adjPage,
        pageSize: 12,
        type: adjTypeFilter,
        status: 'all',
      }).then((res) => {
        if (active && res.ok) {
          setAdjList(res.data.items);
          setAdjTotal(res.data.total);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [subTab, stPage, stStatusFilter, adjPage, adjTypeFilter, tick]);

  // 接收从临期/过期预警跳入的一键报损预填
  useEffect(() => {
    if (!prefillDamageSku) return;
    let active = true;
    invokeIpc('product:lookupBarcode', { barcode: prefillDamageSku.barcode }).then((res) => {
      if (!active) return;
      const hit = res.ok ? res.data.hit : null;
      setSubTab('adjust');
      setAdjType('damage');
      setAdjReason(prefillDamageSku.reasonCode);
      setAdjRemark('库存临期/过期预警转报损');
      setAdjRows([
        {
          skuId: prefillDamageSku.skuId,
          barcode: prefillDamageSku.barcode,
          productName: prefillDamageSku.productName,
          isWeighted: hit?.productType === 'weighted',
          qtyInput: 1,
          remark: '预警下架报损',
        },
      ]);
      setAdjDrawerOpen(true);
      onConsumedPrefill?.();
    });
    return () => {
      active = false;
    };
  }, [prefillDamageSku, onConsumedPrefill]);

  // ==================== 盘点操作方法 ====================

  const handleAddSampleSku = async (): Promise<void> => {
    const q = sampleScanKw.trim();
    if (!q) return;
    setSampleScanKw('');
    const bc = await invokeIpc('product:lookupBarcode', { barcode: q });
    const hit: PosSkuHitDTO | null = bc.ok && bc.data.hit
      ? bc.data.hit
      : await invokeIpc('product:fastSearch', { keyword: q, limit: 1 }).then((r) =>
          r.ok ? (r.data.items[0] ?? null) : null,
        );
    if (!hit) {
      message.warning(`未找到商品「${q}」`);
      return;
    }
    setSampleSkus((prev) =>
      prev.some((s) => s.skuId === hit.skuId)
        ? prev
        : [...prev, { skuId: hit.skuId, name: hit.name, barcode: hit.primaryBarcode }],
    );
  };

  const handleCreateStocktake = async (): Promise<void> => {
    const res = await invokeIpc('stocktake:create', {
      scopeType,
      categoryId: scopeType === 'category' ? scopeCategoryId : undefined,
      sampleSkuIds: scopeType === 'sample' ? sampleSkus.map((s) => s.skuId) : undefined,
      freezeSales,
      remark: stRemark.trim(),
    });
    if (!res.ok) return showAppError(res.error);
    message.success(`盘点单 ${res.data.stocktakeNo} 已创建，请开始扫码录入实盘数量`);
    setCreateStOpen(false);
    setTick((t) => t + 1);
    setActiveSt(res.data);
    if (freezeSales) onStockChanged();
  };

  const handleZoneScanSubmit = async (): Promise<void> => {
    if (!activeSt) return;
    const kw = scanBarcodeInput.trim();
    if (!kw) return;
    setScanBarcodeInput('');

    const bc = await invokeIpc('product:lookupBarcode', { barcode: kw });
    const hit: PosSkuHitDTO | null = bc.ok && bc.data.hit
      ? bc.data.hit
      : await invokeIpc('product:fastSearch', { keyword: kw, limit: 1 }).then((r) =>
          r.ok ? (r.data.items[0] ?? null) : null,
        );
    if (!hit) {
      message.warning(`未识别到商品「${kw}」`);
      return;
    }

    const qtyMilli = hit.weightedParsed
      ? hit.weightedParsed.weightMilli
      : qtyToMilli(scanStepQty, hit.productType === 'weighted');

    const res = await invokeIpc('stocktake:recordScan', {
      stocktakeId: activeSt.id,
      skuId: hit.skuId,
      qtyMilli,
      zone: scanZone.trim() || '默认盘点区',
    });
    if (!res.ok) return showAppError(res.error);
    setActiveSt(res.data);
    message.success(`已累加 [${scanZone}] ${hit.name} +${milliToQtyString(qtyMilli, hit.productType === 'weighted')}`);
  };

  const handleApproveStocktake = async (): Promise<void> => {
    if (!activeSt) return;
    const res = await invokeIpc('stocktake:approve', {
      stocktakeId: activeSt.id,
      fillUncountedWithBook: fillUncounted,
    });
    if (!res.ok) return showAppError(res.error);
    message.success(`盘点单 ${res.data.stocktakeNo} 已审核调账，盈亏流水已写入库存台账！`);
    setActiveSt(res.data);
    setTick((t) => t + 1);
    onStockChanged();
  };

  // ==================== 报损/报溢操作方法 ====================

  const handleAddAdjustSku = async (): Promise<void> => {
    const kw = adjScanKw.trim();
    if (!kw) return;
    setAdjScanKw('');
    const bc = await invokeIpc('product:lookupBarcode', { barcode: kw });
    const hit: PosSkuHitDTO | null = bc.ok && bc.data.hit
      ? bc.data.hit
      : await invokeIpc('product:fastSearch', { keyword: kw, limit: 1 }).then((r) =>
          r.ok ? (r.data.items[0] ?? null) : null,
        );
    if (!hit) {
      message.warning(`未找到商品「${kw}」`);
      return;
    }
    setAdjRows((prev) => {
      const idx = prev.findIndex((x) => x.skuId === hit.skuId);
      if (idx >= 0) {
        return prev.map((x, i) => (i === idx ? { ...x, qtyInput: x.qtyInput + 1 } : x));
      }
      return [
        ...prev,
        {
          skuId: hit.skuId,
          barcode: hit.primaryBarcode,
          productName: hit.name,
          isWeighted: hit.productType === 'weighted',
          qtyInput: 1,
          remark: '',
        },
      ];
    });
  };

  const handleSaveAdjust = async (autoApprove: boolean): Promise<void> => {
    if (adjRows.length === 0) {
      message.warning('请至少添加一件商品');
      return;
    }
    let items: Array<{ skuId: number; qtyMilli: number; remark: string }>;
    try {
      items = adjRows.map((r) => ({
        skuId: r.skuId,
        qtyMilli: qtyToMilli(r.qtyInput, r.isWeighted),
        remark: r.remark,
      }));
    } catch (err) {
      message.error(err instanceof Error ? err.message : '数量格式错误');
      return;
    }

    const res = await invokeIpc('stockAdjust:save', {
      type: adjType,
      reasonCode: adjReason,
      remark: adjRemark.trim(),
      items,
      autoApprove,
    });
    if (!res.ok) return showAppError(res.error);
    message.success(
      autoApprove
        ? `${adjType === 'damage' ? '报损单' : '报溢单'} ${res.data.adjustNo} 已审核生效！`
        : `草稿单 ${res.data.adjustNo} 已保存`,
    );
    setAdjDrawerOpen(false);
    setTick((t) => t + 1);
    if (autoApprove) onStockChanged();
  };

  return (
    <div>
      <Tabs
        activeKey={subTab}
        onChange={(k) => setSubTab(k as 'stocktake' | 'adjust')}
        items={[
          {
            key: 'stocktake',
            label: '库存盘点单（支持多人分区扫码累加 · 盘点冻结）',
            children: (
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    marginBottom: 12,
                  }}
                >
                  <Space>
                    <Radio.Group
                      value={stStatusFilter}
                      onChange={(e) => {
                        setStPage(1);
                        setStStatusFilter(e.target.value as typeof stStatusFilter);
                      }}
                      optionType="button"
                      buttonStyle="solid"
                    >
                      <Radio.Button value="all">全部盘点单</Radio.Button>
                      <Radio.Button value="counting">盘点进行中</Radio.Button>
                      <Radio.Button value="approved">已审核调账</Radio.Button>
                      <Radio.Button value="void">已作废</Radio.Button>
                    </Radio.Group>
                    <Button icon={<ReloadOutlined />} onClick={() => setTick((t) => t + 1)}>
                      刷新
                    </Button>
                  </Space>

                  {canCreateSt && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        setScopeType('full');
                        setSampleSkus([]);
                        setFreezeSales(false);
                        setStRemark('');
                        setCreateStOpen(true);
                      }}
                    >
                      发起新库存盘点
                    </Button>
                  )}
                </div>

                <Table
                  rowKey="id"
                  size="middle"
                  dataSource={stList}
                  pagination={{
                    current: stPage,
                    pageSize: 12,
                    total: stTotal,
                    onChange: setStPage,
                  }}
                  columns={[
                    {
                      title: '盘点单号',
                      dataIndex: 'stocktakeNo',
                      width: 155,
                      render: (v: string, r) => (
                        <span>
                          {r.freezeSales && r.status === 'counting' && (
                            <Tag icon={<LockOutlined />} color="error">
                              冻结销售中
                            </Tag>
                          )}
                          <strong>{v}</strong>
                        </span>
                      ),
                    },
                    { title: '盘点范围', dataIndex: 'scopeLabel', width: 175 },
                    {
                      title: '已盘进度',
                      width: 115,
                      render: (_, r) => `${r.countedItemCount} / ${r.itemCount} 项`,
                    },
                    {
                      title: '盘盈金额',
                      dataIndex: 'profitAmountFen',
                      align: 'right',
                      render: (v: number | null) =>
                        v !== null ? (
                          <span style={{ color: '#16a34a', fontWeight: 600 }}>
                            +{fenToYuanString(v, true)}
                          </span>
                        ) : (
                          '***'
                        ),
                    },
                    {
                      title: '盘亏金额',
                      dataIndex: 'lossAmountFen',
                      align: 'right',
                      render: (v: number | null) =>
                        v !== null ? (
                          <span style={{ color: '#dc2626', fontWeight: 600 }}>
                            -{fenToYuanString(v, true)}
                          </span>
                        ) : (
                          '***'
                        ),
                    },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      width: 105,
                      render: (s: string) =>
                        s === 'counting' ? (
                          <Tag color="processing">盘点中</Tag>
                        ) : s === 'approved' ? (
                          <Tag color="success">已调账</Tag>
                        ) : (
                          <Tag>已作废</Tag>
                        ),
                    },
                    {
                      title: '发起时间',
                      dataIndex: 'createdAt',
                      width: 165,
                      render: (v: number) => formatDateTime(v),
                    },
                    {
                      title: '操作',
                      width: 175,
                      render: (_, r) => (
                        <Space size={6}>
                          <Button
                            size="small"
                            type={r.status === 'counting' ? 'primary' : 'default'}
                            icon={<EyeOutlined />}
                            onClick={() => {
                              invokeIpc('stocktake:detail', { id: r.id }).then((res) => {
                                if (res.ok) setActiveSt(res.data);
                                else showAppError(res.error);
                              });
                            }}
                          >
                            {r.status === 'counting' ? '进入盘点台' : '查看结果'}
                          </Button>
                          {r.status === 'counting' && canCreateSt && (
                            <Popconfirm
                              title="确定作废该盘点单并解除冻结吗？"
                              onConfirm={() => {
                                invokeIpc('stocktake:void', { id: r.id }).then((res) => {
                                  if (res.ok) {
                                    message.success('盘点单已作废');
                                    setTick((t) => t + 1);
                                    onStockChanged();
                                  } else {
                                    showAppError(res.error);
                                  }
                                });
                              }}
                            >
                              <Button size="small" danger icon={<StopOutlined />} />
                            </Popconfirm>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </div>
            ),
          },
          {
            key: 'adjust',
            label: '商品报损 / 报溢单（过期·破损·丢失·自用）',
            children: (
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    marginBottom: 12,
                  }}
                >
                  <Space>
                    <Radio.Group
                      value={adjTypeFilter}
                      onChange={(e) => {
                        setAdjPage(1);
                        setAdjTypeFilter(e.target.value as typeof adjTypeFilter);
                      }}
                      optionType="button"
                      buttonStyle="solid"
                    >
                      <Radio.Button value="all">全部单据</Radio.Button>
                      <Radio.Button value="damage">报损单 (BS)</Radio.Button>
                      <Radio.Button value="overflow">报溢单 (BY)</Radio.Button>
                    </Radio.Group>
                    <Button icon={<ReloadOutlined />} onClick={() => setTick((t) => t + 1)}>
                      刷新
                    </Button>
                  </Space>

                  {canCreateAdj && (
                    <Space>
                      <Button
                        danger
                        type="primary"
                        icon={<PlusOutlined />}
                        onClick={() => {
                          setAdjType('damage');
                          setAdjReason('broken');
                          setAdjRemark('');
                          setAdjRows([]);
                          setAdjDrawerOpen(true);
                        }}
                      >
                        新建商品报损单
                      </Button>
                      <Button
                        icon={<PlusOutlined />}
                        onClick={() => {
                          setAdjType('overflow');
                          setAdjReason('other');
                          setAdjRemark('');
                          setAdjRows([]);
                          setAdjDrawerOpen(true);
                        }}
                      >
                        新建商品报溢单
                      </Button>
                    </Space>
                  )}
                </div>

                <Table
                  rowKey="id"
                  size="middle"
                  dataSource={adjList}
                  pagination={{
                    current: adjPage,
                    pageSize: 12,
                    total: adjTotal,
                    onChange: setAdjPage,
                  }}
                  columns={[
                    { title: '单据编号', dataIndex: 'adjustNo', width: 155, render: (v: string) => <strong>{v}</strong> },
                    {
                      title: '类型',
                      dataIndex: 'type',
                      width: 95,
                      render: (t: StockAdjustType) =>
                        t === 'damage' ? <Tag color="red">报损出库</Tag> : <Tag color="green">报溢入库</Tag>,
                    },
                    { title: '原因分类', dataIndex: 'reasonLabel', width: 150 },
                    {
                      title: '成本金额合计',
                      dataIndex: 'totalCostAmountFen',
                      align: 'right',
                      render: (v: number | null) =>
                        v !== null ? <strong>{fenToYuanString(v, true)}</strong> : '***',
                    },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      width: 100,
                      render: (s: string) =>
                        s === 'approved' ? (
                          <Tag color="success">已审核</Tag>
                        ) : s === 'draft' ? (
                          <Tag color="processing">草稿</Tag>
                        ) : (
                          <Tag>已作废</Tag>
                        ),
                    },
                    { title: '制单人', dataIndex: 'createdByName', width: 90 },
                    { title: '备注', dataIndex: 'remark', ellipsis: true },
                    {
                      title: '时间',
                      dataIndex: 'createdAt',
                      width: 165,
                      render: (v: number) => formatDateTime(v),
                    },
                    {
                      title: '操作',
                      width: 185,
                      render: (_, r) => (
                        <Space size={6}>
                          <Button
                            size="small"
                            icon={<EyeOutlined />}
                            onClick={() => {
                              invokeIpc('stockAdjust:detail', { id: r.id }).then((res) => {
                                if (res.ok) setAdjDetail(res.data);
                                else showAppError(res.error);
                              });
                            }}
                          >
                            详情
                          </Button>
                          {r.status === 'draft' && canApproveAdj && (
                            <Popconfirm
                              title={`确认审核单据 ${r.adjustNo} 并调整库存吗？`}
                              onConfirm={() => {
                                invokeIpc('stockAdjust:approve', { id: r.id }).then((res) => {
                                  if (res.ok) {
                                    message.success('审核完成，库存已更新');
                                    setTick((t) => t + 1);
                                    onStockChanged();
                                  } else {
                                    showAppError(res.error);
                                  }
                                });
                              }}
                            >
                              <Button size="small" type="primary">
                                审核
                              </Button>
                            </Popconfirm>
                          )}
                          {r.status === 'draft' && canCreateAdj && (
                            <Popconfirm
                              title="确定作废该草稿单吗？"
                              onConfirm={() => {
                                invokeIpc('stockAdjust:void', { id: r.id }).then((res) => {
                                  if (res.ok) {
                                    message.success('已作废');
                                    setTick((t) => t + 1);
                                  } else {
                                    showAppError(res.error);
                                  }
                                });
                              }}
                            >
                              <Button size="small" danger icon={<StopOutlined />} />
                            </Popconfirm>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </div>
            ),
          },
        ]}
      />

      {/* 新建盘点单弹窗 */}
      <Modal
        open={createStOpen}
        title="发起库存盘点单"
        okText="生成账面快照并开始盘点"
        onOk={() => void handleCreateStocktake()}
        onCancel={() => setCreateStOpen(false)}
        width={560}
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <div>
            <div style={{ marginBottom: 6, fontWeight: 600 }}>1. 选择盘点范围：</div>
            <Radio.Group
              value={scopeType}
              onChange={(e) => setScopeType(e.target.value as StocktakeScopeType)}
              optionType="button"
              buttonStyle="solid"
            >
              <Radio.Button value="full">全店实物商品全盘</Radio.Button>
              <Radio.Button value="category">按商品分类盘点</Radio.Button>
              <Radio.Button value="sample">指定商品抽盘</Radio.Button>
            </Radio.Group>
          </div>

          {scopeType === 'category' && (
            <Select
              style={{ width: '100%' }}
              placeholder="请选择要盘点的分类（自动包含下级子分类）"
              value={scopeCategoryId}
              onChange={setScopeCategoryId}
              options={catOptions}
            />
          )}

          {scopeType === 'sample' && (
            <div>
              <Space.Compact style={{ width: '100%', marginBottom: 8 }}>
                <Input
                  value={sampleScanKw}
                  onChange={(e) => setSampleScanKw(e.target.value)}
                  onPressEnter={() => void handleAddSampleSku()}
                  placeholder="扫码或输入商品拼音/名称按回车添加抽盘商品"
                />
                <Button type="primary" onClick={() => void handleAddSampleSku()}>
                  添加
                </Button>
              </Space.Compact>
              <Space wrap>
                {sampleSkus.map((s) => (
                  <Tag
                    key={s.skuId}
                    closable
                    onClose={() =>
                      setSampleSkus((prev) => prev.filter((x) => x.skuId !== s.skuId))
                    }
                  >
                    {s.name} ({s.barcode})
                  </Tag>
                ))}
              </Space>
            </div>
          )}

          <div
            style={{
              padding: 10,
              background: '#fffbeb',
              borderRadius: 6,
              border: '1px solid #fde68a',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <div style={{ fontWeight: 600 }}>盘点期间冻结该批商品前台销售</div>
              <div style={{ fontSize: 12, color: '#92400e' }}>
                开启后，收银台在盘点审核完成前将暂停销售盘点单内的商品，杜绝边卖边盘误差
              </div>
            </div>
            <Switch checked={freezeSales} onChange={setFreezeSales} />
          </div>

          <Input
            placeholder="盘点备注（如：月末全店例行大盘点 / 烟酒专柜抽盘）"
            value={stRemark}
            onChange={(e) => setStRemark(e.target.value)}
          />
        </Space>
      </Modal>

      {/* 盘点工作台抽屉 */}
      <Drawer
        open={Boolean(activeSt)}
        title={`库存盘点工作台 — ${activeSt?.stocktakeNo ?? ''} (${activeSt?.scopeLabel ?? ''})`}
        width={980}
        onClose={() => setActiveSt(null)}
        extra={
          activeSt?.status === 'counting' && canApproveSt ? (
            <Space>
              <Checkbox checked={fillUncounted} onChange={(e) => setFillUncounted(e.target.checked)}>
                未盘商品默认按账面数填平
              </Checkbox>
              <Popconfirm
                title="确认审核盘点结果并正式调整库存快照与台账吗？"
                onConfirm={() => void handleApproveStocktake()}
              >
                <Button type="primary" icon={<CheckCircleOutlined />}>
                  审核盘点并调账生效
                </Button>
              </Popconfirm>
            </Space>
          ) : null
        }
      >
        {activeSt && (
          <>
            {activeSt.status === 'counting' && (
              <div
                style={{
                  padding: 12,
                  background: '#eff6ff',
                  border: '1px solid #93c5fd',
                  borderRadius: 8,
                  marginBottom: 12,
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: 8 }}>
                  多人分区扫码累加录入（扫单品或整箱码自动累加实盘数）：
                </div>
                <Space wrap>
                  <Select
                    style={{ width: 155 }}
                    value={scanZone}
                    onChange={setScanZone}
                    options={[
                      { value: '前场货架A区', label: '前场货架A区' },
                      { value: '冷柜饮料区', label: '冷柜饮料区' },
                      { value: '收银台堆头区', label: '收银台堆头区' },
                      { value: '后仓备货区', label: '后仓备货区' },
                    ]}
                  />
                  <InputNumber
                    min={0.001}
                    value={scanStepQty}
                    onChange={(v) => setScanStepQty(v ?? 1)}
                    addonBefore="单次累加"
                    style={{ width: 145 }}
                  />
                  <Input
                    style={{ width: 320 }}
                    prefix={<BarcodeOutlined />}
                    value={scanBarcodeInput}
                    onChange={(e) => setScanBarcodeInput(e.target.value)}
                    onPressEnter={() => void handleZoneScanSubmit()}
                    placeholder="请扫描商品条码或输入拼音按回车累加"
                  />
                  <Button type="primary" onClick={() => void handleZoneScanSubmit()}>
                    扫码累加
                  </Button>
                </Space>
              </div>
            )}

            <Table
              rowKey="id"
              size="small"
              pagination={{ pageSize: 12 }}
              dataSource={activeSt.items ?? []}
              columns={[
                { title: '条码', dataIndex: 'barcode', width: 140 },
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
                  title: '账面库存',
                  width: 100,
                  align: 'right',
                  render: (_, r) => milliToQtyString(r.bookQtyMilli, r.isWeighted),
                },
                {
                  title: '实盘数量',
                  width: 135,
                  align: 'right',
                  render: (_, r) =>
                    activeSt.status === 'counting' && canCreateSt ? (
                      <InputNumber
                        size="small"
                        min={0}
                        step={r.isWeighted ? 0.1 : 1}
                        precision={r.isWeighted ? 3 : 0}
                        placeholder="未盘"
                        value={
                          r.countedQtyMilli !== null
                            ? Number(milliToQtyString(r.countedQtyMilli, r.isWeighted))
                            : null
                        }
                        onChange={(v) => {
                          if (v === null) return;
                          invokeIpc('stocktake:setItemCount', {
                            stocktakeId: activeSt.id,
                            skuId: r.skuId,
                            countedQtyMilli: qtyToMilli(v, r.isWeighted),
                            zone: '表格人工核定',
                          }).then((res) => {
                            if (res.ok) setActiveSt(res.data);
                            else showAppError(res.error);
                          });
                        }}
                        style={{ width: '100%' }}
                      />
                    ) : r.countedQtyMilli !== null ? (
                      <strong>{milliToQtyString(r.countedQtyMilli, r.isWeighted)}</strong>
                    ) : (
                      '-'
                    ),
                },
                {
                  title: '盈亏数量',
                  width: 110,
                  align: 'right',
                  render: (_, r) => {
                    if (r.diffQtyMilli === null) return <Tag>待盘</Tag>;
                    if (r.diffQtyMilli === 0) return <Tag color="green">相符</Tag>;
                    return r.diffQtyMilli > 0 ? (
                      <Tag color="blue">+{milliToQtyString(r.diffQtyMilli, r.isWeighted)}</Tag>
                    ) : (
                      <Tag color="red">{milliToQtyString(r.diffQtyMilli, r.isWeighted)}</Tag>
                    );
                  },
                },
                {
                  title: '盈亏成本金额',
                  width: 120,
                  align: 'right',
                  render: (_, r) => {
                    if (r.diffAmountFen === null) return '***';
                    if (r.diffAmountFen === 0) return '¥0.00';
                    return (
                      <strong style={{ color: r.diffAmountFen > 0 ? '#16a34a' : '#dc2626' }}>
                        {r.diffAmountFen > 0
                          ? `+${fenToYuanString(r.diffAmountFen, true)}`
                          : fenToYuanString(r.diffAmountFen, true)}
                      </strong>
                    );
                  },
                },
              ]}
            />

            {(activeSt.recentScanRecords?.length ?? 0) > 0 && (
              <div style={{ marginTop: 12 }}>
                <Typography.Text strong style={{ fontSize: 12 }}>
                  最近分区扫码录入流水（支持多人多区域核对）：
                </Typography.Text>
                <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {activeSt.recentScanRecords!.slice(0, 12).map((rec) => (
                    <Tag key={rec.id} color="geekblue">
                      [{rec.zone}] {rec.productName} ({rec.countedByName ?? '员工'} 录入)
                    </Tag>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </Drawer>

      {/* 新建报损/报溢抽屉 */}
      <Drawer
        open={adjDrawerOpen}
        title={adjType === 'damage' ? '新建商品报损单 (BS)' : '新建商品报溢单 (BY)'}
        width={760}
        onClose={() => setAdjDrawerOpen(false)}
        extra={
          <Space>
            <Button onClick={() => setAdjDrawerOpen(false)}>取消</Button>
            <Button onClick={() => void handleSaveAdjust(false)}>保存草稿</Button>
            {canApproveAdj && (
              <Button type="primary" onClick={() => void handleSaveAdjust(true)}>
                保存并立即审核
              </Button>
            )}
          </Space>
        }
      >
        <Alert
          type={adjType === 'damage' ? 'warning' : 'info'}
          showIcon
          style={{ marginBottom: 12 }}
          message={
            adjType === 'damage'
              ? '报损审核后将按当前移动加权平均成本自动核算损耗金额，并扣减可售库存。'
              : '报溢审核后将增加可售库存并同步记入库存变动台账。'
          }
        />

        <Space wrap style={{ marginBottom: 12 }}>
          <span>原因分类：</span>
          <Select
            style={{ width: 200 }}
            value={adjReason}
            onChange={setAdjReason}
            options={STOCK_ADJUST_REASONS.map((r) => ({ value: r.code, label: r.label }))}
          />
          <span>备注：</span>
          <Input
            style={{ width: 320 }}
            value={adjRemark}
            onChange={(e) => setAdjRemark(e.target.value)}
            placeholder="填写具体说明"
          />
        </Space>

        <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
          <Input
            size="large"
            prefix={<BarcodeOutlined />}
            value={adjScanKw}
            onChange={(e) => setAdjScanKw(e.target.value)}
            onPressEnter={() => void handleAddAdjustSku()}
            placeholder="扫描商品条码或输入拼音首字母按回车添加"
          />
          <Button size="large" type="primary" onClick={() => void handleAddAdjustSku()}>
            添加商品
          </Button>
        </Space.Compact>

        <Table
          rowKey="skuId"
          size="small"
          pagination={false}
          dataSource={adjRows}
          columns={[
            { title: '条码', dataIndex: 'barcode', width: 140 },
            { title: '商品名称', dataIndex: 'productName' },
            {
              title: `${adjType === 'damage' ? '报损' : '报溢'}数量`,
              width: 135,
              render: (_, r, idx) => (
                <InputNumber
                  size="small"
                  min={r.isWeighted ? 0.001 : 1}
                  step={r.isWeighted ? 0.1 : 1}
                  precision={r.isWeighted ? 3 : 0}
                  value={r.qtyInput}
                  onChange={(v) => {
                    const next = v ?? 1;
                    setAdjRows((prev) =>
                      prev.map((it, i) => (i === idx ? { ...it, qtyInput: next } : it)),
                    );
                  }}
                  style={{ width: '100%' }}
                />
              ),
            },
            {
              title: '行备注',
              width: 180,
              render: (_, r, idx) => (
                <Input
                  size="small"
                  value={r.remark}
                  onChange={(e) => {
                    const val = e.target.value;
                    setAdjRows((prev) =>
                      prev.map((it, i) => (i === idx ? { ...it, remark: val } : it)),
                    );
                  }}
                />
              ),
            },
            {
              title: '移除',
              width: 55,
              render: (_, __, idx) => (
                <Button
                  size="small"
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  onClick={() => setAdjRows((prev) => prev.filter((___, i) => i !== idx))}
                />
              ),
            },
          ]}
        />
      </Drawer>

      {/* 报损/报溢详情弹窗 */}
      <Modal
        open={Boolean(adjDetail)}
        title={`单据详情 — ${adjDetail?.adjustNo ?? ''}`}
        onCancel={() => setAdjDetail(null)}
        footer={<Button onClick={() => setAdjDetail(null)}>关闭</Button>}
        width={680}
      >
        {adjDetail && (
          <>
            <Descriptions bordered size="small" column={2} style={{ marginBottom: 12 }}>
              <Descriptions.Item label="类型">
                {adjDetail.type === 'damage' ? '报损出库单' : '报溢入库单'}
              </Descriptions.Item>
              <Descriptions.Item label="原因">{adjDetail.reasonLabel}</Descriptions.Item>
              <Descriptions.Item label="制单人">{adjDetail.createdByName || '-'}</Descriptions.Item>
              <Descriptions.Item label="审核人">
                {adjDetail.approvedByName || '未审核'}
              </Descriptions.Item>
            </Descriptions>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={adjDetail.items ?? []}
              columns={[
                { title: '条码', dataIndex: 'barcode', width: 135 },
                { title: '商品名称', dataIndex: 'productName' },
                {
                  title: '数量',
                  width: 95,
                  align: 'right',
                  render: (_, r) => milliToQtyString(r.qtyMilli, r.isWeighted),
                },
                {
                  title: '成本金额',
                  width: 110,
                  align: 'right',
                  render: (_, r) =>
                    r.costAmountFen !== null ? fenToYuanString(r.costAmountFen, true) : '***',
                },
              ]}
            />
          </>
        )}
      </Modal>
    </div>
  );
};
