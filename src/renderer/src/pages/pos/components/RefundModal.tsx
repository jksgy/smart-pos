/**
 * 收银前台退货退款弹窗 (F7)
 *
 * 支持双模式：
 * 1. 按原单退货：扫码/输入原单号或直接点选当班最近订单 -> 勾选商品行与退货数量 -> 实时分摊计算应退金额 -> 选择良品回库/残次报损/不回库 -> 提交并打印退货凭证；
 * 2. 无原单退货：扫码/搜索商品添加退货明细 -> 输入数量、退款额与必填退货原因 -> 店长单次授权（若无权限） -> 原子落库并打印退货凭证。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Input,
  InputNumber,
  Modal,
  Radio,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import type { InputRef } from 'antd';
import {
  BarcodeOutlined,
  DeleteOutlined,
  PlusOutlined,
  PrinterOutlined,
  RollbackOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { fenToYuanString, milliToQtyString, qtyToMilli, yuanToFen } from '@shared/money';
import { calcOriginOrderRefundPlan } from '@shared/pricing/refund-shift-calc';
import type { PayMethodDTO } from '@shared/types/pos';
import type {
  RefundableOrderDTO,
  RefundStockMode,
  ShiftOverviewDTO,
} from '@shared/types/refund-shift';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useAppStore } from '../../../stores/app-store';
import { playBeepError, playBeepSuccess } from '../../../utils/sound';

export interface RefundModalProps {
  open: boolean;
  initialOrderNo?: string;
  payMethods: PayMethodDTO[];
  isPractice: boolean;
  onClose: () => void;
  onCompleted: (previewTitle: string, previewText: string) => void;
}

interface ManualRefundRow {
  rowKey: string;
  skuId: number | null;
  barcode: string;
  productName: string;
  specText: string;
  isWeighted: boolean;
  qtyInput: number;
  refundYuanInput: number;
}

const REASON_OPTIONS = [
  { value: '顾客无理由/退换货', label: '顾客无理由 / 买错退换货' },
  { value: '商品包装破损或临期', label: '商品包装破损 / 临期质量问题' },
  { value: '收银员重复扫码多收', label: '收银员重复扫码 / 价格异议' },
  { value: '其他协商退货', label: '其他店长协商退货' },
];

const RefundModalBody: React.FC<Omit<RefundModalProps, 'open'>> = ({
  initialOrderNo,
  payMethods,
  isPractice,
  onClose,
  onCompleted,
}) => {
  const enableSound = useAppStore((s) => s.businessSettings.enableSound);
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);

  const [activeTab, setActiveTab] = useState<'with_order' | 'without_order'>('with_order');

  // ==================== Tab 1: 按原单退货状态 ====================
  const [orderNoInput, setOrderNoInput] = useState(initialOrderNo ?? '');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [orderDto, setOrderDto] = useState<RefundableOrderDTO | null>(null);
  const [recentOrders, setRecentOrders] = useState<ShiftOverviewDTO['recentOrders']>([]);

  // key = originItemId, value = 本次勾选退货数量(千分位)
  const [selectedQtyMap, setSelectedQtyMap] = useState<Record<number, number>>({});
  const [stockMode, setStockMode] = useState<RefundStockMode>('restock');
  const [refundPayMethod, setRefundPayMethod] = useState<string>(payMethods[0]?.code ?? 'cash');
  const [reason, setReason] = useState<string>('顾客无理由/退换货');
  const [submitting, setSubmitting] = useState(false);

  // ==================== Tab 2: 无原单退货状态 ====================
  const [manualScanInput, setManualScanInput] = useState('');
  const [manualRows, setManualRows] = useState<ManualRefundRow[]>([]);
  const [manualStockMode, setManualStockMode] = useState<RefundStockMode>('restock');
  const [manualPayMethod, setManualPayMethod] = useState<string>(payMethods[0]?.code ?? 'cash');
  const [manualReason, setManualReason] = useState<string>('');

  const orderInputRef = useRef<InputRef>(null);

  const applyLoadedOrder = (dto: RefundableOrderDTO): void => {
    setOrderDto(dto);
    const nextSelection: Record<number, number> = {};
    for (const it of dto.items) {
      if (it.remainingQtyMilli > 0) {
        nextSelection[it.originItemId] = it.remainingQtyMilli;
      }
    }
    setSelectedQtyMap(nextSelection);
    if (dto.payments.length > 0 && dto.payments[0]) {
      setRefundPayMethod(dto.payments[0].payMethod);
    }
  };

  useEffect(() => {
    let active = true;
    const focusTimer = setTimeout(() => orderInputRef.current?.focus(), 60);

    invokeIpc('shift:currentOverview').then((res) => {
      if (active && res.ok) {
        setRecentOrders(res.data.recentOrders.filter((o) => o.status !== 'refunded'));
      }
    });

    if (initialOrderNo?.trim()) {
      invokeIpc('refund:lookupOrder', { orderNo: initialOrderNo.trim() }).then((res) => {
        if (!active) return;
        if (res.ok) {
          applyLoadedOrder(res.data);
        } else {
          showAppError(res.error);
        }
      });
    }

    return () => {
      active = false;
      clearTimeout(focusTimer);
    };
  }, [initialOrderNo]);

  const handleLookupOrder = async (targetNo?: string): Promise<void> => {
    const no = (targetNo ?? orderNoInput).trim();
    if (!no) {
      message.warning('请扫描或输入销售小票上的 15 位订单号');
      return;
    }
    setLookupLoading(true);
    const res = await invokeIpc('refund:lookupOrder', { orderNo: no });
    setLookupLoading(false);
    if (!res.ok) {
      playBeepError(enableSound);
      showAppError(res.error);
      return;
    }
    playBeepSuccess(enableSound);
    setOrderNoInput(res.data.orderNo);
    applyLoadedOrder(res.data);
  };

  // 实时计算按原单勾选商品的应退明细与封顶总额
  const refundPlan = useMemo(() => {
    if (!orderDto) {
      return {
        lineMap: new Map<number, number>(),
        finalTotalFen: 0,
        selectedCount: 0,
      };
    }
    const calcInputs = orderDto.items
      .filter((it) => {
        const q = selectedQtyMap[it.originItemId] ?? 0;
        return q > 0 && q <= it.remainingQtyMilli;
      })
      .map((it) => ({
        originItemId: it.originItemId,
        originQtyMilli: it.originQtyMilli,
        refundedQtyMilli: it.refundedQtyMilli,
        originAmountFen: it.originAmountFen,
        refundedAmountFen: it.refundedAmountFen,
        requestQtyMilli: selectedQtyMap[it.originItemId]!,
      }));

    const plan = calcOriginOrderRefundPlan(
      calcInputs,
      orderDto.payableAmountFen,
      orderDto.refundedAmountFen,
    );

    const lineMap = new Map<number, number>();
    for (const la of plan.lineAmounts) {
      lineMap.set(la.originItemId, la.lineRefundAmountFen);
    }

    return {
      lineMap,
      finalTotalFen: plan.finalRefundTotalFen,
      selectedCount: calcInputs.length,
    };
  }, [orderDto, selectedQtyMap]);

  const executeWithOrderSubmit = async (grantToken?: string): Promise<void> => {
    if (!orderDto) return;
    const items = Object.entries(selectedQtyMap)
      .map(([idStr, qtyMilli]) => ({ originItemId: Number(idStr), qtyMilli }))
      .filter((x) => x.qtyMilli > 0);

    if (items.length === 0) {
      message.warning('请至少勾选一行要退货的商品');
      return;
    }

    setSubmitting(true);
    const res = await invokeIpc('refund:submitWithOrder', {
      originOrderId: orderDto.orderId,
      items,
      stockMode,
      reasonCode: 'customer_return',
      reason: reason.trim() || '顾客退货',
      payments: [{ payMethod: refundPayMethod, amountFen: refundPlan.finalTotalFen }],
      grantToken,
    });
    setSubmitting(false);

    if (res.ok) {
      playBeepSuccess(enableSound);
      message.success(`退货成功！单号 ${res.data.refundNo}，实退 ¥${fenToYuanString(res.data.refundAmountFen)}`);
      onCompleted(`退货凭证小票 — ${res.data.refundNo}`, res.data.printPreviewText);
      return;
    }

    if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
      playBeepError(enableSound);
      const auth = await requestSupervisorAuth({
        title: `按原单退货授权（单号 ${orderDto.orderNo}）`,
        requiredPermission: 'pos.refund_with_order',
        defaultReason: reason,
      });
      if (auth) {
        await executeWithOrderSubmit(auth.grantToken);
      }
      return;
    }
    showAppError(res.error);
  };

  // ==================== 无原单退货辅助逻辑 ====================

  const handleAddManualBarcode = async (): Promise<void> => {
    const code = manualScanInput.trim();
    if (!code) return;
    setManualScanInput('');

    const lookup = await invokeIpc('product:lookupBarcode', { barcode: code });
    if (lookup.ok && lookup.data.hit) {
      const h = lookup.data.hit;
      playBeepSuccess(enableSound);
      const qtyInit = h.weightedParsed
        ? Number(milliToQtyString(h.weightedParsed.weightMilli, true))
        : 1;
      const amtFen = h.weightedParsed?.amountFen ?? h.retailPrice;
      setManualRows((prev) => [
        ...prev,
        {
          rowKey: `${h.skuId}-${prev.length + 1}`,
          skuId: h.skuId,
          barcode: h.primaryBarcode,
          productName: h.name,
          specText: h.specText,
          isWeighted: h.productType === 'weighted',
          qtyInput: qtyInit,
          refundYuanInput: Number(fenToYuanString(amtFen)),
        },
      ]);
      return;
    }

    const fast = await invokeIpc('product:fastSearch', { keyword: code, limit: 1 });
    if (fast.ok && fast.data.items[0]) {
      const h = fast.data.items[0];
      playBeepSuccess(enableSound);
      setManualRows((prev) => [
        ...prev,
        {
          rowKey: `${h.skuId}-${prev.length + 1}`,
          skuId: h.skuId,
          barcode: h.primaryBarcode,
          productName: h.name,
          specText: h.specText,
          isWeighted: h.productType === 'weighted',
          qtyInput: 1,
          refundYuanInput: Number(fenToYuanString(h.retailPrice)),
        },
      ]);
      return;
    }

    playBeepError(enableSound);
    message.warning(`未找到商品「${code}」，您可点击“添加无码退货项”手工录入`);
  };

  const manualTotalFen = useMemo(
    () =>
      manualRows.reduce((sum, r) => {
        try {
          return sum + yuanToFen(r.refundYuanInput);
        } catch {
          return sum;
        }
      }, 0),
    [manualRows],
  );

  const executeManualSubmit = async (grantToken?: string): Promise<void> => {
    if (manualRows.length === 0) {
      message.warning('请先扫码或添加至少一件退货商品');
      return;
    }
    if (!manualReason.trim()) {
      message.warning('无原单退货必须填写明确的退货原因');
      return;
    }

    let formattedItems: Array<{
      skuId: number | null;
      barcode: string;
      productName: string;
      specText: string;
      isWeighted: boolean;
      qtyMilli: number;
      refundAmountFen: number;
    }>;

    try {
      formattedItems = manualRows.map((r) => ({
        skuId: r.skuId,
        barcode: r.barcode,
        productName: r.productName.trim() || '手工退货商品',
        specText: r.specText,
        isWeighted: r.isWeighted,
        qtyMilli: qtyToMilli(r.qtyInput, r.isWeighted),
        refundAmountFen: yuanToFen(r.refundYuanInput),
      }));
    } catch (err) {
      message.error(err instanceof Error ? err.message : '数量或金额格式有误');
      return;
    }

    setSubmitting(true);
    const res = await invokeIpc('refund:submitWithoutOrder', {
      items: formattedItems,
      stockMode: manualStockMode,
      reasonCode: 'without_receipt',
      reason: manualReason.trim(),
      payments: [{ payMethod: manualPayMethod, amountFen: manualTotalFen }],
      isPractice,
      grantToken,
    });
    setSubmitting(false);

    if (res.ok) {
      playBeepSuccess(enableSound);
      message.success(`无原单退货完成！单号 ${res.data.refundNo}`);
      onCompleted(`退货凭证小票 — ${res.data.refundNo}`, res.data.printPreviewText);
      return;
    }

    if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
      playBeepError(enableSound);
      const auth = await requestSupervisorAuth({
        title: '无原单退货店长授权',
        requiredPermission: 'pos.refund_without_order',
        defaultReason: manualReason.trim(),
      });
      if (auth) {
        await executeManualSubmit(auth.grantToken);
      }
      return;
    }
    showAppError(res.error);
  };

  const handleReprintLatestRefund = async (): Promise<void> => {
    const res = await invokeIpc('refund:reprint', {});
    if (!res.ok) return showAppError(res.error);
    onCompleted(`重打退货单 — ${res.data.receipt.refundNo}`, res.data.previewText);
  };

  const methodOptions = payMethods.map((m) => ({ value: m.code, label: m.name }));

  return (
    <Modal
      open
      title={
        <Space>
          <RollbackOutlined style={{ color: '#dc2626' }} />
          <span>销售退货退款管理 (F7)</span>
          {isPractice && <Tag color="warning">练习模式</Tag>}
        </Space>
      }
      onCancel={onClose}
      width={920}
      footer={null}
      maskClosable={false}
    >
      <Tabs
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as 'with_order' | 'without_order')}
        tabBarExtraContent={
          <Button size="small" icon={<PrinterOutlined />} onClick={() => void handleReprintLatestRefund()}>
            重打最近退货单
          </Button>
        }
        items={[
          {
            key: 'with_order',
            label: '按原单退货（自动算价 · 支持部分/多次退）',
            children: (
              <div>
                <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                  <Input
                    ref={orderInputRef}
                    size="large"
                    prefix={<BarcodeOutlined />}
                    value={orderNoInput}
                    onChange={(e) => setOrderNoInput(e.target.value)}
                    onPressEnter={() => void handleLookupOrder()}
                    placeholder="请用扫码枪扫描小票底部条码，或输入 15 位原销售订单号按回车"
                  />
                  <Button
                    type="primary"
                    size="large"
                    icon={<SearchOutlined />}
                    loading={lookupLoading}
                    onClick={() => void handleLookupOrder()}
                  >
                    查询原单
                  </Button>
                  {orderDto && (
                    <Button
                      size="large"
                      onClick={() => {
                        setOrderDto(null);
                        setOrderNoInput('');
                        setSelectedQtyMap({});
                      }}
                    >
                      重选其他单
                    </Button>
                  )}
                </div>

                {!orderDto && recentOrders.length > 0 && (
                  <div style={{ marginBottom: 12 }}>
                    <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 6 }}>
                      本班最近可退销售单（点击直接载入）：
                    </Typography.Text>
                    <Table
                      rowKey="orderId"
                      size="small"
                      pagination={false}
                      scroll={{ y: 240 }}
                      dataSource={recentOrders.slice(0, 10)}
                      columns={[
                        { title: '销售订单号', dataIndex: 'orderNo', width: 175 },
                        {
                          title: '下单时间',
                          dataIndex: 'createdAt',
                          width: 175,
                          render: (v: number) => formatDateTime(v),
                        },
                        { title: '支付方式', dataIndex: 'paySummary', width: 120 },
                        {
                          title: '原实收',
                          dataIndex: 'payableAmountFen',
                          align: 'right',
                          render: (v: number) => <strong>{fenToYuanString(v, true)}</strong>,
                        },
                        {
                          title: '已退金额',
                          dataIndex: 'refundedAmountFen',
                          align: 'right',
                          render: (v: number) =>
                            v > 0 ? <Tag color="volcano">{fenToYuanString(v, true)}</Tag> : '-',
                        },
                        {
                          title: '操作',
                          width: 90,
                          render: (_, r) => (
                            <Button
                              type="link"
                              size="small"
                              onClick={() => void handleLookupOrder(r.orderNo)}
                            >
                              选择退货
                            </Button>
                          ),
                        },
                      ]}
                    />
                  </div>
                )}

                {orderDto && (
                  <>
                    {orderDto.isOverdue && (
                      <Alert
                        type="warning"
                        showIcon
                        style={{ marginBottom: 10 }}
                        message={`超期退货提示：该订单距今已 ${orderDto.daysSinceOrder} 天，超出常规退货期限，提交时需店长或店主授权。`}
                      />
                    )}
                    {orderDto.status === 'refunded' && (
                      <Alert
                        type="error"
                        showIcon
                        style={{ marginBottom: 10 }}
                        message="该订单所有商品已全部退货完毕，不可再次退货。"
                      />
                    )}

                    <Descriptions bordered size="small" column={4} style={{ marginBottom: 10 }}>
                      <Descriptions.Item label="原单号">{orderDto.orderNo}</Descriptions.Item>
                      <Descriptions.Item label="下单时间">
                        {formatDateTime(orderDto.createdAt)}
                      </Descriptions.Item>
                      <Descriptions.Item label="原单实收">
                        <strong>{fenToYuanString(orderDto.payableAmountFen, true)}</strong>
                      </Descriptions.Item>
                      <Descriptions.Item label="剩余可退上限">
                        <strong style={{ color: '#dc2626' }}>
                          {fenToYuanString(orderDto.remainingRefundableAmountFen, true)}
                        </strong>
                      </Descriptions.Item>
                      <Descriptions.Item label="原支付渠道" span={2}>
                        {orderDto.payments
                          .map((p) => `${p.methodName} ${fenToYuanString(p.amountFen, true)}`)
                          .join(' + ')}
                      </Descriptions.Item>
                      <Descriptions.Item label="关联会员" span={2}>
                        {orderDto.memberName
                          ? `${orderDto.memberName} (${orderDto.memberCardNo}) · 原赠 ${orderDto.pointsEarned} 积分`
                          : '散客订单'}
                      </Descriptions.Item>
                    </Descriptions>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        marginBottom: 6,
                      }}
                    >
                      <Typography.Text strong>请勾选本次退回的商品与数量：</Typography.Text>
                      <Space>
                        <Button
                          size="small"
                          onClick={() => {
                            const next: Record<number, number> = {};
                            for (const it of orderDto.items) {
                              if (it.remainingQtyMilli > 0) {
                                next[it.originItemId] = it.remainingQtyMilli;
                              }
                            }
                            setSelectedQtyMap(next);
                          }}
                        >
                          全选剩余可退
                        </Button>
                        <Button size="small" onClick={() => setSelectedQtyMap({})}>
                          清空勾选
                        </Button>
                      </Space>
                    </div>

                    <Table
                      rowKey="originItemId"
                      size="small"
                      pagination={false}
                      scroll={{ y: 220 }}
                      dataSource={orderDto.items}
                      columns={[
                        {
                          title: '勾选',
                          width: 56,
                          align: 'center',
                          render: (_, r) => {
                            const checked = (selectedQtyMap[r.originItemId] ?? 0) > 0;
                            return (
                              <Checkbox
                                disabled={r.remainingQtyMilli <= 0}
                                checked={checked}
                                onChange={(e) => {
                                  setSelectedQtyMap((prev) => {
                                    const next = { ...prev };
                                    if (e.target.checked) {
                                      next[r.originItemId] = r.remainingQtyMilli;
                                    } else {
                                      delete next[r.originItemId];
                                    }
                                    return next;
                                  });
                                }}
                              />
                            );
                          },
                        },
                        {
                          title: '商品名称',
                          render: (_, r) => (
                            <span>
                              {r.isGift && <Tag color="magenta">赠</Tag>}
                              <strong>{r.productName}</strong>
                              {r.specText ? ` (${r.specText})` : ''}
                            </span>
                          ),
                        },
                        {
                          title: '原购 / 已退 / 可退',
                          width: 155,
                          align: 'center',
                          render: (_, r) => (
                            <span>
                              {milliToQtyString(r.originQtyMilli, r.isWeighted)} /{' '}
                              {milliToQtyString(r.refundedQtyMilli, r.isWeighted)} /{' '}
                              <strong style={{ color: '#2563eb' }}>
                                {milliToQtyString(r.remainingQtyMilli, r.isWeighted)}
                              </strong>
                            </span>
                          ),
                        },
                        {
                          title: '本次退货量',
                          width: 135,
                          render: (_, r) => {
                            if (r.remainingQtyMilli <= 0) {
                              return <Tag>已退完</Tag>;
                            }
                            const curMilli = selectedQtyMap[r.originItemId] ?? 0;
                            const maxVal = Number(milliToQtyString(r.remainingQtyMilli, r.isWeighted));
                            return (
                              <InputNumber
                                size="small"
                                min={0}
                                max={maxVal}
                                step={r.isWeighted ? 0.1 : 1}
                                precision={r.isWeighted ? 3 : 0}
                                value={curMilli > 0 ? Number(milliToQtyString(curMilli, r.isWeighted)) : 0}
                                onChange={(v) => {
                                  const val = v ?? 0;
                                  setSelectedQtyMap((prev) => {
                                    const next = { ...prev };
                                    if (val <= 0) {
                                      delete next[r.originItemId];
                                    } else {
                                      const m = Math.min(
                                        r.remainingQtyMilli,
                                        qtyToMilli(val, r.isWeighted),
                                      );
                                      next[r.originItemId] = m;
                                    }
                                    return next;
                                  });
                                }}
                                style={{ width: '100%' }}
                              />
                            );
                          },
                        },
                        {
                          title: '原行净额',
                          width: 95,
                          align: 'right',
                          render: (_, r) => fenToYuanString(r.originAmountFen, true),
                        },
                        {
                          title: '本次应退',
                          width: 105,
                          align: 'right',
                          render: (_, r) => {
                            const amt = refundPlan.lineMap.get(r.originItemId);
                            return amt !== undefined ? (
                              <strong style={{ color: '#dc2626' }}>
                                {fenToYuanString(amt, true)}
                              </strong>
                            ) : (
                              '-'
                            );
                          },
                        },
                      ]}
                    />

                    <div
                      style={{
                        marginTop: 12,
                        padding: 12,
                        background: '#fef2f2',
                        border: '1px solid #fecaca',
                        borderRadius: 8,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 12,
                      }}
                    >
                      <Space direction="vertical" size={8}>
                        <Space wrap>
                          <span>库存处理：</span>
                          <Radio.Group
                            value={stockMode}
                            onChange={(e) => setStockMode(e.target.value as RefundStockMode)}
                            optionType="button"
                            buttonStyle="solid"
                            size="small"
                          >
                            <Radio.Button value="restock">良品回补库存</Radio.Button>
                            <Radio.Button value="damage">残次直接转报损</Radio.Button>
                            <Radio.Button value="no_restock">仅退款不回库</Radio.Button>
                          </Radio.Group>
                        </Space>
                        <Space wrap>
                          <span>退款方式：</span>
                          <Select
                            size="small"
                            style={{ width: 140 }}
                            value={refundPayMethod}
                            onChange={setRefundPayMethod}
                            options={methodOptions}
                          />
                          <span>退货原因：</span>
                          <Select
                            size="small"
                            style={{ width: 220 }}
                            value={reason}
                            onChange={setReason}
                            options={REASON_OPTIONS}
                          />
                        </Space>
                      </Space>

                      <Space size={16} align="center">
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: 12, color: '#7f1d1d' }}>
                            已选 {refundPlan.selectedCount} 项 · 本次应退总额
                          </div>
                          <div style={{ fontSize: 28, fontWeight: 900, color: '#dc2626' }}>
                            {fenToYuanString(refundPlan.finalTotalFen, true)}
                          </div>
                        </div>
                        <Button
                          type="primary"
                          danger
                          size="large"
                          loading={submitting}
                          disabled={
                            orderDto.status === 'refunded' || refundPlan.selectedCount === 0
                          }
                          onClick={() => void executeWithOrderSubmit()}
                        >
                          确认退货并打印
                        </Button>
                      </Space>
                    </div>
                  </>
                )}
              </div>
            ),
          },
          {
            key: 'without_order',
            label: '无原单退货（小票遗失 · 需店长授权）',
            children: (
              <div>
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 10 }}
                  message="顾客遗失小票且无法查到原订单时使用。系统强制校验「无原单退货」权限（收银员操作自动呼叫店长授权）并完整记录审计日志。"
                />

                <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                  <Input
                    size="large"
                    prefix={<BarcodeOutlined />}
                    value={manualScanInput}
                    onChange={(e) => setManualScanInput(e.target.value)}
                    onPressEnter={() => void handleAddManualBarcode()}
                    placeholder="扫描退货商品条码或输入拼音首字母按回车添加"
                  />
                  <Button size="large" onClick={() => void handleAddManualBarcode()}>
                    扫码添加
                  </Button>
                  <Button
                    size="large"
                    icon={<PlusOutlined />}
                    onClick={() =>
                      setManualRows((prev) => [
                        ...prev,
                        {
                          rowKey: `manual-${prev.length + 1}-${Math.random()}`,
                          skuId: null,
                          barcode: '',
                          productName: '无码退货商品',
                          specText: '',
                          isWeighted: false,
                          qtyInput: 1,
                          refundYuanInput: 1,
                        },
                      ])
                    }
                  >
                    添加无码退货项
                  </Button>
                </div>

                <Table
                  rowKey="rowKey"
                  size="small"
                  pagination={false}
                  scroll={{ y: 210 }}
                  dataSource={manualRows}
                  locale={{ emptyText: '请扫码或点击上方按钮添加需要退货的商品' }}
                  columns={[
                    { title: '条码', dataIndex: 'barcode', width: 140, render: (v: string) => v || '-' },
                    {
                      title: '商品名称',
                      render: (_, r, idx) =>
                        r.skuId ? (
                          <strong>{r.productName}</strong>
                        ) : (
                          <Input
                            size="small"
                            value={r.productName}
                            onChange={(e) => {
                              const val = e.target.value;
                              setManualRows((prev) =>
                                prev.map((it, i) => (i === idx ? { ...it, productName: val } : it)),
                              );
                            }}
                          />
                        ),
                    },
                    {
                      title: '退货数量',
                      width: 130,
                      render: (_, r, idx) => (
                        <InputNumber
                          size="small"
                          min={r.isWeighted ? 0.001 : 1}
                          step={r.isWeighted ? 0.1 : 1}
                          precision={r.isWeighted ? 3 : 0}
                          value={r.qtyInput}
                          onChange={(v) => {
                            const nextQty = v ?? 1;
                            setManualRows((prev) =>
                              prev.map((it, i) => (i === idx ? { ...it, qtyInput: nextQty } : it)),
                            );
                          }}
                          style={{ width: '100%' }}
                        />
                      ),
                    },
                    {
                      title: '本行实退金额 (元)',
                      width: 155,
                      render: (_, r, idx) => (
                        <InputNumber
                          size="small"
                          min={0}
                          precision={2}
                          prefix="¥"
                          value={r.refundYuanInput}
                          onChange={(v) => {
                            const nextYuan = v ?? 0;
                            setManualRows((prev) =>
                              prev.map((it, i) =>
                                i === idx ? { ...it, refundYuanInput: nextYuan } : it,
                              ),
                            );
                          }}
                          style={{ width: '100%' }}
                        />
                      ),
                    },
                    {
                      title: '移除',
                      width: 65,
                      align: 'center',
                      render: (_, __, idx) => (
                        <Button
                          size="small"
                          danger
                          type="text"
                          icon={<DeleteOutlined />}
                          onClick={() =>
                            setManualRows((prev) => prev.filter((___, i) => i !== idx))
                          }
                        />
                      ),
                    },
                  ]}
                />

                <div
                  style={{
                    marginTop: 12,
                    padding: 12,
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    borderRadius: 8,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 12,
                  }}
                >
                  <Space direction="vertical" size={8}>
                    <Space wrap>
                      <span>库存处理：</span>
                      <Radio.Group
                        value={manualStockMode}
                        onChange={(e) => setManualStockMode(e.target.value as RefundStockMode)}
                        optionType="button"
                        buttonStyle="solid"
                        size="small"
                      >
                        <Radio.Button value="restock">良品回补库存</Radio.Button>
                        <Radio.Button value="damage">残次直接转报损</Radio.Button>
                        <Radio.Button value="no_restock">仅退款不回库</Radio.Button>
                      </Radio.Group>
                      <span>退款方式：</span>
                      <Select
                        size="small"
                        style={{ width: 130 }}
                        value={manualPayMethod}
                        onChange={setManualPayMethod}
                        options={methodOptions}
                      />
                    </Space>
                    <Space>
                      <span>必填原因：</span>
                      <Input
                        size="small"
                        style={{ width: 380 }}
                        value={manualReason}
                        onChange={(e) => setManualReason(e.target.value)}
                        placeholder="请详细填写无原单退货原因（如：老顾客小票丢失经店长核实退货）"
                      />
                    </Space>
                  </Space>

                  <Space size={16}>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: 12, color: '#92400e' }}>无原单实退合计</div>
                      <div style={{ fontSize: 28, fontWeight: 900, color: '#dc2626' }}>
                        {fenToYuanString(manualTotalFen, true)}
                      </div>
                    </div>
                    <Button
                      type="primary"
                      danger
                      size="large"
                      loading={submitting}
                      disabled={manualRows.length === 0}
                      onClick={() => void executeManualSubmit()}
                    >
                      授权并提交退货
                    </Button>
                  </Space>
                </div>
              </div>
            ),
          },
        ]}
      />
    </Modal>
  );
};

export const RefundModal: React.FC<RefundModalProps> = (props) => {
  if (!props.open) return null;
  return <RefundModalBody {...props} />;
};
