/**
 * 第 8 阶段：综合报表中心（完整承载需求 5.6 节第 2 ~ 13 张专业零售统计报表）
 *
 * 所有报表统一支持：
 * - 多维筛选：日期快捷区间（今天/昨天/近7天/本周/本月/近30天/自定义）+ 收银机 + 收银员 + 商品分类；
 * - 表格 + 响应式图表双视图展示；
 * - 一键导出标准 Excel (.xlsx) 与一键打印报表；
 * - 严格的 RBAC 权限控制（无 `report.profit.view` 权限时自动隐藏毛利页签与所有成本/利润列）。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Card,
  Col,
  Descriptions,
  Input,
  InputNumber,
  Radio,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { CheckCircleFilled } from '@ant-design/icons';
import { fenToYuanString, milliToQtyString } from '@shared/money';
import { bpToPercentString } from '@shared/pricing/report-calc';
import type {
  CashierPerformanceReportDTO,
  CategorySalesReportDTO,
  ExportableReportKind,
  GrossProfitReportDTO,
  InventoryJxcReportDTO,
  MemberReportDTO,
  PaymentSummaryReportDTO,
  ProductRankingReportDTO,
  ProfitGroupDimension,
  PromotionEffectReportDTO,
  RefundAnalysisReportDTO,
  ReportFilterOptionsDTO,
  SalesDetailReportDTO,
  ShiftAndSettlementReportDTO,
} from '@shared/types/report';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';
import {
  DonutShareChart,
  flattenCategoryOptions,
  HorizontalRankBars,
  ReportFilterState,
  ReportFilterToolbar,
  resolvePresetDates,
} from '../../components/ReportCharts';
import { AuditLogsPage } from './AuditLogsPage';

type ReportTabKey =
  | 'sales_detail'
  | 'product_ranking'
  | 'category_sales'
  | 'cashier_performance'
  | 'payment_summary'
  | 'shift_settlement'
  | 'refund_analysis'
  | 'gross_profit'
  | 'inventory_jxc'
  | 'member_report'
  | 'promotion_effect'
  | 'audit_log';

export const ReportsCenterPage: React.FC = () => {
  const canViewSales = useHasPermission('report.sales.view');
  const canViewProfit = useHasPermission('report.profit.view');
  const canViewStock = useHasPermission('report.stock.view');
  const canViewMember = useHasPermission('report.member.view');
  const canViewShift = useHasPermission('report.shift.view');
  const canViewAudit = useHasPermission('report.audit_log.view');

  const initialTab = useMemo<ReportTabKey>(() => {
    if (canViewSales) return 'sales_detail';
    if (canViewStock) return 'inventory_jxc';
    if (canViewMember) return 'member_report';
    if (canViewShift) return 'shift_settlement';
    return 'audit_log';
  }, [canViewMember, canViewSales, canViewShift, canViewStock]);

  const [activeTab, setActiveTab] = useState<ReportTabKey>(initialTab);
  const [filter, setFilter] = useState<ReportFilterState>(() => {
    const [s, e] = resolvePresetDates('7d');
    return {
      preset: '7d',
      startDate: s,
      endDate: e,
      cashierId: null,
      terminalId: null,
      categoryId: null,
    };
  });

  const [options, setOptions] = useState<ReportFilterOptionsDTO>({ cashiers: [], terminals: [] });
  const [catOptions, setCatOptions] = useState<Array<{ value: number; label: string }>>([]);
  const [loading, setLoading] = useState(false);

  // 各子报表专有附加筛选参数
  const [salesKeyword, setSalesKeyword] = useState('');
  const [salesPage, setSalesPage] = useState(1);

  const [rankSubView, setRankSubView] = useState<'top' | 'slow'>('top');
  const [rankOrderBy, setRankOrderBy] = useState<'amount' | 'qty' | 'profit'>('amount');
  const [rankTopN, setRankTopN] = useState<number>(30);
  const [slowDays, setSlowDays] = useState<number>(30);

  const [profitGroupBy, setProfitGroupBy] = useState<ProfitGroupDimension>('product');

  const [jxcKeyword, setJxcKeyword] = useState('');
  const [jxcPage, setJxcPage] = useState(1);

  // 各报表数据状态
  const [salesDetail, setSalesDetail] = useState<SalesDetailReportDTO | null>(null);
  const [prodRanking, setProdRanking] = useState<ProductRankingReportDTO | null>(null);
  const [catSales, setCatSales] = useState<CategorySalesReportDTO | null>(null);
  const [cashierPerf, setCashierPerf] = useState<CashierPerformanceReportDTO | null>(null);
  const [paySummary, setPaySummary] = useState<PaymentSummaryReportDTO | null>(null);
  const [shiftRep, setShiftRep] = useState<ShiftAndSettlementReportDTO | null>(null);
  const [refundRep, setRefundRep] = useState<RefundAnalysisReportDTO | null>(null);
  const [profitRep, setProfitRep] = useState<GrossProfitReportDTO | null>(null);
  const [jxcRep, setJxcRep] = useState<InventoryJxcReportDTO | null>(null);
  const [memberRep, setMemberRep] = useState<MemberReportDTO | null>(null);
  const [promoRep, setPromoRep] = useState<PromotionEffectReportDTO | null>(null);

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

  const baseReq = useMemo(
    () => ({
      startDate: filter.startDate,
      endDate: filter.endDate,
      cashierId: filter.cashierId,
      terminalId: filter.terminalId,
      categoryId: filter.categoryId,
    }),
    [filter],
  );

  const loadActiveTabReport = useCallback(async () => {
    if (activeTab === 'audit_log') return;
    setLoading(true);
    switch (activeTab) {
      case 'sales_detail': {
        const res = await invokeIpc('report:salesDetail', {
          ...baseReq,
          keyword: salesKeyword || undefined,
          page: salesPage,
          pageSize: 30,
        });
        if (res.ok) setSalesDetail(res.data);
        else showAppError(res.error);
        break;
      }
      case 'product_ranking': {
        const res = await invokeIpc('report:productRanking', {
          ...baseReq,
          orderBy: rankOrderBy,
          topN: rankTopN,
          slowMovingDays: slowDays,
        });
        if (res.ok) setProdRanking(res.data);
        else showAppError(res.error);
        break;
      }
      case 'category_sales': {
        const res = await invokeIpc('report:categorySales', baseReq);
        if (res.ok) setCatSales(res.data);
        else showAppError(res.error);
        break;
      }
      case 'cashier_performance': {
        const res = await invokeIpc('report:cashierPerformance', baseReq);
        if (res.ok) setCashierPerf(res.data);
        else showAppError(res.error);
        break;
      }
      case 'payment_summary': {
        const res = await invokeIpc('report:paymentSummary', baseReq);
        if (res.ok) setPaySummary(res.data);
        else showAppError(res.error);
        break;
      }
      case 'shift_settlement': {
        const res = await invokeIpc('report:shiftAndSettlement', baseReq);
        if (res.ok) setShiftRep(res.data);
        else showAppError(res.error);
        break;
      }
      case 'refund_analysis': {
        const res = await invokeIpc('report:refundAnalysis', baseReq);
        if (res.ok) setRefundRep(res.data);
        else showAppError(res.error);
        break;
      }
      case 'gross_profit': {
        const res = await invokeIpc('report:grossProfit', {
          ...baseReq,
          groupBy: profitGroupBy,
        });
        if (res.ok) setProfitRep(res.data);
        else showAppError(res.error);
        break;
      }
      case 'inventory_jxc': {
        const res = await invokeIpc('report:inventoryJxc', {
          ...baseReq,
          keyword: jxcKeyword || undefined,
          page: jxcPage,
          pageSize: 100,
        });
        if (res.ok) setJxcRep(res.data);
        else showAppError(res.error);
        break;
      }
      case 'member_report': {
        const res = await invokeIpc('report:memberReport', baseReq);
        if (res.ok) setMemberRep(res.data);
        else showAppError(res.error);
        break;
      }
      case 'promotion_effect': {
        const res = await invokeIpc('report:promotionEffect', baseReq);
        if (res.ok) setPromoRep(res.data);
        else showAppError(res.error);
        break;
      }
    }
    setLoading(false);
  }, [
    activeTab,
    baseReq,
    jxcKeyword,
    jxcPage,
    profitGroupBy,
    rankOrderBy,
    rankTopN,
    salesKeyword,
    salesPage,
    slowDays,
  ]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        void loadActiveTabReport();
      }
    });
    return () => {
      active = false;
    };
  }, [loadActiveTabReport]);

  const currentExportKind: ExportableReportKind =
    activeTab === 'product_ranking' && rankSubView === 'slow' ? 'slow_moving' : activeTab;

  const tabItems = [
    ...(canViewSales
      ? [
          { key: 'sales_detail', label: '销售明细' },
          { key: 'product_ranking', label: '商品排行/滞销' },
          { key: 'category_sales', label: '分类销售' },
          { key: 'cashier_performance', label: '收银员业绩' },
          { key: 'payment_summary', label: '支付方式汇总' },
          { key: 'refund_analysis', label: '退货原因分析' },
          { key: 'promotion_effect', label: '促销效果' },
        ]
      : []),
    ...(canViewProfit ? [{ key: 'gross_profit', label: '毛利报表' }] : []),
    ...(canViewStock ? [{ key: 'inventory_jxc', label: '库存/进销存汇总' }] : []),
    ...(canViewMember ? [{ key: 'member_report', label: '会员报表' }] : []),
    ...(canViewShift ? [{ key: 'shift_settlement', label: '交接班/日结' }] : []),
    ...(canViewAudit ? [{ key: 'audit_log', label: '操作日志' }] : []),
  ];

  return (
    <div>
      <Card size="small">
        <Tabs
          activeKey={activeTab}
          onChange={(k) => setActiveTab(k as ReportTabKey)}
          items={tabItems}
        />

        <ReportFilterToolbar
          filter={filter}
          onChange={(next) => {
            setSalesPage(1);
            setJxcPage(1);
            setFilter(next);
          }}
          options={options}
          categoryOptions={catOptions}
          showCategory={
            activeTab === 'sales_detail' ||
            activeTab === 'product_ranking' ||
            activeTab === 'category_sales' ||
            activeTab === 'gross_profit' ||
            activeTab === 'inventory_jxc'
          }
          exportKind={currentExportKind}
          exportExtra={{
            orderBy: rankOrderBy,
            topN: rankTopN,
            slowMovingDays: slowDays,
            groupBy: profitGroupBy,
            keyword: activeTab === 'sales_detail' ? salesKeyword : jxcKeyword,
          }}
          onRefresh={() => void loadActiveTabReport()}
        />

        {/* ==================== 2. 销售明细报表 ==================== */}
        {activeTab === 'sales_detail' && (
          <div>
            <Row gutter={12} style={{ marginBottom: 10 }} align="middle">
              <Col span={7}>
                <Input.Search
                  allowClear
                  size="small"
                  placeholder="搜索订单号 / 商品名 / 条码"
                  value={salesKeyword}
                  onChange={(e) => {
                    setSalesKeyword(e.target.value);
                    setSalesPage(1);
                  }}
                />
              </Col>
              <Col span={17}>
                <Space size={18} wrap>
                  <span>
                    订单总数：<strong>{salesDetail?.totalOrders ?? 0}</strong> 单
                  </span>
                  <span>
                    实付合计：
                    <strong style={{ color: '#cf1322' }}>
                      ¥{fenToYuanString(salesDetail?.sumPayableFen ?? 0)}
                    </strong>
                  </span>
                  <span>
                    优惠合计：¥{fenToYuanString(salesDetail?.sumDiscountFen ?? 0)}
                  </span>
                  <span>
                    已退合计：¥{fenToYuanString(salesDetail?.sumRefundedFen ?? 0)}
                  </span>
                  {canViewProfit && salesDetail?.sumGrossProfitFen !== null && (
                    <span>
                      毛利合计：
                      <strong style={{ color: '#10b981' }}>
                        ¥{fenToYuanString(salesDetail?.sumGrossProfitFen ?? 0)}
                      </strong>
                    </span>
                  )}
                </Space>
              </Col>
            </Row>

            <Table
              rowKey="orderId"
              size="small"
              loading={loading}
              dataSource={salesDetail?.items ?? []}
              pagination={{
                current: salesPage,
                pageSize: 30,
                total: salesDetail?.totalOrders ?? 0,
                onChange: (p) => setSalesPage(p),
              }}
              expandable={{
                expandedRowRender: (record) => (
                  <Table
                    rowKey="lineNo"
                    size="small"
                    pagination={false}
                    dataSource={record.lines}
                    columns={[
                      { title: '行号', dataIndex: 'lineNo', width: 55 },
                      { title: '条码', dataIndex: 'barcode', width: 140 },
                      { title: '商品名称', dataIndex: 'productName' },
                      {
                        title: '数量',
                        dataIndex: 'qtyMilli',
                        width: 90,
                        render: (v: number, r) => `${milliToQtyString(v, r.isWeighted)} ${r.unitName}`,
                      },
                      {
                        title: '原单价',
                        dataIndex: 'retailPriceFen',
                        width: 90,
                        render: (v: number) => `¥${fenToYuanString(v)}`,
                      },
                      {
                        title: '优惠分摊',
                        dataIndex: 'discountFen',
                        width: 95,
                        render: (v: number) => (v > 0 ? `-¥${fenToYuanString(v)}` : '-'),
                      },
                      {
                        title: '成交小计',
                        dataIndex: 'amountFen',
                        width: 100,
                        render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                      },
                      ...(canViewProfit
                        ? [
                            {
                              title: '出库成本',
                              dataIndex: 'costAmountFen',
                              width: 95,
                              render: (v: number | null) =>
                                v !== null ? `¥${fenToYuanString(v)}` : '-',
                            },
                            {
                              title: '行毛利',
                              dataIndex: 'grossProfitFen',
                              width: 95,
                              render: (v: number | null) =>
                                v !== null ? `¥${fenToYuanString(v)}` : '-',
                            },
                          ]
                        : []),
                    ]}
                  />
                ),
              }}
              columns={[
                { title: '订单号', dataIndex: 'orderNo', width: 155 },
                {
                  title: '成交时间',
                  dataIndex: 'createdAt',
                  width: 160,
                  render: (v: number) => formatDateTime(v),
                },
                { title: '终端 / 收银员', key: 'op', width: 145, render: (_, r) => `${r.terminalName} / ${r.cashierName}` },
                {
                  title: '会员',
                  dataIndex: 'memberName',
                  width: 100,
                  render: (v: string | null) => v || '散客',
                },
                {
                  title: '原价',
                  dataIndex: 'originalAmountFen',
                  width: 90,
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '总优惠',
                  key: 'disc',
                  width: 95,
                  render: (_, r) => {
                    const d =
                      r.promoDiscountFen +
                      r.memberDiscountFen +
                      r.manualDiscountFen +
                      r.couponDiscountFen +
                      Math.max(0, r.roundingAmountFen);
                    return d > 0 ? <Tag color="green">-¥{fenToYuanString(d)}</Tag> : '-';
                  },
                },
                {
                  title: '实付应收',
                  dataIndex: 'payableAmountFen',
                  width: 100,
                  render: (v: number) => (
                    <Typography.Text strong style={{ color: '#cf1322' }}>
                      ¥{fenToYuanString(v)}
                    </Typography.Text>
                  ),
                },
                ...(canViewProfit
                  ? [
                      {
                        title: '毛利',
                        dataIndex: 'grossProfitFen',
                        width: 95,
                        render: (v: number | null) =>
                          v !== null ? (
                            <Typography.Text style={{ color: '#10b981' }}>
                              ¥{fenToYuanString(v)}
                            </Typography.Text>
                          ) : (
                            '-'
                          ),
                      },
                    ]
                  : []),
                { title: '收款明细', dataIndex: 'paySummary' },
              ]}
            />
          </div>
        )}

        {/* ==================== 3. 商品销售排行 & 滞销商品 ==================== */}
        {activeTab === 'product_ranking' && (
          <div>
            <Space wrap style={{ marginBottom: 12 }}>
              <Radio.Group value={rankSubView} onChange={(e) => setRankSubView(e.target.value)}>
                <Radio.Button value="top">
                  畅销商品 TOP 榜 ({prodRanking?.topItems.length ?? 0})
                </Radio.Button>
                <Radio.Button value="slow">
                  滞销积压商品查询 ({prodRanking?.slowMovingItems.length ?? 0})
                </Radio.Button>
              </Radio.Group>

              {rankSubView === 'top' ? (
                <>
                  <span>排序指标：</span>
                  <Select
                    size="small"
                    style={{ width: 130 }}
                    value={rankOrderBy}
                    onChange={(v) => setRankOrderBy(v)}
                    options={[
                      { value: 'amount', label: '按净销售额' },
                      { value: 'qty', label: '按净销售量' },
                      ...(canViewProfit ? [{ value: 'profit', label: '按净毛利额' }] : []),
                    ]}
                  />
                  <span>TOP N：</span>
                  <Select
                    size="small"
                    style={{ width: 95 }}
                    value={rankTopN}
                    onChange={(v) => setRankTopN(v)}
                    options={[
                      { value: 10, label: 'TOP 10' },
                      { value: 30, label: 'TOP 30' },
                      { value: 50, label: 'TOP 50' },
                      { value: 100, label: 'TOP 100' },
                    ]}
                  />
                </>
              ) : (
                <>
                  <span>连续多少天零销售视为滞销：</span>
                  <InputNumber
                    size="small"
                    min={1}
                    max={365}
                    addonAfter="天"
                    style={{ width: 110 }}
                    value={slowDays}
                    onChange={(v) => setSlowDays(v ?? 30)}
                  />
                </>
              )}
            </Space>

            {rankSubView === 'top' ? (
              <Row gutter={16}>
                <Col xs={24} lg={15}>
                  <Table
                    rowKey="skuId"
                    size="small"
                    loading={loading}
                    dataSource={prodRanking?.topItems ?? []}
                    pagination={{ pageSize: 15 }}
                    columns={[
                      { title: '排名', dataIndex: 'rank', width: 60 },
                      { title: '条码', dataIndex: 'barcode', width: 135 },
                      { title: '商品名称', dataIndex: 'productName' },
                      { title: '分类', dataIndex: 'categoryName', width: 105 },
                      {
                        title: '净销量',
                        dataIndex: 'netQtyMilli',
                        width: 90,
                        render: (v: number, r) => `${milliToQtyString(v, r.isWeighted)} ${r.unitName}`,
                      },
                      {
                        title: '净销售额',
                        dataIndex: 'netAmountFen',
                        width: 105,
                        render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                      },
                      ...(canViewProfit
                        ? [
                            {
                              title: '净毛利',
                              dataIndex: 'grossProfitFen',
                              width: 95,
                              render: (v: number | null) =>
                                v !== null ? `¥${fenToYuanString(v)}` : '-',
                            },
                            {
                              title: '毛利率',
                              dataIndex: 'grossMarginBp',
                              width: 85,
                              render: (v: number | null) => bpToPercentString(v),
                            },
                          ]
                        : []),
                    ]}
                  />
                </Col>
                <Col xs={24} lg={9}>
                  <Card size="small" title="TOP 10 畅销单品可视化对比">
                    <HorizontalRankBars
                      items={(prodRanking?.topItems ?? []).slice(0, 10).map((p) => ({
                        key: String(p.skuId),
                        label: p.productName,
                        rawValue:
                          rankOrderBy === 'qty'
                            ? p.netQtyMilli
                            : rankOrderBy === 'profit'
                              ? (p.grossProfitFen ?? 0)
                              : p.netAmountFen,
                        valueText:
                          rankOrderBy === 'qty'
                            ? `${milliToQtyString(p.netQtyMilli, p.isWeighted)}${p.unitName}`
                            : `¥${fenToYuanString(
                                rankOrderBy === 'profit' ? (p.grossProfitFen ?? 0) : p.netAmountFen,
                              )}`,
                      }))}
                    />
                  </Card>
                </Col>
              </Row>
            ) : (
              <Table
                rowKey="skuId"
                size="small"
                loading={loading}
                dataSource={prodRanking?.slowMovingItems ?? []}
                pagination={{ pageSize: 20 }}
                columns={[
                  { title: '条码', dataIndex: 'barcode', width: 140 },
                  { title: '商品名称', dataIndex: 'productName' },
                  { title: '分类', dataIndex: 'categoryName', width: 120 },
                  {
                    title: '当前积压库存',
                    dataIndex: 'currentStockQtyMilli',
                    width: 115,
                    render: (v: number, r) => milliToQtyString(v, r.isWeighted),
                  },
                  ...(canViewProfit
                    ? [
                        {
                          title: '占用成本资金',
                          dataIndex: 'stockCostAmountFen',
                          width: 120,
                          render: (v: number | null) =>
                            v !== null ? `¥${fenToYuanString(v)}` : '-',
                        },
                      ]
                    : []),
                  {
                    title: '零售单价',
                    dataIndex: 'retailPriceFen',
                    width: 100,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  {
                    title: '最后销售日期',
                    dataIndex: 'lastSoldDate',
                    width: 130,
                    render: (v: string | null) => v ?? <Tag color="warning">从未动销</Tag>,
                  },
                  {
                    title: '未动销天数',
                    dataIndex: 'idleDays',
                    width: 100,
                    render: (v: number | null) => (v !== null ? `${v} 天` : `>${slowDays} 天`),
                  },
                ]}
              />
            )}
          </div>
        )}

        {/* ==================== 4. 分类销售报表 ==================== */}
        {activeTab === 'category_sales' && (
          <Row gutter={16}>
            <Col xs={24} lg={15}>
              <Table
                rowKey="categoryId"
                size="small"
                loading={loading}
                dataSource={catSales?.rows ?? []}
                pagination={false}
                columns={[
                  { title: '商品分类', dataIndex: 'categoryName' },
                  {
                    title: '净销量',
                    dataIndex: 'netQtyMilli',
                    width: 100,
                    render: (v: number) => milliToQtyString(v),
                  },
                  {
                    title: '销售额',
                    dataIndex: 'saleAmountFen',
                    width: 110,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  {
                    title: '退货额',
                    dataIndex: 'refundAmountFen',
                    width: 95,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  {
                    title: '净销售额',
                    dataIndex: 'netAmountFen',
                    width: 115,
                    render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                  },
                  {
                    title: '占比',
                    dataIndex: 'shareBp',
                    width: 85,
                    render: (v: number) => <Tag color="blue">{bpToPercentString(v)}</Tag>,
                  },
                  ...(canViewProfit
                    ? [
                        {
                          title: '毛利额',
                          dataIndex: 'grossProfitFen',
                          width: 105,
                          render: (v: number | null) =>
                            v !== null ? `¥${fenToYuanString(v)}` : '-',
                        },
                        {
                          title: '毛利率',
                          dataIndex: 'grossMarginBp',
                          width: 85,
                          render: (v: number | null) => bpToPercentString(v),
                        },
                      ]
                    : []),
                ]}
              />
            </Col>
            <Col xs={24} lg={9}>
              <Card size="small" title="分类销售额结构占比饼图">
                <DonutShareChart
                  centerTitle="分类占比"
                  items={(catSales?.rows ?? []).map((c) => ({
                    key: String(c.categoryId),
                    label: c.categoryName,
                    amountFen: Math.max(0, c.netAmountFen),
                    shareBp: c.shareBp,
                  }))}
                />
              </Card>
            </Col>
          </Row>
        )}

        {/* ==================== 5. 收银员业绩报表 ==================== */}
        {activeTab === 'cashier_performance' && (
          <Row gutter={16}>
            <Col xs={24} lg={15}>
              <Table
                rowKey="cashierId"
                size="small"
                loading={loading}
                dataSource={cashierPerf?.rows ?? []}
                pagination={false}
                columns={[
                  { title: '工号', dataIndex: 'cashierCode', width: 85 },
                  { title: '收银员姓名', dataIndex: 'cashierName', width: 120 },
                  { title: '销售笔数', dataIndex: 'orderCount', width: 90 },
                  {
                    title: '销售总额',
                    dataIndex: 'salesAmountFen',
                    width: 110,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  { title: '退货笔数', dataIndex: 'refundCount', width: 85 },
                  {
                    title: '退货金额',
                    dataIndex: 'refundAmountFen',
                    width: 100,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  {
                    title: '净销售额',
                    dataIndex: 'netSalesAmountFen',
                    width: 115,
                    render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                  },
                  {
                    title: '平均客单价',
                    dataIndex: 'avgTicketFen',
                    width: 105,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  {
                    title: '手工让利额',
                    dataIndex: 'manualDiscountFen',
                    width: 100,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                ]}
              />
            </Col>
            <Col xs={24} lg={9}>
              <Card size="small" title="收银员净销售额对比图">
                <HorizontalRankBars
                  items={(cashierPerf?.rows ?? []).map((c) => ({
                    key: String(c.cashierId),
                    label: `${c.cashierName} (${c.orderCount}单)`,
                    rawValue: c.netSalesAmountFen,
                    valueText: `¥${fenToYuanString(c.netSalesAmountFen)}`,
                  }))}
                />
              </Card>
            </Col>
          </Row>
        )}

        {/* ==================== 6. 支付方式汇总报表 ==================== */}
        {activeTab === 'payment_summary' && (
          <Row gutter={16}>
            <Col xs={24} lg={15}>
              <Table
                rowKey="payMethod"
                size="small"
                loading={loading}
                dataSource={paySummary?.rows ?? []}
                pagination={false}
                columns={[
                  { title: '支付渠道', dataIndex: 'payMethodName' },
                  { title: '销售笔数', dataIndex: 'txCount', width: 90 },
                  {
                    title: '销售收款',
                    dataIndex: 'salesAmountFen',
                    width: 115,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  {
                    title: '退货退款',
                    dataIndex: 'refundAmountFen',
                    width: 105,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  {
                    title: '会员充值净收款',
                    dataIndex: 'rechargeAmountFen',
                    width: 125,
                    render: (v: number) => `¥${fenToYuanString(v)}`,
                  },
                  {
                    title: '总净入账额',
                    dataIndex: 'netInflowFen',
                    width: 120,
                    render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                  },
                  {
                    title: '销售收款占比',
                    dataIndex: 'shareBp',
                    width: 105,
                    render: (v: number) => <Tag color="geekblue">{bpToPercentString(v)}</Tag>,
                  },
                ]}
              />
            </Col>
            <Col xs={24} lg={9}>
              <Card size="small" title="各支付方式收款占比">
                <DonutShareChart
                  centerTitle="渠道占比"
                  items={(paySummary?.rows ?? []).map((p) => ({
                    key: p.payMethod,
                    label: p.payMethodName,
                    amountFen: p.salesAmountFen,
                    shareBp: p.shareBp,
                  }))}
                />
              </Card>
            </Col>
          </Row>
        )}

        {/* ==================== 7. 交接班 / 日结报表 ==================== */}
        {activeTab === 'shift_settlement' && (
          <div>
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              一、营业日结锁定汇总单 ({shiftRep?.settlements.length ?? 0})
            </Typography.Title>
            <Table
              rowKey="id"
              size="small"
              loading={loading}
              style={{ marginBottom: 16 }}
              dataSource={shiftRep?.settlements ?? []}
              pagination={{ pageSize: 10 }}
              columns={[
                { title: '营业日', dataIndex: 'bizDate', width: 115 },
                { title: '班次数', dataIndex: 'shiftCount', width: 75 },
                { title: '总单数', dataIndex: 'orderCount', width: 85 },
                {
                  title: '销售总额',
                  dataIndex: 'salesAmountFen',
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '退货总额',
                  dataIndex: 'refundAmountFen',
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '净销售额',
                  dataIndex: 'netAmountFen',
                  render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                },
                {
                  title: '储值充值',
                  dataIndex: 'rechargeAmountFen',
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '全天长短款',
                  dataIndex: 'cashDiffFen',
                  render: (v: number) => (
                    <Tag color={v === 0 ? 'success' : v > 0 ? 'blue' : 'error'}>
                      ¥{fenToYuanString(v)}
                    </Tag>
                  ),
                },
                { title: '日结人', dataIndex: 'settledByName', width: 95 },
                {
                  title: '日结时间',
                  dataIndex: 'settledAt',
                  width: 160,
                  render: (v: number) => formatDateTime(v),
                },
              ]}
            />

            <Typography.Title level={5}>
              二、收银班次交接明细表 ({shiftRep?.shifts.length ?? 0})
            </Typography.Title>
            <Table
              rowKey="shiftId"
              size="small"
              loading={loading}
              dataSource={shiftRep?.shifts ?? []}
              pagination={{ pageSize: 15 }}
              columns={[
                { title: '班次号', dataIndex: 'shiftNo', width: 155 },
                { title: '营业日', dataIndex: 'bizDate', width: 105 },
                { title: '收银机', dataIndex: 'terminalName', width: 105 },
                { title: '收银员', dataIndex: 'cashierName', width: 95 },
                {
                  title: '状态',
                  dataIndex: 'status',
                  width: 85,
                  render: (s: string) =>
                    s === 'closed' ? <Tag>已交班</Tag> : <Tag color="green">当班中</Tag>,
                },
                {
                  title: '备用金',
                  dataIndex: 'openingCashFen',
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '当班销售',
                  dataIndex: 'salesAmountFen',
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '当班退款',
                  dataIndex: 'refundAmountFen',
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '应有现金',
                  dataIndex: 'expectedCashFen',
                  render: (v: number | null) => (v !== null ? `¥${fenToYuanString(v)}` : '-'),
                },
                {
                  title: '实点现金',
                  dataIndex: 'countedCashFen',
                  render: (v: number | null) => (v !== null ? `¥${fenToYuanString(v)}` : '-'),
                },
                {
                  title: '现金长短款',
                  dataIndex: 'cashDiffFen',
                  render: (v: number | null) =>
                    v !== null ? (
                      <Tag color={v === 0 ? 'success' : v > 0 ? 'blue' : 'error'}>
                        ¥{fenToYuanString(v)}
                      </Tag>
                    ) : (
                      '-'
                    ),
                },
              ]}
            />
          </div>
        )}

        {/* ==================== 8. 退货原因分析报表 ==================== */}
        {activeTab === 'refund_analysis' && (
          <Row gutter={16}>
            <Col xs={24} lg={13}>
              <Card
                size="small"
                title={`退货原因汇总（共 ${refundRep?.totalRefundCount ?? 0} 单，合计 ¥${fenToYuanString(refundRep?.totalRefundAmountFen ?? 0)}）`}
                style={{ marginBottom: 12 }}
              >
                <Table
                  rowKey="reasonCode"
                  size="small"
                  loading={loading}
                  pagination={false}
                  dataSource={refundRep?.byReason ?? []}
                  columns={[
                    { title: '退货原因', dataIndex: 'reasonLabel' },
                    { title: '退货单数', dataIndex: 'refundCount', width: 90 },
                    {
                      title: '退货总件数',
                      dataIndex: 'totalQtyMilli',
                      width: 100,
                      render: (v: number) => milliToQtyString(v),
                    },
                    {
                      title: '退款金额',
                      dataIndex: 'refundAmountFen',
                      width: 110,
                      render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                    },
                    {
                      title: '金额占比',
                      dataIndex: 'shareBp',
                      width: 90,
                      render: (v: number) => <Tag color="orange">{bpToPercentString(v)}</Tag>,
                    },
                  ]}
                />
              </Card>

              <Card size="small" title="退货原因占比饼图">
                <DonutShareChart
                  centerTitle="退货原因"
                  items={(refundRep?.byReason ?? []).map((r) => ({
                    key: r.reasonCode,
                    label: r.reasonLabel,
                    amountFen: r.refundAmountFen,
                    shareBp: r.shareBp,
                  }))}
                />
              </Card>
            </Col>

            <Col xs={24} lg={11}>
              <Card size="small" title="高频退货商品 TOP 排行（便于排查商品品质问题）">
                <Table
                  rowKey={(r) => `${r.skuId}_${r.productName}`}
                  size="small"
                  pagination={{ pageSize: 12 }}
                  dataSource={refundRep?.topRefundProducts ?? []}
                  columns={[
                    { title: '商品名称', dataIndex: 'productName' },
                    { title: '退货次数', dataIndex: 'refundCount', width: 85 },
                    {
                      title: '退货量',
                      dataIndex: 'refundQtyMilli',
                      width: 85,
                      render: (v: number) => milliToQtyString(v),
                    },
                    {
                      title: '退款额',
                      dataIndex: 'refundAmountFen',
                      width: 100,
                      render: (v: number) => `¥${fenToYuanString(v)}`,
                    },
                  ]}
                />
              </Card>
            </Col>
          </Row>
        )}

        {/* ==================== 9. 毛利分析报表（受权限严格保护） ==================== */}
        {activeTab === 'gross_profit' && canViewProfit && (
          <div>
            <Row justify="space-between" align="middle" style={{ marginBottom: 12 }}>
              <Col>
                <Space>
                  <span>分析维度：</span>
                  <Radio.Group
                    size="small"
                    value={profitGroupBy}
                    onChange={(e) => setProfitGroupBy(e.target.value)}
                  >
                    <Radio.Button value="product">按单品毛利</Radio.Button>
                    <Radio.Button value="category">按商品分类毛利</Radio.Button>
                    <Radio.Button value="date">按营业日毛利</Radio.Button>
                  </Radio.Group>
                </Space>
              </Col>
              <Col>
                <Space size={20}>
                  <span>
                    总净销售额：<strong>¥{fenToYuanString(profitRep?.totalNetSalesFen ?? 0)}</strong>
                  </span>
                  <span>
                    移动加权总净成本：¥{fenToYuanString(profitRep?.totalNetCostFen ?? 0)}
                  </span>
                  <span>
                    总净毛利：
                    <strong style={{ color: '#10b981' }}>
                      ¥{fenToYuanString(profitRep?.totalGrossProfitFen ?? 0)}
                    </strong>
                  </span>
                  <Tag color="green">
                    综合毛利率：{bpToPercentString(profitRep?.overallMarginBp ?? 0)}
                  </Tag>
                </Space>
              </Col>
            </Row>

            <Table
              rowKey="key"
              size="small"
              loading={loading}
              dataSource={profitRep?.rows ?? []}
              pagination={{ pageSize: 20 }}
              columns={[
                { title: '统计对象', dataIndex: 'label' },
                { title: '规格/附加说明', dataIndex: 'subLabel', width: 180 },
                {
                  title: '净销量',
                  dataIndex: 'netQtyMilli',
                  width: 95,
                  render: (v: number) => milliToQtyString(v),
                },
                {
                  title: '净销售额',
                  dataIndex: 'netSalesFen',
                  width: 115,
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '移动加权净成本',
                  dataIndex: 'netCostFen',
                  width: 125,
                  render: (v: number) => `¥${fenToYuanString(v)}`,
                },
                {
                  title: '毛利额',
                  dataIndex: 'grossProfitFen',
                  width: 115,
                  render: (v: number) => (
                    <Typography.Text
                      strong
                      style={{ color: v >= 0 ? '#10b981' : '#dc2626' }}
                    >
                      ¥{fenToYuanString(v)}
                    </Typography.Text>
                  ),
                },
                {
                  title: '毛利率',
                  dataIndex: 'grossMarginBp',
                  width: 95,
                  render: (v: number) => (
                    <Tag color={v >= 2000 ? 'green' : v >= 0 ? 'blue' : 'red'}>
                      {bpToPercentString(v)}
                    </Tag>
                  ),
                },
              ]}
            />
          </div>
        )}

        {/* ==================== 10. 库存与进销存平衡汇总报表 ==================== */}
        {activeTab === 'inventory_jxc' && (
          <div>
            <Row justify="space-between" align="middle" style={{ marginBottom: 10 }}>
              <Col>
                <Space>
                  <Input.Search
                    allowClear
                    size="small"
                    placeholder="按商品名/拼音/条码筛选"
                    style={{ width: 220 }}
                    value={jxcKeyword}
                    onChange={(e) => {
                      setJxcKeyword(e.target.value);
                      setJxcPage(1);
                    }}
                  />
                  {jxcRep && (
                    <Tag
                      icon={<CheckCircleFilled />}
                      color={jxcRep.allBalanced ? 'success' : 'error'}
                    >
                      {jxcRep.allBalanced
                        ? '进销存平衡校验通过：全部商品满足「期初 + 入库 − 出库 = 期末」'
                        : '存在不平衡记录，请核查台账'}
                    </Tag>
                  )}
                </Space>
              </Col>
              {canViewProfit && jxcRep && (
                <Col>
                  <Space size={14} style={{ fontSize: 13 }}>
                    <span>期初总成本：¥{fenToYuanString(jxcRep.totalOpeningCostFen ?? 0)}</span>
                    <span>+ 入库成本：¥{fenToYuanString(jxcRep.totalInCostFen ?? 0)}</span>
                    <span>− 出库成本：¥{fenToYuanString(jxcRep.totalOutCostFen ?? 0)}</span>
                    <span>
                      = 期末总成本：
                      <strong>¥{fenToYuanString(jxcRep.totalClosingCostFen ?? 0)}</strong>
                    </span>
                  </Space>
                </Col>
              )}
            </Row>

            <Table
              rowKey="skuId"
              size="small"
              loading={loading}
              dataSource={jxcRep?.rows ?? []}
              pagination={{
                current: jxcPage,
                pageSize: 100,
                total: jxcRep?.totalSkus ?? 0,
                onChange: (p) => setJxcPage(p),
              }}
              columns={[
                { title: '条码', dataIndex: 'barcode', width: 135 },
                { title: '商品名称', dataIndex: 'productName' },
                { title: '分类', dataIndex: 'categoryName', width: 105 },
                {
                  title: '期初数量',
                  dataIndex: 'openingQtyMilli',
                  width: 90,
                  render: (v: number, r) => milliToQtyString(v, r.isWeighted),
                },
                ...(canViewProfit
                  ? [
                      {
                        title: '期初成本',
                        dataIndex: 'openingCostFen',
                        width: 95,
                        render: (v: number | null) => (v !== null ? `¥${fenToYuanString(v)}` : '-'),
                      },
                    ]
                  : []),
                {
                  title: '+期间入库',
                  dataIndex: 'inQtyMilli',
                  width: 90,
                  render: (v: number, r) => (
                    <span style={{ color: v > 0 ? '#1677ff' : undefined }}>
                      {milliToQtyString(v, r.isWeighted)}
                    </span>
                  ),
                },
                {
                  title: '−期间出库',
                  dataIndex: 'outQtyMilli',
                  width: 90,
                  render: (v: number, r) => (
                    <span style={{ color: v > 0 ? '#d97706' : undefined }}>
                      {milliToQtyString(v, r.isWeighted)}
                    </span>
                  ),
                },
                {
                  title: '=期末结存',
                  dataIndex: 'closingQtyMilli',
                  width: 95,
                  render: (v: number, r) => <strong>{milliToQtyString(v, r.isWeighted)}</strong>,
                },
                ...(canViewProfit
                  ? [
                      {
                        title: '期末总成本',
                        dataIndex: 'closingCostFen',
                        width: 105,
                        render: (v: number | null) =>
                          v !== null ? <strong>¥{fenToYuanString(v)}</strong> : '-',
                      },
                    ]
                  : []),
                {
                  title: '恒等校验',
                  dataIndex: 'balanced',
                  width: 80,
                  render: (ok: boolean) =>
                    ok ? <Tag color="success">平衡</Tag> : <Tag color="error">异常</Tag>,
                },
              ]}
            />
          </div>
        )}

        {/* ==================== 11. 会员统计报表 ==================== */}
        {activeTab === 'member_report' && memberRep && (
          <div>
            <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
              <Col xs={12} md={6}>
                <Card size="small">
                  <Statistic
                    title="注册会员总数 / 区间新增"
                    value={memberRep.totalMembers}
                    suffix={`人 (新增 +${memberRep.newMembersInPeriod})`}
                  />
                </Card>
              </Col>
              <Col xs={12} md={6}>
                <Card size="small">
                  <Statistic
                    title="会员消费额 (占比)"
                    value={fenToYuanString(memberRep.memberSalesFen)}
                    prefix="¥"
                    suffix={`(${bpToPercentString(memberRep.memberSalesShareBp)})`}
                  />
                </Card>
              </Col>
              <Col xs={12} md={6}>
                <Card size="small">
                  <Statistic
                    title="当前储值沉淀总余额"
                    value={fenToYuanString(
                      memberRep.totalStoredPrincipalFen + memberRep.totalStoredGiftFen,
                    )}
                    prefix="¥"
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    本金 ¥{fenToYuanString(memberRep.totalStoredPrincipalFen)} · 赠金 ¥
                    {fenToYuanString(memberRep.totalStoredGiftFen)}
                  </Typography.Text>
                </Card>
              </Col>
              <Col xs={12} md={6}>
                <Card size="small">
                  <Descriptions size="small" column={1}>
                    <Descriptions.Item label="区间积分发放">
                      +{memberRep.pointsIssued} 分
                    </Descriptions.Item>
                    <Descriptions.Item label="区间积分消耗">
                      -{memberRep.pointsConsumed} 分
                    </Descriptions.Item>
                  </Descriptions>
                </Card>
              </Col>
            </Row>

            <Row gutter={16}>
              <Col xs={24} lg={15}>
                <Card size="small" title="区间活跃会员消费 TOP 20 排行">
                  <Table
                    rowKey="memberId"
                    size="small"
                    pagination={false}
                    dataSource={memberRep.topConsumers}
                    columns={[
                      { title: '会员卡号', dataIndex: 'cardNo', width: 110 },
                      { title: '姓名', dataIndex: 'name', width: 100 },
                      { title: '手机号', dataIndex: 'phone', width: 125 },
                      { title: '等级', dataIndex: 'levelName', width: 95 },
                      { title: '消费单数', dataIndex: 'orderCount', width: 85 },
                      {
                        title: '区间消费额',
                        dataIndex: 'spentAmountFen',
                        render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                      },
                      {
                        title: '当前储值',
                        dataIndex: 'currentBalanceFen',
                        render: (v: number) => `¥${fenToYuanString(v)}`,
                      },
                    ]}
                  />
                </Card>
              </Col>
              <Col xs={24} lg={9}>
                <Card size="small" title="会员消费 vs 散客消费贡献占比">
                  <DonutShareChart
                    centerTitle="客群占比"
                    items={[
                      {
                        key: 'member',
                        label: `会员 (${memberRep.memberOrderCount}单)`,
                        amountFen: memberRep.memberSalesFen,
                        shareBp: memberRep.memberSalesShareBp,
                      },
                      {
                        key: 'guest',
                        label: `散客 (${memberRep.guestOrderCount}单)`,
                        amountFen: memberRep.guestSalesFen,
                        shareBp:
                          memberRep.memberSalesFen + memberRep.guestSalesFen > 0
                            ? 10000 - memberRep.memberSalesShareBp
                            : 0,
                      },
                    ]}
                  />
                </Card>
              </Col>
            </Row>
          </div>
        )}

        {/* ==================== 12. 促销效果报表 ==================== */}
        {activeTab === 'promotion_effect' && (
          <Row gutter={16}>
            <Col xs={24} lg={15}>
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 10 }}
                message={`统计区间内共有 ${promoRep?.totalPromoOrders ?? 0} 笔订单享受了营销活动或优惠券，其中促销活动让利 ¥${fenToYuanString(promoRep?.totalPromoDiscountFen ?? 0)}，代金券核销让利 ¥${fenToYuanString(promoRep?.totalCouponDiscountFen ?? 0)}。`}
              />
              <Table
                rowKey="key"
                size="small"
                loading={loading}
                pagination={false}
                dataSource={promoRep?.rows ?? []}
                columns={[
                  { title: '促销活动 / 代金券名称', dataIndex: 'promotionName' },
                  {
                    title: '营销类型',
                    dataIndex: 'sourceType',
                    width: 110,
                    render: (t: string) =>
                      t === 'coupon' ? (
                        <Tag color="purple">代金券核销</Tag>
                      ) : (
                        <Tag color="volcano">自动促销活动</Tag>
                      ),
                  },
                  { title: '参与订单数', dataIndex: 'orderCount', width: 100 },
                  {
                    title: '带动订单销售额',
                    dataIndex: 'drivenSalesFen',
                    width: 130,
                    render: (v: number) => <strong>¥{fenToYuanString(v)}</strong>,
                  },
                  {
                    title: '优惠让利金额',
                    dataIndex: 'discountAmountFen',
                    width: 120,
                    render: (v: number) => (
                      <Typography.Text type="danger">¥{fenToYuanString(v)}</Typography.Text>
                    ),
                  },
                  {
                    title: '优惠费效比',
                    dataIndex: 'discountRateBp',
                    width: 100,
                    render: (v: number) => <Tag>{bpToPercentString(v)}</Tag>,
                  },
                ]}
              />
            </Col>
            <Col xs={24} lg={9}>
              <Card size="small" title="各促销活动带动销售额排行">
                <HorizontalRankBars
                  items={(promoRep?.rows ?? []).map((p) => ({
                    key: p.key,
                    label: p.promotionName,
                    rawValue: p.drivenSalesFen,
                    valueText: `带动 ¥${fenToYuanString(p.drivenSalesFen)}`,
                  }))}
                />
              </Card>
            </Col>
          </Row>
        )}

        {/* ==================== 13. 操作日志查询 ==================== */}
        {activeTab === 'audit_log' && <AuditLogsPage />}
      </Card>
    </div>
  );
};
