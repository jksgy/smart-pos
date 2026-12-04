/**
 * 后台管理中心：销售订单流水、退货单记录、收银交接班核对与营业日结归档页
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Input,
  Modal,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  message,
} from 'antd';
import {
  CheckCircleOutlined,
  EyeOutlined,
  LockOutlined,
  PrinterOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { fenToYuanString } from '@shared/money';
import type {
  DailySettlementPreviewDTO,
  RefundOrderListItemDTO,
  RefundStockMode,
  SalesOrderListItemDTO,
  ShiftOverviewDTO,
  ShiftRecordListItemDTO,
} from '@shared/types/refund-shift';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';

const STOCK_MODE_TAG: Record<RefundStockMode, { color: string; text: string }> = {
  restock: { color: 'green', text: '良品回补库存' },
  damage: { color: 'volcano', text: '残次转报损' },
  no_restock: { color: 'default', text: '仅退款不回库' },
};

export const OrdersAndShiftsPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'sales' | 'refunds' | 'shifts' | 'settlement'>('sales');
  const [bizDate, setBizDate] = useState('');
  const [keyword, setKeyword] = useState('');
  const [includePractice, setIncludePractice] = useState(true);
  const [page, setPage] = useState(1);
  const [refreshTick, setRefreshTick] = useState(0);

  const [salesData, setSalesData] = useState<{ items: SalesOrderListItemDTO[]; total: number }>({
    items: [],
    total: 0,
  });
  const [refundData, setRefundData] = useState<{ items: RefundOrderListItemDTO[]; total: number }>({
    items: [],
    total: 0,
  });
  const [shiftData, setShiftData] = useState<{ items: ShiftRecordListItemDTO[]; total: number }>({
    items: [],
    total: 0,
  });

  const [settlementDate, setSettlementDate] = useState('');
  const [settlementDto, setSettlementDto] = useState<DailySettlementPreviewDTO | null>(null);

  const [shiftDetail, setShiftDetail] = useState<ShiftOverviewDTO | null>(null);
  const [slipModal, setSlipModal] = useState<{ title: string; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    const queryPayload = {
      page,
      pageSize: 15,
      keyword: keyword.trim(),
      bizDate: bizDate.trim(),
      includePractice,
    };

    if (activeTab === 'sales') {
      invokeIpc('order:querySales', queryPayload).then((res) => {
        if (active && res.ok) {
          setSalesData({ items: res.data.items, total: res.data.total });
        }
      });
    } else if (activeTab === 'refunds') {
      invokeIpc('order:queryRefunds', queryPayload).then((res) => {
        if (active && res.ok) {
          setRefundData({ items: res.data.items, total: res.data.total });
        }
      });
    } else if (activeTab === 'shifts') {
      invokeIpc('shift:queryHistory', queryPayload).then((res) => {
        if (active && res.ok) {
          setShiftData({ items: res.data.items, total: res.data.total });
        }
      });
    } else if (activeTab === 'settlement') {
      invokeIpc('settlement:preview', {
        bizDate: settlementDate.trim() || undefined,
      }).then((res) => {
        if (active && res.ok) {
          setSettlementDto(res.data);
          if (!settlementDate) {
            setSettlementDate(res.data.bizDate);
          }
        }
      });
    }

    return () => {
      active = false;
    };
  }, [activeTab, page, bizDate, keyword, includePractice, settlementDate, refreshTick]);

  const triggerReload = (): void => {
    setRefreshTick((t) => t + 1);
  };

  return (
    <Card
      title="销售订单 / 退货凭证 / 收银交接班与日结核对"
      extra={
        <Button icon={<ReloadOutlined />} onClick={triggerReload}>
          刷新列表
        </Button>
      }
    >
      {activeTab !== 'settlement' && (
        <Space wrap style={{ marginBottom: 14 }}>
          <Input
            allowClear
            style={{ width: 155 }}
            placeholder="营业日 YYYY-MM-DD"
            value={bizDate}
            onChange={(e) => {
              setPage(1);
              setBizDate(e.target.value);
            }}
          />
          <Input
            allowClear
            prefix={<SearchOutlined />}
            style={{ width: 240 }}
            placeholder="搜索单号 / 原单号 / 备注"
            value={keyword}
            onChange={(e) => {
              setPage(1);
              setKeyword(e.target.value);
            }}
          />
          {activeTab !== 'shifts' && (
            <Space size={6}>
              <span>显示练习单：</span>
              <Switch
                checked={includePractice}
                onChange={(v) => {
                  setPage(1);
                  setIncludePractice(v);
                }}
              />
            </Space>
          )}
        </Space>
      )}

      <Tabs
        activeKey={activeTab}
        onChange={(k) => {
          setPage(1);
          setActiveTab(k as typeof activeTab);
        }}
        items={[
          {
            key: 'sales',
            label: `销售订单流水 (${salesData.total})`,
            children: (
              <Table
                rowKey="id"
                size="middle"
                dataSource={salesData.items}
                pagination={{
                  current: page,
                  pageSize: 15,
                  total: salesData.total,
                  onChange: (p) => setPage(p),
                }}
                columns={[
                  {
                    title: '销售单号',
                    dataIndex: 'orderNo',
                    width: 175,
                    render: (v: string, r) => (
                      <span>
                        {r.isPractice && <Tag color="orange">练</Tag>}
                        <strong>{v}</strong>
                      </span>
                    ),
                  },
                  { title: '营业日', dataIndex: 'bizDate', width: 110 },
                  { title: '机号', dataIndex: 'terminalCode', width: 68 },
                  { title: '收银员', dataIndex: 'cashierName', width: 95 },
                  {
                    title: '会员',
                    dataIndex: 'memberName',
                    width: 110,
                    render: (v: string | null) => v || '散客',
                  },
                  {
                    title: '原价合计',
                    dataIndex: 'originalAmountFen',
                    align: 'right',
                    render: (v: number) => fenToYuanString(v, true),
                  },
                  {
                    title: '实收金额',
                    dataIndex: 'payableAmountFen',
                    align: 'right',
                    render: (v: number) => <strong>{fenToYuanString(v, true)}</strong>,
                  },
                  {
                    title: '已退金额',
                    dataIndex: 'refundedAmountFen',
                    align: 'right',
                    render: (v: number) =>
                      v > 0 ? <span style={{ color: '#dc2626' }}>{fenToYuanString(v, true)}</span> : '-',
                  },
                  {
                    title: '状态',
                    dataIndex: 'status',
                    width: 95,
                    render: (s: string) =>
                      s === 'refunded' ? (
                        <Tag color="red">已全退</Tag>
                      ) : s === 'part_refunded' ? (
                        <Tag color="volcano">部分退</Tag>
                      ) : (
                        <Tag color="green">已完成</Tag>
                      ),
                  },
                  {
                    title: '下单时间',
                    dataIndex: 'createdAt',
                    width: 170,
                    render: (v: number) => formatDateTime(v),
                  },
                  {
                    title: '操作',
                    width: 115,
                    render: (_, r) => (
                      <Button
                        size="small"
                        icon={<PrinterOutlined />}
                        onClick={() => {
                          invokeIpc('pos:reprintReceipt', { orderNo: r.orderNo }).then((res) => {
                            if (res.ok) {
                              setSlipModal({
                                title: `销售小票重打预览 — ${r.orderNo}`,
                                text: res.data.previewText,
                              });
                              triggerReload();
                            } else {
                              showAppError(res.error);
                            }
                          });
                        }}
                      >
                        重打小票
                      </Button>
                    ),
                  },
                ]}
              />
            ),
          },
          {
            key: 'refunds',
            label: `退货退款记录 (${refundData.total})`,
            children: (
              <Table
                rowKey="id"
                size="middle"
                dataSource={refundData.items}
                pagination={{
                  current: page,
                  pageSize: 15,
                  total: refundData.total,
                  onChange: (p) => setPage(p),
                }}
                columns={[
                  {
                    title: '退货单号',
                    dataIndex: 'refundNo',
                    width: 150,
                    render: (v: string, r) => (
                      <span>
                        {r.isPractice && <Tag color="orange">练</Tag>}
                        <strong>{v}</strong>
                      </span>
                    ),
                  },
                  {
                    title: '退货类型',
                    dataIndex: 'type',
                    width: 105,
                    render: (t: string) =>
                      t === 'with_order' ? (
                        <Tag color="blue">按原单退</Tag>
                      ) : (
                        <Tag color="purple">无原单退</Tag>
                      ),
                  },
                  {
                    title: '关联原单号',
                    dataIndex: 'originOrderNo',
                    width: 165,
                    render: (v: string | null) => v || '-',
                  },
                  { title: '操作收银员', dataIndex: 'cashierName', width: 100 },
                  {
                    title: '授权主管',
                    dataIndex: 'authorizerName',
                    width: 100,
                    render: (v: string | null) => (v ? <Tag color="gold">{v}</Tag> : '本人权限'),
                  },
                  {
                    title: '实退金额',
                    dataIndex: 'refundAmountFen',
                    align: 'right',
                    render: (v: number) => (
                      <strong style={{ color: '#dc2626' }}>-{fenToYuanString(v, true)}</strong>
                    ),
                  },
                  {
                    title: '库存处理',
                    dataIndex: 'stockMode',
                    width: 120,
                    render: (m: RefundStockMode) => (
                      <Tag color={STOCK_MODE_TAG[m].color}>{STOCK_MODE_TAG[m].text}</Tag>
                    ),
                  },
                  { title: '退货原因', dataIndex: 'reason', ellipsis: true },
                  {
                    title: '时间',
                    dataIndex: 'createdAt',
                    width: 168,
                    render: (v: number) => formatDateTime(v),
                  },
                  {
                    title: '操作',
                    width: 110,
                    render: (_, r) => (
                      <Button
                        size="small"
                        icon={<PrinterOutlined />}
                        onClick={() => {
                          invokeIpc('refund:reprint', { refundNo: r.refundNo }).then((res) => {
                            if (res.ok) {
                              setSlipModal({
                                title: `退货单重打预览 — ${r.refundNo}`,
                                text: res.data.previewText,
                              });
                            } else {
                              showAppError(res.error);
                            }
                          });
                        }}
                      >
                        重打凭证
                      </Button>
                    ),
                  },
                ]}
              />
            ),
          },
          {
            key: 'shifts',
            label: `交接班对账记录 (${shiftData.total})`,
            children: (
              <Table
                rowKey="id"
                size="middle"
                dataSource={shiftData.items}
                pagination={{
                  current: page,
                  pageSize: 15,
                  total: shiftData.total,
                  onChange: (p) => setPage(p),
                }}
                columns={[
                  { title: '班次单号', dataIndex: 'shiftNo', width: 150 },
                  { title: '营业日', dataIndex: 'bizDate', width: 110 },
                  { title: '收银员', dataIndex: 'cashierName', width: 95 },
                  {
                    title: '状态',
                    dataIndex: 'status',
                    width: 115,
                    render: (s: string, r) => (
                      <Space size={4}>
                        <Tag color={s === 'open' ? 'processing' : 'default'}>
                          {s === 'open' ? '进行中' : '已交班'}
                        </Tag>
                        {r.settled && <Tag color="success">已日结</Tag>}
                      </Space>
                    ),
                  },
                  {
                    title: '销售单 / 总额',
                    align: 'right',
                    render: (_, r) =>
                      `${r.orderCount}单 / ${fenToYuanString(r.salesAmountFen, true)}`,
                  },
                  {
                    title: '退货单 / 总额',
                    align: 'right',
                    render: (_, r) =>
                      `${r.refundCount}单 / ${fenToYuanString(r.refundAmountFen, true)}`,
                  },
                  {
                    title: '应有现金',
                    dataIndex: 'expectedCashFen',
                    align: 'right',
                    render: (v: number | null) => (v !== null ? fenToYuanString(v, true) : '-'),
                  },
                  {
                    title: '实点现金',
                    dataIndex: 'countedCashFen',
                    align: 'right',
                    render: (v: number | null) => (v !== null ? fenToYuanString(v, true) : '-'),
                  },
                  {
                    title: '长短款',
                    dataIndex: 'cashDiffFen',
                    align: 'right',
                    render: (v: number | null) => {
                      if (v === null) return '-';
                      if (v === 0) return <Tag color="green">平账</Tag>;
                      return v > 0 ? (
                        <Tag color="blue">长款 +{fenToYuanString(v, true)}</Tag>
                      ) : (
                        <Tag color="red">短款 {fenToYuanString(v, true)}</Tag>
                      );
                    },
                  },
                  {
                    title: '操作',
                    width: 165,
                    render: (_, r) => (
                      <Space size={6}>
                        <Button
                          size="small"
                          icon={<EyeOutlined />}
                          onClick={() => {
                            invokeIpc('shift:detailOverview', { shiftId: r.id }).then((res) => {
                              if (res.ok) setShiftDetail(res.data);
                              else showAppError(res.error);
                            });
                          }}
                        >
                          明细
                        </Button>
                        <Button
                          size="small"
                          icon={<PrinterOutlined />}
                          onClick={() => {
                            invokeIpc('shift:reprint', { shiftId: r.id }).then((res) => {
                              if (res.ok) {
                                setSlipModal({
                                  title: `交接班单预览 — ${r.shiftNo}`,
                                  text: res.data.previewText,
                                });
                              } else {
                                showAppError(res.error);
                              }
                            });
                          }}
                        >
                          重打
                        </Button>
                      </Space>
                    ),
                  },
                ]}
              />
            ),
          },
          {
            key: 'settlement',
            label: '营业日结与锁单核查',
            children: (
              <div>
                <Space style={{ marginBottom: 14 }}>
                  <span>营业日期 (YYYY-MM-DD)：</span>
                  <Input
                    style={{ width: 155 }}
                    value={settlementDate}
                    onChange={(e) => setSettlementDate(e.target.value)}
                  />
                  <Button type="primary" onClick={triggerReload}>
                    查询日结汇总
                  </Button>
                  {settlementDto?.alreadySettled && (
                    <Tag icon={<CheckCircleOutlined />} color="success">
                      已锁定归档
                    </Tag>
                  )}
                </Space>

                {settlementDto && (
                  <>
                    {settlementDto.openShiftCount > 0 && !settlementDto.alreadySettled && (
                      <Alert
                        type="warning"
                        showIcon
                        style={{ marginBottom: 12 }}
                        message={`该营业日尚有 ${settlementDto.openShiftCount} 个未交班的收银班次，需全部交班后才可执行日结锁单。`}
                      />
                    )}
                    <Descriptions bordered size="small" column={4} style={{ marginBottom: 14 }}>
                      <Descriptions.Item label="营业日期">{settlementDto.bizDate}</Descriptions.Item>
                      <Descriptions.Item label="已交班数">
                        {settlementDto.closedShiftCount} 班
                      </Descriptions.Item>
                      <Descriptions.Item label="成交单数">
                        {settlementDto.orderCount} 单
                      </Descriptions.Item>
                      <Descriptions.Item label="现金长短款">
                        {fenToYuanString(settlementDto.cashDiffFen, true)}
                      </Descriptions.Item>
                      <Descriptions.Item label="销售收款">
                        {fenToYuanString(settlementDto.salesAmountFen, true)}
                      </Descriptions.Item>
                      <Descriptions.Item label="退货退款">
                        -{fenToYuanString(settlementDto.refundAmountFen, true)}
                      </Descriptions.Item>
                      <Descriptions.Item label="全天营业净额">
                        <strong style={{ color: '#16a34a' }}>
                          {fenToYuanString(settlementDto.netAmountFen, true)}
                        </strong>
                      </Descriptions.Item>
                      <Descriptions.Item label="全天优惠减免">
                        {fenToYuanString(settlementDto.discountAmountFen, true)}
                      </Descriptions.Item>
                    </Descriptions>

                    <Button
                      type="primary"
                      icon={<LockOutlined />}
                      disabled={settlementDto.alreadySettled || settlementDto.openShiftCount > 0}
                      onClick={() => {
                        invokeIpc('settlement:execute', { bizDate: settlementDto.bizDate }).then(
                          (res) => {
                            if (res.ok) {
                              message.success(`${res.data.bizDate} 营业日结已完成！`);
                              triggerReload();
                              setSlipModal({
                                title: `营业日结汇总单 — ${res.data.bizDate}`,
                                text: res.data.printPreviewText,
                              });
                            } else {
                              showAppError(res.error);
                            }
                          },
                        );
                      }}
                    >
                      {settlementDto.alreadySettled ? '已完成日结锁定' : '执行营业日结并锁单'}
                    </Button>
                  </>
                )}
              </div>
            ),
          },
        ]}
      />

      {/* 班次对账详情弹窗 */}
      <Modal
        open={Boolean(shiftDetail)}
        title={`交接班对账详情 — ${shiftDetail?.shiftNo ?? ''}`}
        onCancel={() => setShiftDetail(null)}
        footer={<Button onClick={() => setShiftDetail(null)}>关闭</Button>}
        width={720}
      >
        {shiftDetail && (
          <>
            <Descriptions bordered size="small" column={3} style={{ marginBottom: 12 }}>
              <Descriptions.Item label="收银员">
                {shiftDetail.cashierName} ({shiftDetail.cashierCode})
              </Descriptions.Item>
              <Descriptions.Item label="开班时间">
                {formatDateTime(shiftDetail.startAt)}
              </Descriptions.Item>
              <Descriptions.Item label="交班时间">
                {shiftDetail.endAt ? formatDateTime(shiftDetail.endAt) : '进行中'}
              </Descriptions.Item>
              <Descriptions.Item label="开班备用金">
                {fenToYuanString(shiftDetail.openingCashFen, true)}
              </Descriptions.Item>
              <Descriptions.Item label="应有现金">
                <strong>{fenToYuanString(shiftDetail.expectedCashFen, true)}</strong>
              </Descriptions.Item>
              <Descriptions.Item label="实点现金">
                {shiftDetail.countedCashFen !== null
                  ? fenToYuanString(shiftDetail.countedCashFen, true)
                  : '-'}
              </Descriptions.Item>
            </Descriptions>

            <Table
              rowKey="payMethod"
              size="small"
              pagination={false}
              dataSource={shiftDetail.paymentSummaries}
              columns={[
                { title: '支付渠道', dataIndex: 'methodName' },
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
                  render: (v: number) => fenToYuanString(v, true),
                },
                {
                  title: '净入账',
                  dataIndex: 'netAmountFen',
                  align: 'right',
                  render: (v: number) => <strong>{fenToYuanString(v, true)}</strong>,
                },
              ]}
            />
          </>
        )}
      </Modal>

      <Modal
        open={Boolean(slipModal)}
        title={slipModal?.title ?? '单据小票预览'}
        onCancel={() => setSlipModal(null)}
        footer={
          <Button type="primary" onClick={() => setSlipModal(null)}>
            关闭
          </Button>
        }
        width={520}
      >
        {slipModal && <pre className="receipt-preview-box">{slipModal.text}</pre>}
      </Modal>
    </Card>
  );
};
