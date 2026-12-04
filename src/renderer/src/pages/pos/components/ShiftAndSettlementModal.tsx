/**
 * 收银前台当班销售查询、人民币面额点钞交接班与营业日结弹窗 (F10)
 *
 * 包含两大核心模块：
 * 1. 当班对账与交接班：实时展示本班销售/退货/各支付渠道净额、应有现金、人民币各面额清点器、长短款自动核算、一键打印交班单并交班退出；
 * 2. 营业日结：按营业日汇总全部班次与收支明细，检查是否存在未交班次，执行日结后打印日结汇总单并锁定当日单据。
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Input,
  InputNumber,
  Modal,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  AccountBookOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  LockOutlined,
  PrinterOutlined,
  ReloadOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { fenToYuanString, yuanToFen } from '@shared/money';
import {
  calcDenominationTotalFen,
  calcShiftCashReconciliation,
} from '@shared/pricing/refund-shift-calc';
import {
  DailySettlementPreviewDTO,
  DenominationCountMap,
  RMB_DENOMINATIONS,
  ShiftOverviewDTO,
} from '@shared/types/refund-shift';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useAppStore } from '../../../stores/app-store';
import { playBeepError, playBeepSuccess } from '../../../utils/sound';

export interface ShiftAndSettlementModalProps {
  open: boolean;
  initialTab?: 'shift' | 'settlement';
  onClose: () => void;
  onOpenRefundForOrder: (orderNo: string) => void;
  onShowPreview: (title: string, text: string) => void;
  onHandoverCompleted: (shiftNo: string, previewText: string) => void;
}

const ShiftAndSettlementBody: React.FC<Omit<ShiftAndSettlementModalProps, 'open'>> = ({
  initialTab = 'shift',
  onClose,
  onOpenRefundForOrder,
  onShowPreview,
  onHandoverCompleted,
}) => {
  const enableSound = useAppStore((s) => s.businessSettings.enableSound);
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);

  const [activeTab, setActiveTab] = useState<'shift' | 'settlement'>(initialTab);
  const [overview, setOverview] = useState<ShiftOverviewDTO | null>(null);
  const [shiftError, setShiftError] = useState<string | null>(null);

  // 点钞面额张数 & 实点总额（支持面额自动累加或直接手工输入覆盖）
  const [denomCounts, setDenomCounts] = useState<DenominationCountMap>({});
  const [manualCountedYuan, setManualCountedYuan] = useState<number | null>(null);
  const [handoverRemark, setHandoverRemark] = useState('');
  const [submittingShift, setSubmittingShift] = useState(false);

  // 营业日结状态
  const [settlementDate, setSettlementDate] = useState<string>('');
  const [settlementPreview, setSettlementPreview] = useState<DailySettlementPreviewDTO | null>(null);
  const [submittingSettlement, setSubmittingSettlement] = useState(false);

  const loadShiftAndSettlement = (
    targetBizDate?: string,
    mode: 'both' | 'settlementOnly' = 'both',
  ): void => {
    if (mode === 'both') {
      invokeIpc('shift:currentOverview').then((res) => {
        if (res.ok) {
          setOverview(res.data);
          setShiftError(null);
          if (!targetBizDate && !settlementDate) {
            setSettlementDate(res.data.bizDate);
          }
        } else {
          setOverview(null);
          setShiftError(res.error.message);
        }
      });
    }

    invokeIpc('settlement:preview', {
      bizDate: targetBizDate || settlementDate || undefined,
    }).then((res) => {
      if (res.ok) {
        setSettlementPreview(res.data);
        if (!targetBizDate && !settlementDate) {
          setSettlementDate(res.data.bizDate);
        }
      }
    });
  };

  useEffect(() => {
    let active = true;
    if (initialTab === 'settlement') {
      invokeIpc('settlement:preview', {}).then((settleRes) => {
        if (!active) return;
        if (settleRes.ok) {
          setSettlementPreview(settleRes.data);
          setSettlementDate(settleRes.data.bizDate);
        }
      });
    } else {
      Promise.all([
        invokeIpc('shift:currentOverview'),
        invokeIpc('settlement:preview', {}),
      ]).then(([shiftRes, settleRes]) => {
        if (!active) return;
        if (shiftRes.ok) {
          setOverview(shiftRes.data);
          setShiftError(null);
        } else {
          setOverview(null);
          setShiftError(shiftRes.error.message);
        }
        if (settleRes.ok) {
          setSettlementPreview(settleRes.data);
          setSettlementDate(settleRes.data.bizDate);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [initialTab]);

  const denomSumFen = useMemo(() => {
    try {
      return calcDenominationTotalFen(denomCounts);
    } catch {
      return 0;
    }
  }, [denomCounts]);

  const hasAnyDenomInput = useMemo(
    () => Object.values(denomCounts).some((c) => (c ?? 0) > 0),
    [denomCounts],
  );

  const effectiveCountedFen = useMemo(() => {
    if (manualCountedYuan !== null) {
      try {
        return yuanToFen(manualCountedYuan);
      } catch {
        return 0;
      }
    }
    if (hasAnyDenomInput) {
      return denomSumFen;
    }
    return overview?.expectedCashFen ?? 0;
  }, [manualCountedYuan, hasAnyDenomInput, denomSumFen, overview?.expectedCashFen]);

  const cashRecon = useMemo(() => {
    if (!overview) {
      return { expectedCashFen: 0, countedCashFen: 0, cashDiffFen: 0 };
    }
    const cashRechargeFen =
      overview.paymentSummaries.find((p) => p.payMethod === 'cash')?.rechargeAmountFen ?? 0;
    return calcShiftCashReconciliation({
      openingCashFen: overview.openingCashFen,
      cashSalesFen: overview.cashSalesFen,
      cashRechargeFen,
      cashRefundFen: overview.cashRefundFen,
      countedCashFen: effectiveCountedFen,
    });
  }, [overview, effectiveCountedFen]);

  const handleConfirmHandover = (): void => {
    if (!overview) return;
    const diffDesc =
      cashRecon.cashDiffFen === 0
        ? '账实完全相符（平账）'
        : cashRecon.cashDiffFen > 0
          ? `长款 +${fenToYuanString(cashRecon.cashDiffFen, true)}`
          : `短款 ${fenToYuanString(cashRecon.cashDiffFen, true)}`;

    Modal.confirm({
      title: '确认提交交接班并打印交班单？',
      icon: <ExclamationCircleOutlined />,
      content: (
        <div>
          <p>
            应有钱箱现金：<strong>{fenToYuanString(cashRecon.expectedCashFen, true)}</strong>
          </p>
          <p>
            实点清点现金：<strong>{fenToYuanString(cashRecon.countedCashFen, true)}</strong>（{diffDesc}）
          </p>
          <p style={{ color: '#64748b', fontSize: 12 }}>
            交接班完成后系统将自动打印交班小票并退出当前收银员账号，以便下一班收银员登录开班。
          </p>
        </div>
      ),
      okText: '确认交班并打印',
      cancelText: '返回核对',
      onOk: async () => {
        setSubmittingShift(true);
        const denomPayload: Record<string, number> = {};
        for (const [k, v] of Object.entries(denomCounts)) {
          if (typeof v === 'number' && v > 0) denomPayload[k] = v;
        }
        const res = await invokeIpc('shift:handover', {
          countedCashFen: cashRecon.countedCashFen,
          denominations: denomPayload,
          remark: handoverRemark.trim(),
        });
        setSubmittingShift(false);

        if (!res.ok) {
          playBeepError(enableSound);
          showAppError(res.error);
          return;
        }
        playBeepSuccess(enableSound);
        onHandoverCompleted(res.data.shiftNo, res.data.printPreviewText);
      },
    });
  };

  const executeSettlement = async (grantToken?: string): Promise<void> => {
    if (!settlementPreview) return;
    setSubmittingSettlement(true);
    const res = await invokeIpc('settlement:execute', {
      bizDate: settlementPreview.bizDate,
      grantToken,
    });
    setSubmittingSettlement(false);

    if (res.ok) {
      playBeepSuccess(enableSound);
      message.success(`营业日 ${res.data.bizDate} 日结完成，单据已锁定！`);
      loadShiftAndSettlement(res.data.bizDate, 'settlementOnly');
      onShowPreview(`营业日结汇总单 — ${res.data.bizDate}`, res.data.printPreviewText);
      return;
    }

    if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
      playBeepError(enableSound);
      const auth = await requestSupervisorAuth({
        title: `执行营业日结 (${settlementPreview.bizDate})`,
        requiredPermission: 'pos.daily_settlement',
        defaultReason: `${settlementPreview.bizDate} 闭店日结`,
      });
      if (auth) {
        await executeSettlement(auth.grantToken);
      }
      return;
    }
    showAppError(res.error);
  };

  return (
    <Modal
      open
      title={
        <Space>
          <SwapOutlined style={{ color: '#2563eb' }} />
          <span>当班销售对账、点钞交接班与营业日结 (F10)</span>
        </Space>
      }
      onCancel={onClose}
      width={1020}
      footer={null}
      maskClosable={false}
    >
      <Tabs
        activeKey={activeTab}
        onChange={(k) => {
          const next = k as 'shift' | 'settlement';
          setActiveTab(next);
          loadShiftAndSettlement(
            settlementDate || undefined,
            next === 'settlement' ? 'settlementOnly' : 'both',
          );
        }}
        tabBarExtraContent={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() =>
              loadShiftAndSettlement(
                settlementDate || undefined,
                activeTab === 'settlement' ? 'settlementOnly' : 'both',
              )
            }
          >
            刷新实时数据
          </Button>
        }
        items={[
          {
            key: 'shift',
            label: (
              <span>
                <SwapOutlined /> 当班实时查询与点钞交接班
              </span>
            ),
            children: shiftError ? (
              <Alert
                type="warning"
                showIcon
                message="当前无进行中的班次"
                description={shiftError}
                action={
                  <Button type="primary" size="small" onClick={() => setActiveTab('settlement')}>
                    查看营业日结
                  </Button>
                }
              />
            ) : overview ? (
              <div>
                {/* 顶部 4 卡片核心指标 */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr)',
                    gap: 10,
                    marginBottom: 12,
                  }}
                >
                  <Card size="small">
                    <Statistic
                      title={`本班销售 (${overview.orderCount} 笔)`}
                      value={fenToYuanString(overview.salesAmountFen, true)}
                      valueStyle={{ fontWeight: 800, color: '#0f172a' }}
                    />
                  </Card>
                  <Card size="small">
                    <Statistic
                      title={`本班退货 (${overview.refundCount} 笔)`}
                      value={fenToYuanString(overview.refundAmountFen, true)}
                      valueStyle={{ fontWeight: 800, color: '#dc2626' }}
                    />
                  </Card>
                  <Card size="small">
                    <Statistic
                      title="本班营业实收净额"
                      value={fenToYuanString(overview.netSalesAmountFen, true)}
                      valueStyle={{ fontWeight: 800, color: '#16a34a' }}
                    />
                  </Card>
                  <Card size="small" style={{ background: '#eff6ff', borderColor: '#93c5fd' }}>
                    <Statistic
                      title="钱箱应有现金（含备用金）"
                      value={fenToYuanString(overview.expectedCashFen, true)}
                      valueStyle={{ fontWeight: 900, color: '#1d4ed8' }}
                    />
                  </Card>
                </div>

                {/* 左右双栏：左对账明细 + 右面额点钞清点 */}
                <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 0.85fr', gap: 14 }}>
                  <div>
                    <Descriptions bordered size="small" column={2} style={{ marginBottom: 10 }}>
                      <Descriptions.Item label="班次单号">{overview.shiftNo}</Descriptions.Item>
                      <Descriptions.Item label="当班收银员">
                        {overview.cashierName} ({overview.cashierCode})
                      </Descriptions.Item>
                      <Descriptions.Item label="开班时间">
                        {formatDateTime(overview.startAt)}
                      </Descriptions.Item>
                      <Descriptions.Item label="开班备用金">
                        {fenToYuanString(overview.openingCashFen, true)}
                      </Descriptions.Item>
                    </Descriptions>

                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      各支付渠道收支对账表：
                    </Typography.Text>
                    <Table
                      rowKey="payMethod"
                      size="small"
                      pagination={false}
                      dataSource={overview.paymentSummaries}
                      style={{ marginBottom: 10 }}
                      columns={[
                        { title: '支付方式', dataIndex: 'methodName' },
                        {
                          title: '销售收款',
                          dataIndex: 'salesAmountFen',
                          align: 'right',
                          render: (v: number) => fenToYuanString(v, true),
                        },
                        {
                          title: '退货支出',
                          dataIndex: 'refundAmountFen',
                          align: 'right',
                          render: (v: number) =>
                            v > 0 ? (
                              <span style={{ color: '#dc2626' }}>-{fenToYuanString(v, true)}</span>
                            ) : (
                              '¥0.00'
                            ),
                        },
                        {
                          title: '本班净额',
                          dataIndex: 'netAmountFen',
                          align: 'right',
                          render: (v: number) => <strong>{fenToYuanString(v, true)}</strong>,
                        },
                      ]}
                    />

                    <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                      本班最近成交订单（可快捷重打或发起退货）：
                    </Typography.Text>
                    <Table
                      rowKey="orderId"
                      size="small"
                      pagination={false}
                      scroll={{ y: 150 }}
                      dataSource={overview.recentOrders}
                      locale={{ emptyText: '本班暂无成交订单' }}
                      columns={[
                        {
                          title: '单号',
                          dataIndex: 'orderNo',
                          width: 155,
                          render: (v: string, r) => (
                            <span>
                              {r.isPractice && <Tag color="orange">练</Tag>}
                              {v}
                            </span>
                          ),
                        },
                        {
                          title: '实收',
                          dataIndex: 'payableAmountFen',
                          width: 90,
                          align: 'right',
                          render: (v: number) => fenToYuanString(v, true),
                        },
                        {
                          title: '状态',
                          dataIndex: 'status',
                          width: 85,
                          render: (s: string) =>
                            s === 'refunded' ? (
                              <Tag color="red">全退</Tag>
                            ) : s === 'part_refunded' ? (
                              <Tag color="volcano">部分退</Tag>
                            ) : (
                              <Tag color="green">正常</Tag>
                            ),
                        },
                        {
                          title: '操作',
                          width: 125,
                          render: (_, r) => (
                            <Space size={4}>
                              <Button
                                type="link"
                                size="small"
                                onClick={() => {
                                  invokeIpc('pos:reprintReceipt', { orderNo: r.orderNo }).then(
                                    (rep) => {
                                      if (rep.ok) {
                                        onShowPreview(
                                          `重打小票 — ${r.orderNo}`,
                                          rep.data.previewText,
                                        );
                                      } else {
                                        showAppError(rep.error);
                                      }
                                    },
                                  );
                                }}
                              >
                                重打
                              </Button>
                              {r.status !== 'refunded' && (
                                <Button
                                  type="link"
                                  danger
                                  size="small"
                                  onClick={() => onOpenRefundForOrder(r.orderNo)}
                                >
                                  退货
                                </Button>
                              )}
                            </Space>
                          ),
                        },
                      ]}
                    />
                  </div>

                  {/* 右栏：人民币面额点钞清点与长短款核算 */}
                  <div
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: 8,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                    }}
                  >
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 8,
                        }}
                      >
                        <Typography.Text strong>人民币面额清点计算器：</Typography.Text>
                        <Button
                          size="small"
                          type="link"
                          onClick={() => {
                            setDenomCounts({});
                            setManualCountedYuan(null);
                          }}
                        >
                          重置清零
                        </Button>
                      </div>

                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(2, 1fr)',
                          gap: 8,
                          marginBottom: 12,
                        }}
                      >
                        {RMB_DENOMINATIONS.map((d) => (
                          <div
                            key={d.key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              background: '#ffffff',
                              padding: '4px 8px',
                              borderRadius: 6,
                              border: '1px solid #cbd5e1',
                            }}
                          >
                            <span style={{ fontSize: 12, fontWeight: 600 }}>{d.label}</span>
                            <InputNumber
                              size="small"
                              min={0}
                              precision={0}
                              placeholder="0张"
                              value={denomCounts[d.key] ?? null}
                              onChange={(v) => {
                                setManualCountedYuan(null);
                                setDenomCounts((prev) => ({
                                  ...prev,
                                  [d.key]: v ?? 0,
                                }));
                              }}
                              style={{ width: 74 }}
                            />
                          </div>
                        ))}
                      </div>

                      <div style={{ marginBottom: 10 }}>
                        <div style={{ fontSize: 12, color: '#475569', marginBottom: 4 }}>
                          实点钱箱现金总额（可由上方张数自动合计，或直接手工输入）：
                        </div>
                        <InputNumber
                          size="large"
                          min={0}
                          precision={2}
                          prefix="¥"
                          value={Number(fenToYuanString(effectiveCountedFen))}
                          onChange={(v) => setManualCountedYuan(v ?? 0)}
                          style={{ width: '100%', fontWeight: 800 }}
                        />
                      </div>

                      <div
                        style={{
                          padding: '10px 12px',
                          borderRadius: 6,
                          marginBottom: 10,
                          background:
                            cashRecon.cashDiffFen === 0
                              ? '#dcfce7'
                              : cashRecon.cashDiffFen > 0
                                ? '#dbeafe'
                                : '#fee2e2',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                        }}
                      >
                        <span style={{ fontWeight: 700 }}>长短款核对结果：</span>
                        <span
                          style={{
                            fontSize: 18,
                            fontWeight: 900,
                            color:
                              cashRecon.cashDiffFen === 0
                                ? '#15803d'
                                : cashRecon.cashDiffFen > 0
                                  ? '#1d4ed8'
                                  : '#dc2626',
                          }}
                        >
                          {cashRecon.cashDiffFen === 0
                            ? '平账 (¥0.00)'
                            : cashRecon.cashDiffFen > 0
                              ? `长款 +${fenToYuanString(cashRecon.cashDiffFen, true)}`
                              : `短款 ${fenToYuanString(cashRecon.cashDiffFen, true)}`}
                        </span>
                      </div>

                      <Input
                        placeholder="交接班备注说明（如：存在长短款原因、留给接班同事的事项）"
                        value={handoverRemark}
                        onChange={(e) => setHandoverRemark(e.target.value)}
                        style={{ marginBottom: 12 }}
                      />
                    </div>

                    <Button
                      type="primary"
                      size="large"
                      block
                      icon={<PrinterOutlined />}
                      loading={submittingShift}
                      onClick={handleConfirmHandover}
                    >
                      确认完成交接班并打印交班单
                    </Button>
                  </div>
                </div>
              </div>
            ) : null,
          },
          {
            key: 'settlement',
            label: (
              <span>
                <AccountBookOutlined /> 营业日结（全天汇总锁单）
              </span>
            ),
            children: (
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 12,
                  }}
                >
                  <Space>
                    <span>选择营业日期 (YYYY-MM-DD)：</span>
                    <Input
                      style={{ width: 150 }}
                      value={settlementDate}
                      onChange={(e) => setSettlementDate(e.target.value)}
                      placeholder="2026-12-04"
                    />
                      <Button
                        onClick={() => {
                          if (!/^\d{4}-\d{2}-\d{2}$/.test(settlementDate.trim())) {
                            message.warning('请输入合法的日期格式 YYYY-MM-DD');
                            return;
                          }
                          loadShiftAndSettlement(settlementDate.trim(), 'settlementOnly');
                        }}
                      >
                        查询该营业日
                      </Button>
                  </Space>

                  {settlementPreview &&
                    (settlementPreview.alreadySettled ? (
                      <Tag icon={<CheckCircleOutlined />} color="success" style={{ fontSize: 14, padding: '4px 10px' }}>
                        已完成日结并锁定单据
                      </Tag>
                    ) : (
                      <Tag color="processing" style={{ fontSize: 14, padding: '4px 10px' }}>
                        待执行营业日结
                      </Tag>
                    ))}
                </div>

                {settlementPreview && (
                  <>
                    {settlementPreview.openShiftCount > 0 && !settlementPreview.alreadySettled && (
                      <Alert
                        type="warning"
                        showIcon
                        style={{ marginBottom: 12 }}
                        message={`该营业日尚有 ${settlementPreview.openShiftCount} 个开启中的收银班次未完成交接班！`}
                        description="根据财务内控要求，请先在「当班实时查询与点钞交接班」页签完成所有收银机的交接班点钞，再执行全天营业日结。"
                        action={
                          <Button size="small" type="primary" onClick={() => setActiveTab('shift')}>
                            去完成当班交班
                          </Button>
                        }
                      />
                    )}

                    <Descriptions bordered size="small" column={4} style={{ marginBottom: 12 }}>
                      <Descriptions.Item label="营业日期">{settlementPreview.bizDate}</Descriptions.Item>
                      <Descriptions.Item label="已交班次数">
                        {settlementPreview.closedShiftCount} 班
                      </Descriptions.Item>
                      <Descriptions.Item label="全天成交单数">
                        <strong>{settlementPreview.orderCount} 单</strong>
                      </Descriptions.Item>
                      <Descriptions.Item label="全天长短款合计">
                        <strong>{fenToYuanString(settlementPreview.cashDiffFen, true)}</strong>
                      </Descriptions.Item>
                      <Descriptions.Item label="销售收款总额">
                        {fenToYuanString(settlementPreview.salesAmountFen, true)}
                      </Descriptions.Item>
                      <Descriptions.Item label="退货退款总额">
                        <span style={{ color: '#dc2626' }}>
                          -{fenToYuanString(settlementPreview.refundAmountFen, true)}
                        </span>
                      </Descriptions.Item>
                      <Descriptions.Item label="全天营业净额">
                        <strong style={{ fontSize: 16, color: '#16a34a' }}>
                          {fenToYuanString(settlementPreview.netAmountFen, true)}
                        </strong>
                      </Descriptions.Item>
                      <Descriptions.Item label="全天优惠减免">
                        {fenToYuanString(settlementPreview.discountAmountFen, true)}
                      </Descriptions.Item>
                      {settlementPreview.grossProfitFen !== null && (
                        <>
                          <Descriptions.Item label="全天销售净成本" span={2}>
                            {fenToYuanString(settlementPreview.costAmountFen ?? 0, true)}
                          </Descriptions.Item>
                          <Descriptions.Item label="全天预计毛利" span={2}>
                            <strong style={{ color: '#2563eb' }}>
                              {fenToYuanString(settlementPreview.grossProfitFen, true)}
                            </strong>
                          </Descriptions.Item>
                        </>
                      )}
                    </Descriptions>

                    <Table
                      rowKey="payMethod"
                      size="small"
                      pagination={false}
                      dataSource={settlementPreview.paymentSummaries}
                      style={{ marginBottom: 14 }}
                      columns={[
                        { title: '支付渠道', dataIndex: 'methodName' },
                        {
                          title: '全天销售收款',
                          dataIndex: 'salesAmountFen',
                          align: 'right',
                          render: (v: number) => fenToYuanString(v, true),
                        },
                        {
                          title: '全天退货支出',
                          dataIndex: 'refundAmountFen',
                          align: 'right',
                          render: (v: number) => fenToYuanString(v, true),
                        },
                        {
                          title: '全天实收净额',
                          dataIndex: 'netAmountFen',
                          align: 'right',
                          render: (v: number) => <strong>{fenToYuanString(v, true)}</strong>,
                        },
                      ]}
                    />

                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <Button
                        type="primary"
                        size="large"
                        icon={<LockOutlined />}
                        loading={submittingSettlement}
                        disabled={
                          settlementPreview.alreadySettled || settlementPreview.openShiftCount > 0
                        }
                        onClick={() => {
                          Modal.confirm({
                            title: `确认执行 ${settlementPreview.bizDate} 营业日结吗？`,
                            content:
                              '执行营业日结后，系统将生成全天日结汇总单并锁定该营业日，锁定后禁止再向该营业日新增销售单或退货单。',
                            okText: '确认日结锁单',
                            cancelText: '取消',
                            onOk: () => executeSettlement(),
                          });
                        }}
                      >
                        {settlementPreview.alreadySettled
                          ? '该营业日已日结锁定'
                          : '执行营业日结并锁定今日单据'}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            ),
          },
        ]}
      />
    </Modal>
  );
};

export const ShiftAndSettlementModal: React.FC<ShiftAndSettlementModalProps> = (props) => {
  if (!props.open) return null;
  return <ShiftAndSettlementBody {...props} />;
};
