/**
 * 第 8 阶段：零外部依赖、高对比度响应式 SVG 商业图表组件套件与通用多维筛选工具栏
 *
 * 包含：
 * 1. SalesAreaTrendChart   近 7/30 天销售额 & 毛利双折线面积趋势图（带悬停聚焦浮层）
 * 2. DonutShareChart       支付方式 / 分类占比 / 退货原因 / 会员消费占比环形饼图
 * 3. HourlyBarChart        0~23 时 24 小时时段销售柱状图
 * 4. HorizontalRankBars    畅销商品 / 收银员业绩 / 促销效果横向对比条形图
 * 5. ReportFilterToolbar   统一日期快捷切换（今天/昨天/本周/本月/近7天/近30天/自定义）+ 收银机 + 收银员 + 分类 + 导出 Excel + 打印
 */

import React, { useState } from 'react';
import { Button, DatePicker, Empty, Radio, Select, Space, Tag, Typography, message } from 'antd';
import {
  DownloadOutlined,
  PrinterOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { fenToYuanString } from '@shared/money';
import { bpToPercentString } from '@shared/pricing/report-calc';
import type { CategoryNodeDTO } from '@shared/types/product';
import type {
  ExportableReportKind,
  HourlySalesPointDTO,
  ReportFilterOptionsDTO,
  TrendPointDTO,
} from '@shared/types/report';
import { invokeIpc, showAppError } from '../api/ipc-client';
import { useHasPermission } from './PermissionGuard';

const CHART_PALETTE = [
  '#1677ff',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#84cc16',
];

// ==================== 1. 双曲线面积趋势图 ====================

export const SalesAreaTrendChart: React.FC<{
  data: readonly TrendPointDTO[];
  showProfit: boolean;
  height?: number;
}> = ({ data, showProfit, height = 250 }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (data.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前区间暂无趋势数据" />;
  }

  const width = 760;
  const padLeft = 64;
  const padRight = 22;
  const padTop = 22;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxVal = Math.max(
    100,
    ...data.map((d) =>
      Math.max(
        d.netSalesAmountFen,
        d.salesAmountFen,
        showProfit ? Math.max(0, d.grossProfitFen ?? 0) : 0,
      ),
    ),
  );

  const xOf = (idx: number): number =>
    data.length <= 1 ? padLeft + plotW / 2 : padLeft + (idx * plotW) / (data.length - 1);
  const yOf = (valFen: number): number => {
    const clamped = Math.max(0, valFen);
    return padTop + plotH - (clamped / maxVal) * plotH;
  };

  const netPoints = data.map((d, i) => `${xOf(i)},${yOf(d.netSalesAmountFen)}`).join(' ');
  const areaPath =
    data.length === 1
      ? ''
      : `M ${xOf(0)},${padTop + plotH} L ${data
          .map((d, i) => `${xOf(i)},${yOf(d.netSalesAmountFen)}`)
          .join(' L ')} L ${xOf(data.length - 1)},${padTop + plotH} Z`;

  const profitPoints = showProfit
    ? data.map((d, i) => `${xOf(i)},${yOf(d.grossProfitFen ?? 0)}`).join(' ')
    : '';

  const yTicks = [0, Math.round(maxVal / 2), maxVal];
  const stepLabel = Math.max(1, Math.ceil(data.length / 8));
  const activePoint = hoverIdx !== null ? data[hoverIdx] : null;

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          minHeight: 26,
          marginBottom: 4,
          fontSize: 12,
        }}
      >
        <Space size={14}>
          <span>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: 2,
                background: '#1677ff',
                marginRight: 5,
              }}
            />
            净销售额
          </span>
          {showProfit && (
            <span>
              <span
                style={{
                  display: 'inline-block',
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  background: '#10b981',
                  marginRight: 5,
                }}
              />
              净毛利额
            </span>
          )}
        </Space>
        {activePoint ? (
          <Tag color="blue" style={{ margin: 0 }}>
            {activePoint.bizDate}：订单 {activePoint.orderCount} 笔 · 净销售 ¥
            {fenToYuanString(activePoint.netSalesAmountFen)}
            {showProfit && activePoint.grossProfitFen !== null
              ? ` · 毛利 ¥${fenToYuanString(activePoint.grossProfitFen)}`
              : ''}
          </Tag>
        ) : (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            鼠标移入数据点查看单日明细
          </Typography.Text>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}
      >
        <defs>
          <linearGradient id="posTrendGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1677ff" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#1677ff" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {yTicks.map((t, idx) => {
          const y = yOf(t);
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="#e5e7eb"
                strokeDasharray="3 3"
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                fontSize={11}
                fill="#64748b"
              >
                ¥{Math.round(t / 100)}
              </text>
            </g>
          );
        })}

        {areaPath && <path d={areaPath} fill="url(#posTrendGrad)" />}

        {data.length > 1 && (
          <polyline
            fill="none"
            stroke="#1677ff"
            strokeWidth={2.5}
            points={netPoints}
          />
        )}

        {showProfit && data.length > 1 && (
          <polyline
            fill="none"
            stroke="#10b981"
            strokeWidth={2}
            strokeDasharray="5 3"
            points={profitPoints}
          />
        )}

        {data.map((d, i) => {
          const cx = xOf(i);
          const cy = yOf(d.netSalesAmountFen);
          const isHover = hoverIdx === i;
          return (
            <g
              key={d.bizDate}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              style={{ cursor: 'pointer' }}
            >
              {isHover && (
                <line
                  x1={cx}
                  y1={padTop}
                  x2={cx}
                  y2={padTop + plotH}
                  stroke="#93c5fd"
                  strokeWidth={1.5}
                />
              )}
              <circle
                cx={cx}
                cy={cy}
                r={isHover ? 5.5 : 3.5}
                fill={isHover ? '#1d4ed8' : '#ffffff'}
                stroke="#1677ff"
                strokeWidth={2}
              />
              {showProfit && (
                <circle
                  cx={cx}
                  cy={yOf(d.grossProfitFen ?? 0)}
                  r={isHover ? 4.5 : 2.8}
                  fill="#10b981"
                />
              )}
              {(i % stepLabel === 0 || i === data.length - 1) && (
                <text
                  x={cx}
                  y={height - 10}
                  textAnchor="middle"
                  fontSize={11}
                  fill="#64748b"
                >
                  {d.bizDate.slice(5)}
                </text>
              )}
              <rect
                x={cx - Math.max(8, plotW / (data.length * 2))}
                y={padTop}
                width={Math.max(16, plotW / data.length)}
                height={plotH}
                fill="transparent"
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
};

// ==================== 2. 环形占比饼图 ====================

export interface DonutSliceItem {
  key: string;
  label: string;
  amountFen: number;
  shareBp: number;
}

export const DonutShareChart: React.FC<{
  items: readonly DonutSliceItem[];
  centerTitle?: string;
}> = ({ items, centerTitle = '结构占比' }) => {
  const positive = items.filter((i) => i.amountFen > 0);
  if (positive.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无结构分布数据" />;
  }

  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const computedSlices = positive.reduce<
    Array<{ key: string; dashLen: number; dashOffset: number; color: string; nextAcc: number }>
  >((acc, item, idx) => {
    const prevEnd = acc.length > 0 ? acc[acc.length - 1]!.nextAcc : 0;
    const ratio = Math.min(1, Math.max(0, item.shareBp / 10000));
    const dashLen = ratio * circumference;
    acc.push({
      key: item.key,
      dashLen,
      dashOffset: -prevEnd,
      color: CHART_PALETTE[idx % CHART_PALETTE.length]!,
      nextAcc: prevEnd + dashLen,
    });
    return acc;
  }, []);

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
      <svg width={164} height={164} viewBox="0 0 164 164" style={{ flexShrink: 0 }}>
        <circle cx={82} cy={82} r={radius} fill="none" stroke="#f1f5f9" strokeWidth={24} />
        {computedSlices.map((sl) => (
          <circle
            key={sl.key}
            cx={82}
            cy={82}
            r={radius}
            fill="none"
            stroke={sl.color}
            strokeWidth={24}
            strokeDasharray={`${sl.dashLen} ${circumference}`}
            strokeDashoffset={sl.dashOffset}
            transform="rotate(-90 82 82)"
          />
        ))}
        <text x={82} y={79} textAnchor="middle" fontSize={12} fill="#64748b">
          {centerTitle}
        </text>
        <text x={82} y={97} textAnchor="middle" fontSize={13} fontWeight={700} fill="#0f172a">
          {positive.length} 项
        </text>
      </svg>

      <div style={{ flex: 1, minWidth: 180 }}>
        {positive.slice(0, 7).map((item, idx) => {
          const color = CHART_PALETTE[idx % CHART_PALETTE.length]!;
          return (
            <div
              key={item.key}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '3px 0',
                fontSize: 13,
              }}
            >
              <Space size={6}>
                <span
                  style={{
                    display: 'inline-block',
                    width: 10,
                    height: 10,
                    borderRadius: '50%',
                    background: color,
                  }}
                />
                <Typography.Text ellipsis style={{ maxWidth: 115 }}>
                  {item.label}
                </Typography.Text>
              </Space>
              <Space size={8}>
                <Typography.Text strong>¥{fenToYuanString(item.amountFen)}</Typography.Text>
                <Tag style={{ margin: 0, minWidth: 58, textAlign: 'center' }}>
                  {bpToPercentString(item.shareBp)}
                </Tag>
              </Space>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ==================== 3. 24 小时时段销售柱状图 ====================

export const HourlyBarChart: React.FC<{
  data: readonly HourlySalesPointDTO[];
  height?: number;
}> = ({ data, height = 210 }) => {
  const [hoverHour, setHoverHour] = useState<number | null>(null);
  const maxFen = Math.max(100, ...data.map((d) => d.salesAmountFen));

  const width = 760;
  const padLeft = 52;
  const padRight = 14;
  const padTop = 20;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const barStep = plotW / 24;
  const barW = Math.max(8, barStep * 0.62);

  const active = hoverHour !== null ? data.find((d) => d.hour === hoverHour) : null;

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          minHeight: 24,
          marginBottom: 4,
          fontSize: 12,
        }}
      >
        <Typography.Text type="secondary">00:00 ~ 23:59 各小时段客流与营业额分布</Typography.Text>
        {active && (
          <Tag color="geekblue" style={{ margin: 0 }}>
            {String(active.hour).padStart(2, '0')}:00 时段：{active.orderCount} 单 · ¥
            {fenToYuanString(active.salesAmountFen)}
          </Tag>
        )}
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 'auto' }}>
        <line
          x1={padLeft}
          y1={padTop + plotH}
          x2={width - padRight}
          y2={padTop + plotH}
          stroke="#cbd5e1"
        />
        {data.map((d) => {
          const hPx = (d.salesAmountFen / maxFen) * plotH;
          const x = padLeft + d.hour * barStep + (barStep - barW) / 2;
          const y = padTop + plotH - hPx;
          const isHover = hoverHour === d.hour;
          return (
            <g
              key={d.hour}
              onMouseEnter={() => setHoverHour(d.hour)}
              onMouseLeave={() => setHoverHour(null)}
              style={{ cursor: 'pointer' }}
            >
              <rect
                x={x}
                y={Math.min(y, padTop + plotH - 2)}
                width={barW}
                height={Math.max(2, hPx)}
                rx={3}
                fill={isHover ? '#1d4ed8' : d.salesAmountFen > 0 ? '#3b82f6' : '#e2e8f0'}
              />
              {d.hour % 2 === 0 && (
                <text
                  x={x + barW / 2}
                  y={height - 10}
                  textAnchor="middle"
                  fontSize={11}
                  fill="#64748b"
                >
                  {String(d.hour).padStart(2, '0')}时
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

// ==================== 4. 横向排行对比条形图 ====================

export const HorizontalRankBars: React.FC<{
  items: ReadonlyArray<{ key: string; label: string; valueText: string; rawValue: number }>;
}> = ({ items }) => {
  if (items.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无排行数据" />;
  }
  const maxVal = Math.max(1, ...items.map((i) => Math.max(0, i.rawValue)));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {items.slice(0, 10).map((it, idx) => {
        const pct = Math.min(100, Math.max(2, Math.round((Math.max(0, it.rawValue) * 100) / maxVal)));
        return (
          <div key={it.key}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 13,
                marginBottom: 2,
              }}
            >
              <span>
                <Tag
                  color={idx < 3 ? 'volcano' : 'default'}
                  style={{ marginRight: 6, minWidth: 24, textAlign: 'center' }}
                >
                  {idx + 1}
                </Tag>
                <Typography.Text strong={idx < 3}>{it.label}</Typography.Text>
              </span>
              <Typography.Text strong>{it.valueText}</Typography.Text>
            </div>
            <div
              style={{
                height: 8,
                background: '#f1f5f9',
                borderRadius: 4,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${pct}%`,
                  height: '100%',
                  background: idx < 3 ? '#f97316' : '#3b82f6',
                  borderRadius: 4,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

// ==================== 5. 通用多维报表筛选与导出/打印工具栏 ====================

export type QuickDatePreset = 'today' | 'yesterday' | 'week' | 'month' | '7d' | '30d' | 'custom';

export function resolvePresetDates(preset: QuickDatePreset): [string, string] {
  const now = dayjs();
  const fmt = (d: dayjs.Dayjs): string => d.format('YYYY-MM-DD');
  switch (preset) {
    case 'today':
      return [fmt(now), fmt(now)];
    case 'yesterday': {
      const y = now.subtract(1, 'day');
      return [fmt(y), fmt(y)];
    }
    case 'week': {
      const dayOfWeek = now.day(); // 0=周日, 1=周一
      const diffToMon = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
      return [fmt(now.subtract(diffToMon, 'day')), fmt(now)];
    }
    case 'month':
      return [fmt(now.startOf('month')), fmt(now)];
    case '7d':
      return [fmt(now.subtract(6, 'day')), fmt(now)];
    case '30d':
      return [fmt(now.subtract(29, 'day')), fmt(now)];
    default:
      return [fmt(now), fmt(now)];
  }
}

export function flattenCategoryOptions(
  nodes: readonly CategoryNodeDTO[],
  prefix = '',
): Array<{ value: number; label: string }> {
  const out: Array<{ value: number; label: string }> = [];
  for (const n of nodes) {
    const lbl = prefix ? `${prefix} / ${n.name}` : n.name;
    out.push({ value: n.id, label: lbl });
    if (n.children && n.children.length > 0) {
      out.push(...flattenCategoryOptions(n.children, lbl));
    }
  }
  return out;
}

export interface ReportFilterState {
  preset: QuickDatePreset;
  startDate: string;
  endDate: string;
  cashierId: number | null;
  terminalId: number | null;
  categoryId: number | null;
}

export const ReportFilterToolbar: React.FC<{
  filter: ReportFilterState;
  onChange: (next: ReportFilterState) => void;
  options: ReportFilterOptionsDTO;
  categoryOptions: ReadonlyArray<{ value: number; label: string }>;
  showCategory?: boolean;
  exportKind: ExportableReportKind;
  exportExtra?: {
    orderBy?: 'amount' | 'qty' | 'profit';
    topN?: number;
    slowMovingDays?: number;
    groupBy?: 'date' | 'product' | 'category';
    keyword?: string;
  };
  onRefresh: () => void;
}> = ({
  filter,
  onChange,
  options,
  categoryOptions,
  showCategory = true,
  exportKind,
  exportExtra,
  onRefresh,
}) => {
  const canExport = useHasPermission('report.export');
  const [exporting, setExporting] = useState(false);

  const handlePresetChange = (p: QuickDatePreset): void => {
    if (p === 'custom') {
      onChange({ ...filter, preset: 'custom' });
      return;
    }
    const [s, e] = resolvePresetDates(p);
    onChange({ ...filter, preset: p, startDate: s, endDate: e });
  };

  const handleExport = async (): Promise<void> => {
    setExporting(true);
    const res = await invokeIpc('report:exportExcel', {
      reportKind: exportKind,
      startDate: filter.startDate,
      endDate: filter.endDate,
      cashierId: filter.cashierId,
      terminalId: filter.terminalId,
      categoryId: filter.categoryId,
      orderBy: exportExtra?.orderBy ?? 'amount',
      topN: exportExtra?.topN ?? 50,
      slowMovingDays: exportExtra?.slowMovingDays ?? 30,
      groupBy: exportExtra?.groupBy ?? 'product',
      keyword: exportExtra?.keyword,
    });
    setExporting(false);
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    if (res.data.saved) {
      message.success(`报表已导出（共 ${res.data.exportedRows} 行）：${res.data.filePath}`);
    }
  };

  return (
    <div
      className="no-print"
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        marginBottom: 12,
      }}
    >
      <Space wrap size={8}>
        <Radio.Group
          size="small"
          value={filter.preset}
          onChange={(e) => handlePresetChange(e.target.value)}
        >
          <Radio.Button value="today">今天</Radio.Button>
          <Radio.Button value="yesterday">昨天</Radio.Button>
          <Radio.Button value="7d">近7天</Radio.Button>
          <Radio.Button value="week">本周</Radio.Button>
          <Radio.Button value="month">本月</Radio.Button>
          <Radio.Button value="30d">近30天</Radio.Button>
        </Radio.Group>

        <DatePicker.RangePicker
          size="small"
          allowClear={false}
          value={[dayjs(filter.startDate), dayjs(filter.endDate)]}
          onChange={(vals) => {
            if (vals && vals[0] && vals[1]) {
              onChange({
                ...filter,
                preset: 'custom',
                startDate: vals[0].format('YYYY-MM-DD'),
                endDate: vals[1].format('YYYY-MM-DD'),
              });
            }
          }}
        />

        <Select
          size="small"
          allowClear
          placeholder="全部收银机"
          style={{ width: 130 }}
          value={filter.terminalId ?? undefined}
          onChange={(v) => onChange({ ...filter, terminalId: v ?? null })}
          options={options.terminals.map((t) => ({ value: t.id, label: `${t.code}-${t.name}` }))}
        />

        <Select
          size="small"
          allowClear
          placeholder="全部收银员"
          style={{ width: 135 }}
          value={filter.cashierId ?? undefined}
          onChange={(v) => onChange({ ...filter, cashierId: v ?? null })}
          options={options.cashiers.map((c) => ({ value: c.id, label: `${c.name}(${c.code})` }))}
        />

        {showCategory && (
          <Select
            size="small"
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="全部分类"
            style={{ width: 165 }}
            value={filter.categoryId ?? undefined}
            onChange={(v) => onChange({ ...filter, categoryId: v ?? null })}
            options={[...categoryOptions]}
          />
        )}

        <Button size="small" icon={<ReloadOutlined />} onClick={onRefresh}>
          查询
        </Button>
      </Space>

      <Space size={8}>
        <Button
          size="small"
          type="primary"
          ghost
          icon={<DownloadOutlined />}
          loading={exporting}
          disabled={!canExport}
          onClick={() => void handleExport()}
        >
          导出 Excel
        </Button>
        <Button size="small" icon={<PrinterOutlined />} onClick={() => window.print()}>
          打印报表
        </Button>
      </Space>
    </div>
  );
};
