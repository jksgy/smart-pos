/**
 * 第 8 阶段：后台管理首页 — 1. 营业概况仪表盘（KPI 卡片 + 同比/环比 + 近7/30天趋势图 + 支付占比饼图 + 24h时段柱状图 + 5重交叉对账绿标）
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Col,
  Modal,
  Radio,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckCircleFilled,
  EyeInvisibleOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { fenToYuanString } from '@shared/money';
import { bpToPercentString } from '@shared/pricing/report-calc';
import type { DashboardReportDTO, ReportFilterOptionsDTO } from '@shared/types/report';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import {
  DonutShareChart,
  flattenCategoryOptions,
  HourlyBarChart,
  ReportFilterState,
  ReportFilterToolbar,
  resolvePresetDates,
  SalesAreaTrendChart,
} from '../../components/ReportCharts';

export const DashboardPage: React.FC = () => {
  const [filter, setFilter] = useState<ReportFilterState>(() => {
    const [s, e] = resolvePresetDates('today');
    return {
      preset: 'today',
      startDate: s,
      endDate: e,
      cashierId: null,
      terminalId: null,
      categoryId: null,
    };
  });
  const [trendDays, setTrendDays] = useState<'7' | '30' | 'custom'>('7');
  const [options, setOptions] = useState<ReportFilterOptionsDTO>({ cashiers: [], terminals: [] });
  const [catOptions, setCatOptions] = useState<Array<{ value: number; label: string }>>([]);
  const [data, setData] = useState<DashboardReportDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [crossModalOpen, setCrossModalOpen] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    const res = await invokeIpc('report:dashboard', {
      startDate: filter.startDate,
      endDate: filter.endDate,
      cashierId: filter.cashierId,
      terminalId: filter.terminalId,
      categoryId: filter.categoryId,
      trendDays,
    });
    setLoading(false);
    if (res.ok) {
      setData(res.data);
    } else {
      showAppError(res.error);
    }
  }, [filter, trendDays]);

  useEffect(() => {
    let active = true;
    void invokeIpc('report:filterOptions').then((r) => {
      if (active && r.ok) setOptions(r.data);
    });
    void invokeIpc('category:tree').then((r) => {
      if (active && r.ok) setCatOptions(flattenCategoryOptions(r.data));
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void invokeIpc('report:dashboard', {
      startDate: filter.startDate,
      endDate: filter.endDate,
      cashierId: filter.cashierId,
      terminalId: filter.terminalId,
      categoryId: filter.categoryId,
      trendDays,
    }).then((res) => {
      if (active && res.ok) setData(res.data);
    });
    return () => {
      active = false;
    };
  }, [filter, trendDays]);

  const kpi = data?.kpi;
  const canViewProfit = data?.meta.canViewProfit ?? false;

  const renderGrowthTag = (bp: number | null, label: string): React.ReactNode => {
    if (bp === null) {
      return <Tag style={{ margin: 0 }}>{label}: 基期为0</Tag>;
    }
    const isUp = bp >= 0;
    return (
      <Tag color={isUp ? 'red' : 'green'} style={{ margin: 0 }}>
        {label} {isUp ? <ArrowUpOutlined /> : <ArrowDownOutlined />}{' '}
        {bpToPercentString(bp, true)}
      </Tag>
    );
  };

  return (
    <div>
      <Card size="small" style={{ marginBottom: 12 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 10,
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Space>
            <Typography.Title level={5} style={{ margin: 0 }}>
              营业概况数据驾驶舱
            </Typography.Title>
            {data?.crossCheck && (
              <Button
                size="small"
                type="text"
                onClick={() => setCrossModalOpen(true)}
                icon={
                  data.crossCheck.allMatched ? (
                    <CheckCircleFilled style={{ color: '#16a34a' }} />
                  ) : (
                    <WarningFilled style={{ color: '#dc2626' }} />
                  )
                }
              >
                <Typography.Text
                  style={{
                    color: data.crossCheck.allMatched ? '#16a34a' : '#dc2626',
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  {data.crossCheck.allMatched
                    ? '5重报表与明细交叉核对 100% 一致（点击查看）'
                    : '发现交叉对账差异（点击排查）'}
                </Typography.Text>
              </Button>
            )}
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            统计区间：{filter.startDate} 至 {filter.endDate}（自动排除练习模式订单）
          </Typography.Text>
        </div>

        <ReportFilterToolbar
          filter={filter}
          onChange={setFilter}
          options={options}
          categoryOptions={catOptions}
          exportKind="dashboard"
          onRefresh={() => void loadDashboard()}
        />
      </Card>

      {/* 核心 KPI 6 宫格卡片 */}
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={8} lg={4}>
          <Card size="small" loading={loading}>
            <Statistic
              title="净销售额 (元)"
              value={kpi ? fenToYuanString(kpi.netSalesAmountFen) : '0.00'}
              prefix="¥"
              valueStyle={{ color: '#cf1322', fontWeight: 800 }}
            />
            <div style={{ marginTop: 8 }}>
              <Space size={4} wrap>
                {renderGrowthTag(kpi?.momGrowthBp ?? null, '环比')}
                {renderGrowthTag(kpi?.yoyGrowthBp ?? null, '同比')}
              </Space>
            </div>
          </Card>
        </Col>

        <Col xs={12} md={8} lg={4}>
          <Card size="small" loading={loading}>
            <Statistic
              title="销售收款总额 (元)"
              value={kpi ? fenToYuanString(kpi.salesAmountFen) : '0.00'}
              prefix="¥"
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              优惠让利合计 ¥{kpi ? fenToYuanString(kpi.totalDiscountFen) : '0.00'}
            </Typography.Text>
          </Card>
        </Col>

        <Col xs={12} md={8} lg={4}>
          <Card size="small" loading={loading}>
            <Statistic
              title="有效订单数"
              value={kpi?.orderCount ?? 0}
              suffix="单"
              valueStyle={{ color: '#1677ff', fontWeight: 700 }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              上一周期净额 ¥{kpi ? fenToYuanString(kpi.prevPeriodNetSalesFen) : '0.00'}
            </Typography.Text>
          </Card>
        </Col>

        <Col xs={12} md={8} lg={4}>
          <Card size="small" loading={loading}>
            <Statistic
              title="平均客单价 (元)"
              value={kpi ? fenToYuanString(kpi.avgTicketFen) : '0.00'}
              prefix="¥"
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              按实付订单均值核算
            </Typography.Text>
          </Card>
        </Col>

        <Col xs={12} md={8} lg={4}>
          <Card size="small" loading={loading}>
            <Statistic
              title="退货金额 (元)"
              value={kpi ? fenToYuanString(kpi.refundAmountFen) : '0.00'}
              prefix="¥"
              valueStyle={{ color: (kpi?.refundAmountFen ?? 0) > 0 ? '#d97706' : undefined }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              退货笔数：{kpi?.refundCount ?? 0} 单
            </Typography.Text>
          </Card>
        </Col>

        <Col xs={12} md={8} lg={4}>
          <Card size="small" loading={loading}>
            {canViewProfit ? (
              <>
                <Statistic
                  title="净毛利额 (元)"
                  value={
                    kpi && kpi.grossProfitFen !== null ? fenToYuanString(kpi.grossProfitFen) : '0.00'
                  }
                  prefix="¥"
                  valueStyle={{ color: '#10b981', fontWeight: 700 }}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  综合毛利率：{bpToPercentString(kpi?.grossMarginBp ?? 0)}
                </Typography.Text>
              </>
            ) : (
              <div style={{ padding: '10px 0', color: '#94a3b8' }}>
                <EyeInvisibleOutlined /> 当前角色无毛利查看权限
              </div>
            )}
          </Card>
        </Col>
      </Row>

      {/* 近 7 天 / 30 天销售趋势图 + 支付方式占比饼图 */}
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={24} lg={15}>
          <Card
            size="small"
            title="营业额与毛利趋势分析"
            extra={
              <Radio.Group
                size="small"
                value={trendDays}
                onChange={(e) => setTrendDays(e.target.value)}
              >
                <Radio.Button value="7">近7天</Radio.Button>
                <Radio.Button value="30">近30天</Radio.Button>
                <Radio.Button value="custom">跟随所选区间</Radio.Button>
              </Radio.Group>
            }
          >
            <SalesAreaTrendChart data={data?.trend ?? []} showProfit={canViewProfit} />
          </Card>
        </Col>

        <Col xs={24} lg={9}>
          <Card size="small" title="支付方式收款占比">
            <DonutShareChart
              centerTitle="收款结构"
              items={(data?.paymentShares ?? []).map((p) => ({
                key: p.payMethod,
                label: p.payMethodName,
                amountFen: p.salesAmountFen,
                shareBp: p.shareBp,
              }))}
            />
          </Card>
        </Col>
      </Row>

      {/* 24 小时时段销售柱状图 */}
      <Card size="small" title="时段销售分布（00:00 ~ 23:59 按小时柱状图）">
        <HourlyBarChart data={data?.hourlySales ?? []} />
      </Card>

      {/* 5 重报表与明细交叉对账弹窗 */}
      <Modal
        open={crossModalOpen}
        title="报表数据与原始业务明细 5 重交叉核对清单"
        onCancel={() => setCrossModalOpen(false)}
        footer={
          <Button type="primary" onClick={() => setCrossModalOpen(false)}>
            关闭
          </Button>
        }
        width={680}
      >
        <Table
          rowKey="key"
          size="small"
          pagination={false}
          dataSource={data?.crossCheck.checks ?? []}
          columns={[
            { title: '对账核验项', dataIndex: 'label' },
            {
              title: '左表口径值',
              dataIndex: 'leftValueFenOrMilli',
              width: 115,
              render: (v: number, r) =>
                r.key === 'jxc_ledger_vs_snapshot' ? `${v} (千分位)` : `¥${fenToYuanString(v)}`,
            },
            {
              title: '右表口径值',
              dataIndex: 'rightValueFenOrMilli',
              width: 115,
              render: (v: number, r) =>
                r.key === 'jxc_ledger_vs_snapshot' ? `${v} (千分位)` : `¥${fenToYuanString(v)}`,
            },
            {
              title: '差额',
              dataIndex: 'diff',
              width: 80,
              render: (v: number) => (v === 0 ? '0' : String(v)),
            },
            {
              title: '结果',
              dataIndex: 'passed',
              width: 85,
              render: (ok: boolean) =>
                ok ? <Tag color="success">100%一致</Tag> : <Tag color="error">不一致</Tag>,
            },
          ]}
        />
      </Modal>
    </div>
  );
};
