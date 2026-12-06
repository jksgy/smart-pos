/**
 * 第 7 阶段：后台促销营销引擎与预制代金券管理中心
 *
 * 包含三大核心功能模块：
 * 1. 促销活动管理：9 大活动类型可视化配置、阶梯规则、3 级分类/品牌/SKU 包含与排除范围、星期与每日时段、每单/每会员限购、一键复制与启停；
 * 2. 预制代金券管理：单张自定义券码创建、前缀批量发券（1~500 张）、核销订单追溯与一键作废；
 * 3. 促销沙盒试算器：模拟任意时间、会员身份与商品组合，实时预览纯函数计价引擎输出的每行分摊与总优惠。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  DatePicker,
  Descriptions,
  Divider,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  PlusOutlined,
  ReloadOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExperimentOutlined,
  GiftOutlined,
  TagOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { bpToFoldString, fenToYuanString, foldToBp, milliToQtyString, yuanToFen } from '@shared/money';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { MemberLevelDTO } from '@shared/types/member';
import type { CartLineInput, CartMemberSnapshot } from '@shared/types/pos';
import type { BrandDTO, CategoryNodeDTO, PosSkuHitDTO } from '@shared/types/product';
import {
  PROMOTION_STATUS_LABELS,
  PROMOTION_TYPE_LABELS,
  type ConflictResolutionMode,
  type CouponDTO,
  type CouponStatus,
  type PromotionDefDTO,
  type PromotionScopeType,
  type PromotionStackMode,
  type PromotionStatus,
  type PromotionTargetType,
  type PromotionType,
  type TimeRangeTuple,
} from '@shared/types/promotion';
import { formatDateTime } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import type { SavePromotionInput } from '@shared/validation/promotion-schemas';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';

const WEEKDAY_OPTIONS: Array<{ label: string; bit: number }> = [
  { label: '周一', bit: 1 },
  { label: '周二', bit: 2 },
  { label: '周三', bit: 4 },
  { label: '周四', bit: 8 },
  { label: '周五', bit: 16 },
  { label: '周六', bit: 32 },
  { label: '周日', bit: 64 },
];

function bitmaskToWeekdayBits(mask: number): number[] {
  return WEEKDAY_OPTIONS.filter((w) => (mask & w.bit) !== 0).map((w) => w.bit);
}

function weekdayBitsToMask(bits: readonly number[]): number {
  const sum = bits.reduce((acc, b) => acc | b, 0);
  return sum > 0 ? sum : 127;
}

/** 扁平化 3 级分类树供下拉选择 */
function flattenCategories(
  nodes: readonly CategoryNodeDTO[],
  prefix = '',
): Array<{ id: number; label: string }> {
  const res: Array<{ id: number; label: string }> = [];
  for (const n of nodes) {
    const full = prefix ? `${prefix} / ${n.name}` : n.name;
    res.push({ id: n.id, label: full });
    if (n.children && n.children.length > 0) {
      res.push(...flattenCategories(n.children, full));
    }
  }
  return res;
}

/** 将促销规则翻译为简洁可读的中文摘要 */
function summarizePromoRules(promo: PromotionDefDTO): string {
  const r0 = promo.rules[0];
  if (!r0) return '-';
  switch (promo.type) {
    case 'special_price':
      return r0.specialPriceFen !== null ? `特价 ¥${fenToYuanString(r0.specialPriceFen)}` : '-';
    case 'item_discount':
      return r0.discountBp !== null ? `打 ${bpToFoldString(r0.discountBp)}` : '-';
    case 'member_price':
      if (r0.specialPriceFen !== null) return `会员专享 ¥${fenToYuanString(r0.specialPriceFen)}`;
      if (r0.discountBp !== null) return `会员专享 ${bpToFoldString(r0.discountBp)}`;
      return '-';
    case 'full_reduce':
      return promo.rules
        .map((r) => {
          const th = fenToYuanString(r.thresholdAmountFen ?? 0);
          const dc = fenToYuanString(r.discountAmountFen ?? 0);
          return r.repeatable ? `每满¥${th}减¥${dc}` : `满¥${th}减¥${dc}`;
        })
        .join('；');
    case 'full_discount':
      return promo.rules
        .map((r) => {
          const condParts: string[] = [];
          if (r.thresholdAmountFen !== null) condParts.push(`满¥${fenToYuanString(r.thresholdAmountFen)}`);
          if (r.thresholdQtyMilli !== null) {
            condParts.push(`满${milliToQtyString(r.thresholdQtyMilli)}件`);
          }
          const fold = r.discountBp !== null ? bpToFoldString(r.discountBp) : '-';
          return `${condParts.join('且')}打${fold}`;
        })
        .join('；');
    case 'nth_discount': {
      const nth = Math.max(2, Math.round((r0.thresholdQtyMilli ?? 2000) / 1000));
      const benefit =
        r0.specialPriceFen !== null
          ? `¥${fenToYuanString(r0.specialPriceFen)}`
          : r0.discountBp !== null
            ? bpToFoldString(r0.discountBp)
            : '-';
      return `第${nth}件 ${benefit}${r0.repeatable ? ' (可循环)' : ''}`;
    }
    case 'buy_gift': {
      const buyN = Math.max(1, Math.round((r0.thresholdQtyMilli ?? 1000) / 1000));
      const giftM = Math.max(1, Math.round((r0.giftQtyMilli ?? 1000) / 1000));
      const target = r0.giftSkuId ? `赠「${r0.giftSkuName || `#${r0.giftSkuId}`}」` : '送同款';
      return `买${buyN}送${giftM} (${target}${r0.repeatable ? '·多买多送' : ''})`;
    }
    case 'bundle_price':
      return `组合一口价 ¥${fenToYuanString(r0.specialPriceFen ?? 0)}${r0.repeatable ? ' (可多套)' : ''}`;
    case 'n_for_price': {
      const pickM = Math.max(1, Math.round((r0.thresholdQtyMilli ?? 3000) / 1000));
      return `¥${fenToYuanString(r0.specialPriceFen ?? 0)} 任选 ${pickM} 件`;
    }
    default:
      return '-';
  }
}

interface EditableRuleRow {
  key: string;
  thresholdYuan: string;
  thresholdPieces: number | null;
  discountYuan: string;
  foldValue: string;
  specialYuan: string;
  giftSkuId: number | null;
  giftSkuLabel: string;
  giftPieces: number;
  repeatable: boolean;
  maxRepeats: number | null;
}

interface EditableScopeRow {
  key: string;
  scopeType: PromotionScopeType;
  refId: number | null;
  refLabel: string;
  groupKey: string;
  qtyPieces: number;
}

interface EditorDrawerProps {
  open: boolean;
  editing: PromotionDefDTO | null;
  categories: ReadonlyArray<{ id: number; label: string }>;
  brands: readonly BrandDTO[];
  levels: readonly MemberLevelDTO[];
  onClose: () => void;
  onSaved: () => void;
}

/** 独立子组件：利用外层 open 控制按需挂载，初始化状态零副作用 */
const PromotionEditorDrawerInner: React.FC<Omit<EditorDrawerProps, 'open'>> = ({
  editing,
  categories,
  brands,
  levels,
  onClose,
  onSaved,
}) => {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(() => editing?.name ?? '');
  const [promoType, setPromoType] = useState<PromotionType>(() => editing?.type ?? 'full_reduce');
  const [status, setStatus] = useState<PromotionStatus>(() => editing?.status ?? 'active');
  const [priority, setPriority] = useState<number>(() => editing?.priority ?? 100);
  const [stackMode, setStackMode] = useState<PromotionStackMode>(
    () => editing?.stackMode ?? 'exclusive',
  );
  const [targetType, setTargetType] = useState<PromotionTargetType>(
    () => editing?.targetType ?? 'all',
  );
  const [targetLevelIds, setTargetLevelIds] = useState<number[]>(
    () => editing?.targetLevelIds ?? [],
  );
  const [dateRange, setDateRange] = useState<[dayjs.Dayjs | null, dayjs.Dayjs | null]>(() => [
    editing?.startAt ? dayjs(editing.startAt) : null,
    editing?.endAt ? dayjs(editing.endAt) : null,
  ]);
  const [weekdayBits, setWeekdayBits] = useState<number[]>(() =>
    bitmaskToWeekdayBits(editing?.weekdays ?? 127),
  );
  const [timeRanges, setTimeRanges] = useState<TimeRangeTuple[]>(() => editing?.timeRanges ?? []);
  const [limitPerOrderPieces, setLimitPerOrderPieces] = useState<number | null>(() =>
    editing?.limitPerOrderMilli ? Math.round(editing.limitPerOrderMilli / 1000) : null,
  );
  const [limitPerMemberPieces, setLimitPerMemberPieces] = useState<number | null>(() =>
    editing?.limitPerMemberMilli ? Math.round(editing.limitPerMemberMilli / 1000) : null,
  );
  const [printName, setPrintName] = useState(() => editing?.printName ?? '');
  const [remark, setRemark] = useState(() => editing?.remark ?? '');

  const [rules, setRules] = useState<EditableRuleRow[]>(() => {
    if (editing && editing.rules.length > 0) {
      return editing.rules.map((r, idx) => ({
        key: `R_${idx}`,
        thresholdYuan: r.thresholdAmountFen !== null ? fenToYuanString(r.thresholdAmountFen) : '100.00',
        thresholdPieces: r.thresholdQtyMilli !== null ? Math.round(r.thresholdQtyMilli / 1000) : 2,
        discountYuan: r.discountAmountFen !== null ? fenToYuanString(r.discountAmountFen) : '10.00',
        foldValue:
          r.discountBp !== null ? String(r.discountBp / 1000) : '8.5',
        specialYuan: r.specialPriceFen !== null ? fenToYuanString(r.specialPriceFen) : '9.90',
        giftSkuId: r.giftSkuId,
        giftSkuLabel: r.giftSkuName ?? '',
        giftPieces: r.giftQtyMilli !== null ? Math.round(r.giftQtyMilli / 1000) : 1,
        repeatable: r.repeatable,
        maxRepeats: r.extra?.maxRepeats ?? null,
      }));
    }
    return [
      {
        key: 'R_0',
        thresholdYuan: '100.00',
        thresholdPieces: 2,
        discountYuan: '15.00',
        foldValue: '8.5',
        specialYuan: '9.90',
        giftSkuId: null,
        giftSkuLabel: '',
        giftPieces: 1,
        repeatable: false,
        maxRepeats: null,
      },
    ];
  });

  const [scopes, setScopes] = useState<EditableScopeRow[]>(() => {
    if (editing && editing.scopes.length > 0) {
      return editing.scopes.map((s, idx) => ({
        key: `S_${idx}`,
        scopeType: s.scopeType,
        refId: s.refId,
        refLabel: s.refName ?? '',
        groupKey: s.groupKey ?? 'A',
        qtyPieces: s.qtyMilli ? Math.round(s.qtyMilli / 1000) : 1,
      }));
    }
    return [
      {
        key: 'S_0',
        scopeType: 'all',
        refId: null,
        refLabel: '全场商品',
        groupKey: 'A',
        qtyPieces: 1,
      },
    ];
  });

  // 商品 SKU 快速搜索候选
  const [skuSearchResults, setSkuSearchResults] = useState<PosSkuHitDTO[]>([]);

  const handleSearchSku = useCallback((kw: string) => {
    const trimmed = kw.trim();
    if (!trimmed) {
      setSkuSearchResults([]);
      return;
    }
    void invokeIpc('product:fastSearch', { keyword: trimmed, limit: 20 }).then((res) => {
      if (res.ok) {
        setSkuSearchResults(res.data.items);
      }
    });
  }, []);

  const updateRule = (idx: number, patch: Partial<EditableRuleRow>): void => {
    setRules((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const updateScope = (idx: number, patch: Partial<EditableScopeRow>): void => {
    setScopes((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const handleSubmit = async (): Promise<void> => {
    if (!name.trim()) {
      message.warning('请填写促销活动名称');
      return;
    }

    let builtRules: SavePromotionInput['rules'];
    try {
      builtRules = rules.map((r, idx) => {
        let thresholdAmountFen: number | null = null;
        let thresholdQtyMilli: number | null = null;
        let discountAmountFen: number | null = null;
        let discountBp: number | null = null;
        let specialPriceFen: number | null = null;
        let giftSkuId: number | null = null;
        let giftQtyMilli: number | null = null;

        if (promoType === 'special_price') {
          specialPriceFen = yuanToFen(r.specialYuan);
        } else if (promoType === 'item_discount') {
          discountBp = foldToBp(r.foldValue);
        } else if (promoType === 'member_price') {
          if (r.specialYuan.trim() !== '') {
            specialPriceFen = yuanToFen(r.specialYuan);
          } else {
            discountBp = foldToBp(r.foldValue);
          }
        } else if (promoType === 'full_reduce') {
          thresholdAmountFen = yuanToFen(r.thresholdYuan);
          discountAmountFen = yuanToFen(r.discountYuan);
        } else if (promoType === 'full_discount') {
          if (r.thresholdYuan.trim() !== '' && Number(r.thresholdYuan) > 0) {
            thresholdAmountFen = yuanToFen(r.thresholdYuan);
          }
          if (r.thresholdPieces && r.thresholdPieces > 0) {
            thresholdQtyMilli = r.thresholdPieces * 1000;
          }
          discountBp = foldToBp(r.foldValue);
        } else if (promoType === 'nth_discount') {
          thresholdQtyMilli = Math.max(2, r.thresholdPieces ?? 2) * 1000;
          if (r.foldValue.trim() !== '') {
            discountBp = foldToBp(r.foldValue);
          } else {
            specialPriceFen = yuanToFen(r.specialYuan);
          }
        } else if (promoType === 'buy_gift') {
          thresholdQtyMilli = Math.max(1, r.thresholdPieces ?? 2) * 1000;
          giftSkuId = r.giftSkuId;
          giftQtyMilli = Math.max(1, r.giftPieces) * 1000;
        } else if (promoType === 'bundle_price') {
          specialPriceFen = yuanToFen(r.specialYuan);
        } else if (promoType === 'n_for_price') {
          thresholdQtyMilli = Math.max(1, r.thresholdPieces ?? 3) * 1000;
          specialPriceFen = yuanToFen(r.specialYuan);
        }

        return {
          tier: idx + 1,
          thresholdAmountFen,
          thresholdQtyMilli,
          discountAmountFen,
          discountBp,
          specialPriceFen,
          giftSkuId,
          giftQtyMilli,
          repeatable: r.repeatable,
          extra: r.maxRepeats ? { maxRepeats: r.maxRepeats } : null,
        };
      });
    } catch (err) {
      message.error(err instanceof Error ? err.message : '优惠金额或折扣格式不正确');
      return;
    }

    for (const s of scopes) {
      if (s.scopeType !== 'all' && !s.refId) {
        message.warning('请为每条非“全场商品”的适用范围选择具体的分类、品牌或商品');
        return;
      }
    }

    const payload: SavePromotionInput = {
      id: editing?.id,
      name: name.trim(),
      type: promoType,
      status,
      priority,
      stackMode,
      targetType,
      targetLevelIds: targetType === 'levels' ? targetLevelIds : [],
      startAt: dateRange[0] ? dateRange[0].valueOf() : null,
      endAt: dateRange[1] ? dateRange[1].valueOf() : null,
      weekdays: weekdayBitsToMask(weekdayBits),
      timeRanges,
      limitPerOrderMilli: limitPerOrderPieces ? limitPerOrderPieces * 1000 : null,
      limitPerMemberMilli: limitPerMemberPieces ? limitPerMemberPieces * 1000 : null,
      printName: printName.trim() || name.trim(),
      remark: remark.trim(),
      rules: builtRules,
      scopes: scopes.map((s) => ({
        scopeType: s.scopeType,
        refId: s.scopeType === 'all' ? null : s.refId,
        groupKey: promoType === 'bundle_price' ? s.groupKey.trim() || 'A' : null,
        qtyMilli: promoType === 'bundle_price' ? Math.max(1, s.qtyPieces) * 1000 : null,
      })),
    };

    setSaving(true);
    const res = await invokeIpc('promotion:save', payload);
    setSaving(false);
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    message.success(editing ? '促销活动已更新' : '促销活动已创建');
    onSaved();
  };

  const allowMultiTier = promoType === 'full_reduce' || promoType === 'full_discount';

  return (
    <Drawer
      open
      width={780}
      title={editing ? `编辑促销活动：${editing.name}` : '新建促销活动'}
      onClose={onClose}
      extra={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={saving} onClick={() => void handleSubmit()}>
            保存促销活动
          </Button>
        </Space>
      }
    >
      <Form layout="vertical">
        <Divider orientation="left" style={{ marginTop: 0 }}>
          1. 基础信息与优先级
        </Divider>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item label="活动名称" required>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：周末饮品第二件半价 / 晚间烘焙5折清货"
                maxLength={60}
              />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item label="活动状态">
              <Select
                value={status}
                onChange={(v) => setStatus(v)}
                options={[
                  { value: 'active', label: '进行中 (立即生效)' },
                  { value: 'draft', label: '草稿' },
                  { value: 'paused', label: '已暂停' },
                  { value: 'ended', label: '已结束' },
                ]}
              />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item label="小票打印简称">
              <Input
                value={printName}
                onChange={(e) => setPrintName(e.target.value)}
                placeholder="留空同活动名"
                maxLength={30}
              />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={12}>
          <Col span={10}>
            <Form.Item label="促销类型" required>
              <Select
                value={promoType}
                onChange={(v) => {
                  setPromoType(v);
                  if (v !== 'full_reduce' && v !== 'full_discount' && rules.length > 1) {
                    setRules((prev) => [prev[0]!]);
                  }
                }}
                options={Object.entries(PROMOTION_TYPE_LABELS).map(([k, lbl]) => ({
                  value: k,
                  label: lbl,
                }))}
              />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item label="叠加规则">
              <Radio.Group value={stackMode} onChange={(e) => setStackMode(e.target.value)}>
                <Radio.Button value="exclusive">同层互斥</Radio.Button>
                <Radio.Button value="stackable">可折上叠加</Radio.Button>
              </Radio.Group>
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item label="优先级(越小越优先)">
              <InputNumber
                min={1}
                max={9999}
                style={{ width: '100%' }}
                value={priority}
                onChange={(v) => setPriority(v ?? 100)}
              />
            </Form.Item>
          </Col>
        </Row>

        <Divider orientation="left">2. 优惠力度与阶梯规则</Divider>
        <Space direction="vertical" style={{ width: '100%' }} size={8}>
          {rules.map((r, idx) => (
            <Card key={r.key} size="small" style={{ background: '#fafafa' }}>
              <Space wrap align="center">
                <Tag color="blue">规则 {idx + 1}</Tag>

                {promoType === 'special_price' && (
                  <>
                    <span>活动特价单价(元)：</span>
                    <Input
                      style={{ width: 110 }}
                      value={r.specialYuan}
                      onChange={(e) => updateRule(idx, { specialYuan: e.target.value })}
                    />
                  </>
                )}

                {promoType === 'item_discount' && (
                  <>
                    <span>折扣(如 8.5 表示 8.5折，5 表示半价)：</span>
                    <Input
                      style={{ width: 100 }}
                      value={r.foldValue}
                      onChange={(e) => updateRule(idx, { foldValue: e.target.value })}
                    />
                  </>
                )}

                {promoType === 'member_price' && (
                  <>
                    <span>会员专享一口价(元，留空则用折扣)：</span>
                    <Input
                      style={{ width: 100 }}
                      value={r.specialYuan}
                      placeholder="如 8.80"
                      onChange={(e) => updateRule(idx, { specialYuan: e.target.value })}
                    />
                    <span>或专享折：</span>
                    <Input
                      style={{ width: 85 }}
                      value={r.foldValue}
                      placeholder="如 8.8"
                      onChange={(e) => updateRule(idx, { foldValue: e.target.value })}
                    />
                  </>
                )}

                {promoType === 'full_reduce' && (
                  <>
                    <span>满(元)：</span>
                    <Input
                      style={{ width: 95 }}
                      value={r.thresholdYuan}
                      onChange={(e) => updateRule(idx, { thresholdYuan: e.target.value })}
                    />
                    <span>立减(元)：</span>
                    <Input
                      style={{ width: 95 }}
                      value={r.discountYuan}
                      onChange={(e) => updateRule(idx, { discountYuan: e.target.value })}
                    />
                    <Checkbox
                      checked={r.repeatable}
                      onChange={(e) => updateRule(idx, { repeatable: e.target.checked })}
                    >
                      每满立减
                    </Checkbox>
                    {r.repeatable && (
                      <>
                        <span>封顶次数：</span>
                        <InputNumber
                          min={1}
                          max={999}
                          placeholder="不限"
                          style={{ width: 80 }}
                          value={r.maxRepeats}
                          onChange={(v) => updateRule(idx, { maxRepeats: v ?? null })}
                        />
                      </>
                    )}
                  </>
                )}

                {promoType === 'full_discount' && (
                  <>
                    <span>满金额(元，可选)：</span>
                    <Input
                      style={{ width: 90 }}
                      value={r.thresholdYuan}
                      placeholder="0为不限"
                      onChange={(e) => updateRule(idx, { thresholdYuan: e.target.value })}
                    />
                    <span>满件数(可选)：</span>
                    <InputNumber
                      min={1}
                      placeholder="不限"
                      style={{ width: 80 }}
                      value={r.thresholdPieces}
                      onChange={(v) => updateRule(idx, { thresholdPieces: v ?? null })}
                    />
                    <span>打几折：</span>
                    <Input
                      style={{ width: 85 }}
                      value={r.foldValue}
                      onChange={(e) => updateRule(idx, { foldValue: e.target.value })}
                    />
                  </>
                )}

                {promoType === 'nth_discount' && (
                  <>
                    <span>第</span>
                    <InputNumber
                      min={2}
                      max={20}
                      style={{ width: 70 }}
                      value={r.thresholdPieces ?? 2}
                      onChange={(v) => updateRule(idx, { thresholdPieces: v ?? 2 })}
                    />
                    <span>件打几折(如 5 表示半价，留空用一口价)：</span>
                    <Input
                      style={{ width: 80 }}
                      value={r.foldValue}
                      onChange={(e) => updateRule(idx, { foldValue: e.target.value })}
                    />
                    <span>或特价(元)：</span>
                    <Input
                      style={{ width: 80 }}
                      value={r.specialYuan}
                      onChange={(e) => updateRule(idx, { specialYuan: e.target.value })}
                    />
                    <Checkbox
                      checked={r.repeatable}
                      onChange={(e) => updateRule(idx, { repeatable: e.target.checked })}
                    >
                      多买循环享
                    </Checkbox>
                  </>
                )}

                {promoType === 'buy_gift' && (
                  <>
                    <span>买满(件)：</span>
                    <InputNumber
                      min={1}
                      style={{ width: 75 }}
                      value={r.thresholdPieces ?? 2}
                      onChange={(v) => updateRule(idx, { thresholdPieces: v ?? 2 })}
                    />
                    <span>送(件)：</span>
                    <InputNumber
                      min={1}
                      style={{ width: 75 }}
                      value={r.giftPieces}
                      onChange={(v) => updateRule(idx, { giftPieces: v ?? 1 })}
                    />
                    <span>赠品(留空=送同款)：</span>
                    <Select
                      allowClear
                      showSearch
                      filterOption={false}
                      style={{ width: 220 }}
                      placeholder="留空送同款，或搜商品名/条码"
                      value={r.giftSkuId ?? undefined}
                      onSearch={handleSearchSku}
                      onChange={(val, opt) => {
                        const lbl = !Array.isArray(opt) && opt ? String(opt.label ?? '') : '';
                        updateRule(idx, { giftSkuId: val ?? null, giftSkuLabel: lbl });
                      }}
                      options={[
                        ...(r.giftSkuId && r.giftSkuLabel
                          ? [{ value: r.giftSkuId, label: r.giftSkuLabel }]
                          : []),
                        ...skuSearchResults
                          .filter((hit) => hit.skuId !== r.giftSkuId)
                          .map((hit) => ({
                            value: hit.skuId,
                            label: `${hit.name} (${hit.primaryBarcode})`,
                          })),
                      ]}
                    />
                    <Checkbox
                      checked={r.repeatable}
                      onChange={(e) => updateRule(idx, { repeatable: e.target.checked })}
                    >
                      多买多送
                    </Checkbox>
                  </>
                )}

                {promoType === 'bundle_price' && (
                  <>
                    <span>成套组合一口价(元)：</span>
                    <Input
                      style={{ width: 105 }}
                      value={r.specialYuan}
                      onChange={(e) => updateRule(idx, { specialYuan: e.target.value })}
                    />
                    <Checkbox
                      checked={r.repeatable}
                      onChange={(e) => updateRule(idx, { repeatable: e.target.checked })}
                    >
                      支持多套循环结算
                    </Checkbox>
                  </>
                )}

                {promoType === 'n_for_price' && (
                  <>
                    <span>总价(元)：</span>
                    <Input
                      style={{ width: 95 }}
                      value={r.specialYuan}
                      onChange={(e) => updateRule(idx, { specialYuan: e.target.value })}
                    />
                    <span>任选(件)：</span>
                    <InputNumber
                      min={2}
                      style={{ width: 80 }}
                      value={r.thresholdPieces ?? 3}
                      onChange={(v) => updateRule(idx, { thresholdPieces: v ?? 3 })}
                    />
                    <Checkbox
                      checked={r.repeatable}
                      onChange={(e) => updateRule(idx, { repeatable: e.target.checked })}
                    >
                      可重复多组
                    </Checkbox>
                  </>
                )}

                {allowMultiTier && rules.length > 1 && (
                  <Button
                    type="text"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                  />
                )}
              </Space>
            </Card>
          ))}

          {allowMultiTier && (
            <Button
              type="dashed"
              icon={<PlusOutlined />}
              onClick={() =>
                setRules((prev) => [
                  ...prev,
                  {
                    key: `R_${prev.length}_${generateUuidV7().slice(-4)}`,
                    thresholdYuan: '200.00',
                    thresholdPieces: 3,
                    discountYuan: '30.00',
                    foldValue: '8',
                    specialYuan: '9.90',
                    giftSkuId: null,
                    giftSkuLabel: '',
                    giftPieces: 1,
                    repeatable: false,
                    maxRepeats: null,
                  },
                ])
              }
            >
              添加更高阶梯门槛（如满200减30）
            </Button>
          )}
        </Space>

        <Divider orientation="left">3. 适用商品范围（支持全场 / 3级分类 / 品牌 / 指定或排除商品）</Divider>
        {promoType === 'bundle_price' && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 8 }}
            message="捆绑一口价说明：请为每个必选组合分组设置分组标识（如 A 组 1 件 + B 组 1 件），顾客同时购买齐各组商品时自动触发组合一口价。"
          />
        )}
        <Space direction="vertical" style={{ width: '100%' }} size={8}>
          {scopes.map((sc, idx) => (
            <Space key={sc.key} wrap>
              <Select
                style={{ width: 155 }}
                value={sc.scopeType}
                onChange={(v) => updateScope(idx, { scopeType: v, refId: null, refLabel: '' })}
                options={[
                  { value: 'all', label: '全场所有商品' },
                  { value: 'category', label: '包含指定分类' },
                  { value: 'brand', label: '包含指定品牌' },
                  { value: 'sku', label: '包含指定单品SKU' },
                  { value: 'exclude_category', label: '排除指定分类' },
                  { value: 'exclude_brand', label: '排除指定品牌' },
                  { value: 'exclude_sku', label: '排除指定单品SKU' },
                ]}
              />

              {(sc.scopeType === 'category' || sc.scopeType === 'exclude_category') && (
                <Select
                  showSearch
                  optionFilterProp="label"
                  style={{ width: 260 }}
                  placeholder="选择分类（自动包含下级子分类）"
                  value={sc.refId ?? undefined}
                  onChange={(val) => updateScope(idx, { refId: val })}
                  options={categories.map((c) => ({ value: c.id, label: c.label }))}
                />
              )}

              {(sc.scopeType === 'brand' || sc.scopeType === 'exclude_brand') && (
                <Select
                  showSearch
                  optionFilterProp="label"
                  style={{ width: 240 }}
                  placeholder="选择品牌"
                  value={sc.refId ?? undefined}
                  onChange={(val) => updateScope(idx, { refId: val })}
                  options={brands.map((b) => ({ value: b.id, label: b.name }))}
                />
              )}

              {(sc.scopeType === 'sku' || sc.scopeType === 'exclude_sku') && (
                <Select
                  showSearch
                  filterOption={false}
                  style={{ width: 290 }}
                  placeholder="输入条码/拼音码/商品名搜索"
                  value={sc.refId ?? undefined}
                  onSearch={handleSearchSku}
                  onChange={(val, opt) => {
                    const lbl = !Array.isArray(opt) && opt ? String(opt.label ?? '') : '';
                    updateScope(idx, { refId: val, refLabel: lbl });
                  }}
                  options={[
                    ...(sc.refId && sc.refLabel
                      ? [{ value: sc.refId, label: sc.refLabel }]
                      : []),
                    ...skuSearchResults
                      .filter((hit) => hit.skuId !== sc.refId)
                      .map((hit) => ({
                        value: hit.skuId,
                        label: `${hit.name}${hit.specText ? `(${hit.specText})` : ''} [¥${fenToYuanString(hit.retailPrice)}]`,
                      })),
                  ]}
                />
              )}

              {promoType === 'bundle_price' &&
                !sc.scopeType.startsWith('exclude_') && (
                  <>
                    <Input
                      addonBefore="组号"
                      style={{ width: 105 }}
                      value={sc.groupKey}
                      onChange={(e) => updateScope(idx, { groupKey: e.target.value })}
                    />
                    <InputNumber
                      addonBefore="需买"
                      addonAfter="件"
                      min={1}
                      style={{ width: 125 }}
                      value={sc.qtyPieces}
                      onChange={(v) => updateScope(idx, { qtyPieces: v ?? 1 })}
                    />
                  </>
                )}

              {scopes.length > 1 && (
                <Button
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => setScopes((prev) => prev.filter((_, i) => i !== idx))}
                />
              )}
            </Space>
          ))}

          <Button
            type="dashed"
            icon={<PlusOutlined />}
            onClick={() =>
              setScopes((prev) => [
                ...prev,
                {
                  key: `S_${prev.length}_${generateUuidV7().slice(-4)}`,
                  scopeType: 'sku',
                  refId: null,
                  refLabel: '',
                  groupKey: prev.length === 1 ? 'B' : 'A',
                  qtyPieces: 1,
                },
              ])
            }
          >
            添加适用或排除范围条目
          </Button>
        </Space>

        <Divider orientation="left">4. 适用对象、限时时段与限购规则</Divider>
        <Row gutter={12}>
          <Col span={10}>
            <Form.Item label="适用顾客对象">
              <Select
                value={targetType}
                onChange={(v) => setTargetType(v)}
                options={[
                  { value: 'all', label: '所有顾客（含散客）' },
                  { value: 'member', label: '仅限注册会员' },
                  { value: 'levels', label: '仅限指定等级会员' },
                ]}
              />
            </Form.Item>
          </Col>
          {targetType === 'levels' && (
            <Col span={14}>
              <Form.Item label="指定允许参与的会员等级">
                <Select
                  mode="multiple"
                  placeholder="勾选会员等级"
                  value={targetLevelIds}
                  onChange={(vals) => setTargetLevelIds(vals)}
                  options={levels.map((lv) => ({ value: lv.id, label: lv.name }))}
                />
              </Form.Item>
            </Col>
          )}
        </Row>

        <Row gutter={12}>
          <Col span={14}>
            <Form.Item label="活动起止日期时间（留空代表长期有效）">
              <DatePicker.RangePicker
                showTime
                style={{ width: '100%' }}
                value={dateRange}
                onChange={(vals) => setDateRange([vals?.[0] ?? null, vals?.[1] ?? null])}
              />
            </Form.Item>
          </Col>
          <Col span={5}>
            <Form.Item label="每单限购(件)">
              <InputNumber
                min={1}
                placeholder="不限"
                style={{ width: '100%' }}
                value={limitPerOrderPieces}
                onChange={(v) => setLimitPerOrderPieces(v ?? null)}
              />
            </Form.Item>
          </Col>
          <Col span={5}>
            <Form.Item label="每会员限购(件)">
              <InputNumber
                min={1}
                placeholder="不限"
                style={{ width: '100%' }}
                value={limitPerMemberPieces}
                onChange={(v) => setLimitPerMemberPieces(v ?? null)}
              />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item label="生效星期（支持如“周三会员日”或“周末特惠”）">
          <Checkbox.Group
            value={weekdayBits}
            onChange={(vals) => setWeekdayBits(vals.map((v) => Number(v)))}
            options={WEEKDAY_OPTIONS.map((w) => ({ label: w.label, value: w.bit }))}
          />
        </Form.Item>

        <Form.Item label="每日限时时段（留空为全天生效；如晚间清货可设 20:00 ~ 23:59）">
          <Space direction="vertical">
            {timeRanges.map(([sTime, eTime], idx) => (
              <Space key={idx}>
                <Input
                  style={{ width: 95 }}
                  placeholder="20:00"
                  value={sTime}
                  onChange={(e) =>
                    setTimeRanges((prev) =>
                      prev.map((tr, i) => (i === idx ? [e.target.value, tr[1]] : tr)),
                    )
                  }
                />
                <span>至</span>
                <Input
                  style={{ width: 95 }}
                  placeholder="23:59"
                  value={eTime}
                  onChange={(e) =>
                    setTimeRanges((prev) =>
                      prev.map((tr, i) => (i === idx ? [tr[0], e.target.value] : tr)),
                    )
                  }
                />
                <Button
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => setTimeRanges((prev) => prev.filter((_, i) => i !== idx))}
                />
              </Space>
            ))}
            <Button
              size="small"
              type="dashed"
              icon={<PlusOutlined />}
              onClick={() => setTimeRanges((prev) => [...prev, ['20:00', '23:59']])}
            >
              添加每日生效时段
            </Button>
          </Space>
        </Form.Item>

        <Form.Item label="内部备注">
          <Input.TextArea
            rows={2}
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            maxLength={200}
          />
        </Form.Item>
      </Form>
    </Drawer>
  );
};

export const PromotionsPage: React.FC = () => {
  const canManagePromo = useHasPermission('promotion.manage');
  const canManageCoupon = useHasPermission('promotion.coupon.manage');

  const [conflictMode, setConflictMode] = useState<ConflictResolutionMode>('best_saving');
  const [promos, setPromos] = useState<PromotionDefDTO[]>([]);
  const [loadingPromos, setLoadingPromos] = useState(false);
  const [promoKeyword, setPromoKeyword] = useState('');
  const [promoTypeFilter, setPromoTypeFilter] = useState<PromotionType | undefined>(undefined);
  const [promoStatusFilter, setPromoStatusFilter] = useState<PromotionStatus | undefined>(
    undefined,
  );

  // 元数据（分类/品牌/会员等级）
  const [categories, setCategories] = useState<Array<{ id: number; label: string }>>([]);
  const [brands, setBrands] = useState<BrandDTO[]>([]);
  const [levels, setLevels] = useState<MemberLevelDTO[]>([]);

  // 编辑抽屉
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingPromo, setEditingPromo] = useState<PromotionDefDTO | null>(null);

  // 代金券状态
  const [coupons, setCoupons] = useState<CouponDTO[]>([]);
  const [couponTotal, setCouponTotal] = useState(0);
  const [couponPage, setCouponPage] = useState(1);
  const [couponKeyword, setCouponKeyword] = useState('');
  const [couponStatusFilter, setCouponStatusFilter] = useState<CouponStatus | undefined>(undefined);
  const [loadingCoupons, setLoadingCoupons] = useState(false);
  const [createCouponOpen, setCreateCouponOpen] = useState(false);
  const [creatingCoupon, setCreatingCoupon] = useState(false);
  const [cpMode, setCpMode] = useState<'batch' | 'single'>('batch');
  const [cpCustomCode, setCpCustomCode] = useState('');
  const [cpPrefix, setCpPrefix] = useState('CP');
  const [cpCount, setCpCount] = useState(10);
  const [cpFaceYuan, setCpFaceYuan] = useState('10.00');
  const [cpMinYuan, setCpMinYuan] = useState('100.00');
  const [cpDateRange, setCpDateRange] = useState<[dayjs.Dayjs | null, dayjs.Dayjs | null]>([
    null,
    null,
  ]);

  // 促销试算沙盒状态
  const [simLines, setSimLines] = useState<CartLineInput[]>([]);
  const [simSkuHits, setSimSkuHits] = useState<PosSkuHitDTO[]>([]);
  const [simLevelId, setSimLevelId] = useState<number | null>(null);
  const [simTime, setSimTime] = useState<dayjs.Dayjs>(() => dayjs());
  const [simCouponYuan, setSimCouponYuan] = useState<string>('0');

  const loadPromotions = useCallback(async () => {
    setLoadingPromos(true);
    const res = await invokeIpc('promotion:list', {
      keyword: promoKeyword || undefined,
      type: promoTypeFilter,
      status: promoStatusFilter,
    });
    setLoadingPromos(false);
    if (res.ok) {
      setPromos(res.data);
    } else {
      showAppError(res.error);
    }
  }, [promoKeyword, promoTypeFilter, promoStatusFilter]);

  const loadCoupons = useCallback(
    async (page = couponPage) => {
      setLoadingCoupons(true);
      const res = await invokeIpc('coupon:list', {
        keyword: couponKeyword || undefined,
        status: couponStatusFilter,
        page,
        pageSize: 50,
      });
      setLoadingCoupons(false);
      if (res.ok) {
        setCoupons(res.data.items);
        setCouponTotal(res.data.total);
      } else {
        showAppError(res.error);
      }
    },
    [couponKeyword, couponPage, couponStatusFilter],
  );

  useEffect(() => {
    let active = true;
    void invokeIpc('promotion:getConflictMode').then((r) => {
      if (active && r.ok) setConflictMode(r.data.mode);
    });
    void invokeIpc('category:tree').then((r) => {
      if (active && r.ok) setCategories(flattenCategories(r.data));
    });
    void invokeIpc('brand:list').then((r) => {
      if (active && r.ok) setBrands(r.data);
    });
    void invokeIpc('member:listLevels').then((r) => {
      if (active && r.ok) setLevels(r.data);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void invokeIpc('promotion:list', {
      keyword: promoKeyword || undefined,
      type: promoTypeFilter,
      status: promoStatusFilter,
    }).then((res) => {
      if (active && res.ok) setPromos(res.data);
    });
    return () => {
      active = false;
    };
  }, [promoKeyword, promoTypeFilter, promoStatusFilter]);

  useEffect(() => {
    let active = true;
    void invokeIpc('coupon:list', {
      keyword: couponKeyword || undefined,
      status: couponStatusFilter,
      page: couponPage,
      pageSize: 50,
    }).then((res) => {
      if (active && res.ok) {
        setCoupons(res.data.items);
        setCouponTotal(res.data.total);
      }
    });
    return () => {
      active = false;
    };
  }, [couponKeyword, couponStatusFilter, couponPage]);

  const handleToggleConflictMode = async (mode: ConflictResolutionMode): Promise<void> => {
    const res = await invokeIpc('promotion:setConflictMode', { mode });
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    setConflictMode(res.data.mode);
    message.success(
      mode === 'best_saving'
        ? '已设为：自动选择对顾客最优惠的互斥促销方案'
        : '已设为：严格按活动优先级数字顺序执行',
    );
  };

  const handleCreateCoupons = async (): Promise<void> => {
    let faceFen = 0;
    let minFen = 0;
    try {
      faceFen = yuanToFen(cpFaceYuan);
      minFen = cpMinYuan.trim() ? yuanToFen(cpMinYuan) : 0;
    } catch (err) {
      message.error(err instanceof Error ? err.message : '面额或门槛金额格式有误');
      return;
    }

    setCreatingCoupon(true);
    const res = await invokeIpc('coupon:create', {
      customCode: cpMode === 'single' ? cpCustomCode.trim() : undefined,
      prefix: cpPrefix.trim() || 'CP',
      count: cpMode === 'single' ? 1 : cpCount,
      faceAmountFen: faceFen,
      minAmountFen: minFen,
      validFrom: cpDateRange[0] ? cpDateRange[0].valueOf() : null,
      validTo: cpDateRange[1] ? cpDateRange[1].valueOf() : null,
    });
    setCreatingCoupon(false);
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    message.success(`成功创建 ${res.data.createdCount} 张代金券`);
    setCreateCouponOpen(false);
    setCpCustomCode('');
    void loadCoupons(1);
  };

  // 试算沙盒计算结果
  const simMember: CartMemberSnapshot | null = useMemo(() => {
    if (!simLevelId) return null;
    const lv = levels.find((l) => l.id === simLevelId);
    if (!lv) return null;
    return {
      id: 999999,
      cardNo: 'SIM001',
      phone: '13800000000',
      name: '模拟会员',
      levelId: lv.id,
      levelName: lv.name,
      discountBp: lv.discountBp,
      useMemberPrice: lv.useMemberPrice,
      points: 1000,
      totalBalanceFen: 0,
    };
  }, [levels, simLevelId]);

  const simResult = useMemo(() => {
    let cpFen = 0;
    try {
      cpFen = simCouponYuan.trim() ? Math.max(0, yuanToFen(simCouponYuan)) : 0;
    } catch {
      cpFen = 0;
    }
    const activePromos = promos.filter((p) => p.status === 'active');
    return calculateCart(
      simLines,
      simMember,
      { mode: 'none' },
      {
        roundingMode: 'none',
        promotions: activePromos,
        appliedCoupons:
          cpFen > 0
            ? [
                {
                  couponId: null,
                  code: 'SIM-CP',
                  name: `模拟代金券(¥${fenToYuanString(cpFen)})`,
                  faceAmountFen: cpFen,
                  minAmountFen: 0,
                  isManual: true,
                },
              ]
            : [],
        nowMs: simTime.valueOf(),
        conflictResolution: conflictMode,
      },
    );
  }, [conflictMode, promos, simCouponYuan, simLines, simMember, simTime]);

  const promoColumns: ColumnsType<PromotionDefDTO> = [
    {
      title: '优先级',
      dataIndex: 'priority',
      width: 78,
      render: (v: number) => <Tag>{v}</Tag>,
    },
    {
      title: '活动名称',
      dataIndex: 'name',
      width: 200,
      render: (v: string, r) => (
        <div>
          <Typography.Text strong>{v}</Typography.Text>
          {r.timeRanges.length > 0 && (
            <div>
              <Tag color="purple" style={{ marginTop: 2 }}>
                限时 {r.timeRanges.map((t) => `${t[0]}-${t[1]}`).join(', ')}
              </Tag>
            </div>
          )}
        </div>
      ),
    },
    {
      title: '类型',
      dataIndex: 'type',
      width: 150,
      render: (t: PromotionType) => <Tag color="geekblue">{PROMOTION_TYPE_LABELS[t]}</Tag>,
    },
    {
      title: '规则摘要',
      key: 'summary',
      render: (_, r) => <Typography.Text>{summarizePromoRules(r)}</Typography.Text>,
    },
    {
      title: '适用范围 & 对象',
      key: 'scope',
      width: 220,
      render: (_, r) => (
        <Space size={4} wrap>
          {r.scopes.slice(0, 3).map((s, idx) => (
            <Tag key={idx} color={s.scopeType.startsWith('exclude_') ? 'red' : 'default'}>
              {s.scopeType.startsWith('exclude_') ? `排除:${s.refName}` : s.refName || '全场'}
            </Tag>
          ))}
          {r.scopes.length > 3 && <Tag>+{r.scopes.length - 3}项</Tag>}
          <Tag color={r.targetType === 'all' ? 'cyan' : 'gold'}>
            {r.targetType === 'all'
              ? '全员'
              : r.targetType === 'member'
                ? '仅会员'
                : '指定等级'}
          </Tag>
        </Space>
      ),
    },
    {
      title: '叠加模式',
      dataIndex: 'stackMode',
      width: 105,
      render: (m: PromotionStackMode) =>
        m === 'stackable' ? (
          <Tag color="green">可叠加</Tag>
        ) : (
          <Tag color="orange">同层互斥</Tag>
        ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 120,
      render: (st: PromotionStatus, r) => (
        <Space size={6}>
          <Switch
            size="small"
            disabled={!canManagePromo}
            checked={st === 'active'}
            onChange={(checked) => {
              void invokeIpc('promotion:updateStatus', {
                id: r.id,
                status: checked ? 'active' : 'paused',
              }).then((res) => {
                if (res.ok) {
                  message.success(checked ? '已启用促销活动' : '已暂停促销活动');
                  void loadPromotions();
                } else {
                  showAppError(res.error);
                }
              });
            }}
          />
          <Tag
            color={
              st === 'active'
                ? 'success'
                : st === 'paused'
                  ? 'warning'
                  : st === 'ended'
                    ? 'default'
                    : 'processing'
            }
          >
            {PROMOTION_STATUS_LABELS[st]}
          </Tag>
        </Space>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 170,
      render: (_, r) => (
        <Space size={4}>
          <Button
            size="small"
            type="link"
            icon={<EditOutlined />}
            disabled={!canManagePromo}
            onClick={() => {
              setEditingPromo(r);
              setDrawerOpen(true);
            }}
          >
            编辑
          </Button>
          <Button
            size="small"
            type="link"
            icon={<CopyOutlined />}
            disabled={!canManagePromo}
            onClick={() => {
              void invokeIpc('promotion:duplicate', { id: r.id }).then((res) => {
                if (res.ok) {
                  message.success('已复制为草稿活动');
                  void loadPromotions();
                } else {
                  showAppError(res.error);
                }
              });
            }}
          >
            复制
          </Button>
          <Popconfirm
            title="确认删除该促销活动？"
            onConfirm={() => {
              void invokeIpc('promotion:delete', { id: r.id }).then((res) => {
                if (res.ok) {
                  message.success('已删除');
                  void loadPromotions();
                } else {
                  showAppError(res.error);
                }
              });
            }}
          >
            <Button size="small" type="link" danger disabled={!canManagePromo}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const couponColumns: ColumnsType<CouponDTO> = [
    {
      title: '代金券码',
      dataIndex: 'code',
      width: 190,
      render: (c: string) => (
        <Typography.Text code copyable>
          {c}
        </Typography.Text>
      ),
    },
    {
      title: '面额',
      dataIndex: 'faceAmountFen',
      width: 110,
      render: (v: number) => (
        <Typography.Text strong style={{ color: '#cf1322' }}>
          ¥{fenToYuanString(v)}
        </Typography.Text>
      ),
    },
    {
      title: '最低消费门槛',
      dataIndex: 'minAmountFen',
      width: 130,
      render: (v: number) => (v > 0 ? `满 ¥${fenToYuanString(v)} 可用` : '无门槛'),
    },
    {
      title: '有效期',
      key: 'validity',
      width: 240,
      render: (_, r) =>
        r.validFrom || r.validTo
          ? `${r.validFrom ? formatDateTime(r.validFrom).slice(0, 16) : '不限'} ~ ${r.validTo ? formatDateTime(r.validTo).slice(0, 16) : '不限'}`
          : '永久有效',
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (st: CouponStatus) =>
        st === 'unused' ? (
          <Tag color="green">未使用</Tag>
        ) : st === 'used' ? (
          <Tag color="blue">已核销</Tag>
        ) : (
          <Tag color="default">已作废</Tag>
        ),
    },
    {
      title: '核销订单 / 时间',
      key: 'usedInfo',
      render: (_, r) =>
        r.status === 'used' ? (
          <span>
            单号 {r.usedOrderNo || r.usedOrderId || '-'}（
            {r.usedAt ? formatDateTime(r.usedAt) : '-'}）
          </span>
        ) : (
          '-'
        ),
    },
    {
      title: '操作',
      key: 'act',
      width: 90,
      render: (_, r) =>
        r.status === 'unused' ? (
          <Popconfirm
            title="确定作废该张代金券？"
            onConfirm={() => {
              void invokeIpc('coupon:void', { id: r.id }).then((res) => {
                if (res.ok) {
                  message.success('代金券已作废');
                  void loadCoupons();
                } else {
                  showAppError(res.error);
                }
              });
            }}
          >
            <Button size="small" type="link" danger disabled={!canManageCoupon}>
              作废
            </Button>
          </Popconfirm>
        ) : null,
    },
  ];

  return (
    <div>
      <Card size="small" style={{ marginBottom: 12 }}>
        <Row justify="space-between" align="middle">
          <Col>
            <Space>
              <GiftOutlined style={{ fontSize: 18, color: '#1677ff' }} />
              <Typography.Text strong>同商品互斥促销决策策略：</Typography.Text>
              <Radio.Group
                value={conflictMode}
                disabled={!canManagePromo}
                onChange={(e) => void handleToggleConflictMode(e.target.value)}
              >
                <Radio.Button value="best_saving">
                  自动取对顾客最优惠方案（默认推荐）
                </Radio.Button>
                <Radio.Button value="priority">按活动优先级数字执行</Radio.Button>
              </Radio.Group>
            </Space>
          </Col>
          <Col>
            <Typography.Text type="secondary">
              修改促销或发券后，收银前台结账与刷新将实时同步生效
            </Typography.Text>
          </Col>
        </Row>
      </Card>

      <Card size="small">
        <Tabs
          items={[
            {
              key: 'promotions',
              label: (
                <span>
                  <GiftOutlined /> 促销活动规则 ({promos.length})
                </span>
              ),
              children: (
                <div>
                  <Row justify="space-between" style={{ marginBottom: 12 }} gutter={[8, 8]}>
                    <Col>
                      <Space wrap>
                        <Input.Search
                          allowClear
                          placeholder="搜索活动名称"
                          style={{ width: 220 }}
                          value={promoKeyword}
                          onChange={(e) => setPromoKeyword(e.target.value)}
                          onSearch={() => void loadPromotions()}
                        />
                        <Select
                          allowClear
                          placeholder="全部促销类型"
                          style={{ width: 175 }}
                          value={promoTypeFilter}
                          onChange={(v) => setPromoTypeFilter(v)}
                          options={Object.entries(PROMOTION_TYPE_LABELS).map(([k, lbl]) => ({
                            value: k,
                            label: lbl,
                          }))}
                        />
                        <Select
                          allowClear
                          placeholder="全部状态"
                          style={{ width: 130 }}
                          value={promoStatusFilter}
                          onChange={(v) => setPromoStatusFilter(v)}
                          options={Object.entries(PROMOTION_STATUS_LABELS).map(([k, lbl]) => ({
                            value: k,
                            label: lbl,
                          }))}
                        />
                        <Button icon={<ReloadOutlined />} onClick={() => void loadPromotions()}>
                          刷新
                        </Button>
                      </Space>
                    </Col>
                    <Col>
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        disabled={!canManagePromo}
                        onClick={() => {
                          setEditingPromo(null);
                          setDrawerOpen(true);
                        }}
                      >
                        新建促销活动
                      </Button>
                    </Col>
                  </Row>

                  <Table
                    rowKey="id"
                    size="small"
                    loading={loadingPromos}
                    dataSource={promos}
                    columns={promoColumns}
                    pagination={{ pageSize: 15, showSizeChanger: false }}
                  />
                </div>
              ),
            },
            {
              key: 'coupons',
              label: (
                <span>
                  <TagOutlined /> 预制代金券 / 优惠券 ({couponTotal})
                </span>
              ),
              children: (
                <div>
                  <Row justify="space-between" style={{ marginBottom: 12 }}>
                    <Col>
                      <Space wrap>
                        <Input.Search
                          allowClear
                          placeholder="输入券码查询"
                          style={{ width: 220 }}
                          value={couponKeyword}
                          onChange={(e) => {
                            setCouponKeyword(e.target.value);
                            setCouponPage(1);
                          }}
                        />
                        <Select
                          allowClear
                          placeholder="券状态"
                          style={{ width: 130 }}
                          value={couponStatusFilter}
                          onChange={(v) => {
                            setCouponStatusFilter(v);
                            setCouponPage(1);
                          }}
                          options={[
                            { value: 'unused', label: '未使用' },
                            { value: 'used', label: '已核销' },
                            { value: 'void', label: '已作废' },
                          ]}
                        />
                        <Button icon={<ReloadOutlined />} onClick={() => void loadCoupons()}>
                          刷新
                        </Button>
                      </Space>
                    </Col>
                    <Col>
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        disabled={!canManageCoupon}
                        onClick={() => setCreateCouponOpen(true)}
                      >
                        制券 / 批量生成代金券
                      </Button>
                    </Col>
                  </Row>

                  <Table
                    rowKey="id"
                    size="small"
                    loading={loadingCoupons}
                    dataSource={coupons}
                    columns={couponColumns}
                    pagination={{
                      current: couponPage,
                      pageSize: 50,
                      total: couponTotal,
                      onChange: (p) => setCouponPage(p),
                    }}
                  />
                </div>
              ),
            },
            {
              key: 'simulator',
              label: (
                <span>
                  <ExperimentOutlined /> 促销计价沙盒试算
                </span>
              ),
              children: (
                <div>
                  <Alert
                    type="info"
                    showIcon
                    style={{ marginBottom: 12 }}
                    message="上线前核价工具：选择模拟商品、会员等级与模拟时间（如验证晚间 20:30 清货 5 折），实时查看纯函数促销引擎计算的每行优惠与分摊结果。"
                  />
                  <Row gutter={16}>
                    <Col span={15}>
                      <Space wrap style={{ marginBottom: 10 }}>
                        <Select
                          showSearch
                          filterOption={false}
                          style={{ width: 280 }}
                          placeholder="搜索商品加入模拟购物车"
                          value={undefined}
                          onSearch={(kw) => {
                            if (!kw.trim()) return;
                            void invokeIpc('product:fastSearch', { keyword: kw.trim(), limit: 20 }).then(
                              (res) => {
                                if (res.ok) setSimSkuHits(res.data.items);
                              },
                            );
                          }}
                          onChange={(skuId: number) => {
                            const hit = simSkuHits.find((h) => h.skuId === skuId);
                            if (!hit) return;
                            setSimLines((prev) => {
                              const existIdx = prev.findIndex((l) => l.skuId === hit.skuId);
                              if (existIdx >= 0) {
                                return prev.map((l, i) =>
                                  i === existIdx ? { ...l, qtyMilli: l.qtyMilli + 1000 } : l,
                                );
                              }
                              return [
                                ...prev,
                                {
                                  lineId: generateUuidV7(),
                                  skuId: hit.skuId,
                                  productId: hit.productId,
                                  categoryId: hit.categoryId,
                                  brandId: hit.brandId,
                                  barcode: hit.primaryBarcode,
                                  productName: hit.name,
                                  shortName: hit.shortName || hit.name,
                                  specText: hit.specText,
                                  unitName: hit.unitName,
                                  itemType: hit.productType,
                                  retailPriceFen: hit.retailPrice,
                                  memberPriceFen: hit.memberPrice,
                                  qtyMilli: 1000,
                                  allowDiscount: hit.allowDiscount,
                                  earnPoints: hit.earnPoints,
                                  isGift: false,
                                  manualUnitPriceFen: null,
                                  manualDiscountBp: null,
                                  fixedWeightedAmountFen: null,
                                  priceChangedBy: null,
                                },
                              ];
                            });
                          }}
                          options={simSkuHits.map((h) => ({
                            value: h.skuId,
                            label: `${h.name} (¥${fenToYuanString(h.retailPrice)})`,
                          }))}
                        />
                        <Select
                          allowClear
                          placeholder="散客（或选模拟会员等级）"
                          style={{ width: 175 }}
                          value={simLevelId ?? undefined}
                          onChange={(v) => setSimLevelId(v ?? null)}
                          options={levels.map((l) => ({
                            value: l.id,
                            label: `${l.name} (${bpToFoldString(l.discountBp)})`,
                          }))}
                        />
                        <DatePicker
                          showTime
                          allowClear={false}
                          value={simTime}
                          onChange={(d) => {
                            if (d) setSimTime(d);
                          }}
                        />
                        <Input
                          addonBefore="模拟券(元)"
                          style={{ width: 145 }}
                          value={simCouponYuan}
                          onChange={(e) => setSimCouponYuan(e.target.value)}
                        />
                        <Button onClick={() => setSimLines([])}>清空试算</Button>
                      </Space>

                      {simLines.length === 0 ? (
                        <Empty description="请在上方搜索添加商品以预览促销计算明细" />
                      ) : (
                        <Table
                          rowKey="lineId"
                          size="small"
                          pagination={false}
                          dataSource={simResult.lines}
                          columns={[
                            { title: '商品', dataIndex: 'productName' },
                            {
                              title: '原单价',
                              dataIndex: 'retailPriceFen',
                              width: 90,
                              render: (v: number) => `¥${fenToYuanString(v)}`,
                            },
                            {
                              title: '数量',
                              dataIndex: 'qtyMilli',
                              width: 100,
                              render: (v: number, r) => (
                                <InputNumber
                                  size="small"
                                  min={1}
                                  style={{ width: 75 }}
                                  value={Math.round(v / 1000)}
                                  onChange={(val) =>
                                    setSimLines((prev) =>
                                      prev.map((l) =>
                                        l.lineId === r.lineId
                                          ? { ...l, qtyMilli: Math.max(1, val ?? 1) * 1000 }
                                          : l,
                                      ),
                                    )
                                  }
                                />
                              ),
                            },
                            {
                              title: '命中单品活动',
                              dataIndex: 'lineDiscountLabel',
                              render: (lbl: string) =>
                                lbl ? <Tag color="volcano">{lbl}</Tag> : '-',
                            },
                            {
                              title: '整单分摊优惠',
                              dataIndex: 'allocDiscountFen',
                              width: 110,
                              render: (v: number) =>
                                v > 0 ? `-¥${fenToYuanString(v)}` : '-',
                            },
                            {
                              title: '成交小计',
                              dataIndex: 'finalAmountFen',
                              width: 105,
                              render: (v: number) => (
                                <Typography.Text strong>¥{fenToYuanString(v)}</Typography.Text>
                              ),
                            },
                          ]}
                        />
                      )}
                    </Col>

                    <Col span={9}>
                      <Card size="small" title="试算结算与优惠明细预览">
                        <Descriptions column={1} size="small" bordered>
                          <Descriptions.Item label="商品原价合计">
                            ¥{fenToYuanString(simResult.originalAmountFen)}
                          </Descriptions.Item>
                          <Descriptions.Item label="促销活动立省">
                            <Typography.Text type="danger">
                              -¥{fenToYuanString(simResult.promoDiscountFen)}
                            </Typography.Text>
                          </Descriptions.Item>
                          <Descriptions.Item label="档案会员优惠">
                            -¥{fenToYuanString(simResult.memberDiscountFen)}
                          </Descriptions.Item>
                          <Descriptions.Item label="代金券抵扣">
                            -¥{fenToYuanString(simResult.couponDiscountFen)}
                          </Descriptions.Item>
                          <Descriptions.Item label="最终应付金额">
                            <Typography.Title level={4} style={{ margin: 0, color: '#cf1322' }}>
                              ¥{fenToYuanString(simResult.payableAmountFen)}
                            </Typography.Title>
                          </Descriptions.Item>
                        </Descriptions>

                        {simResult.discounts.length > 0 && (
                          <div style={{ marginTop: 10 }}>
                            <Typography.Text strong>小票打印优惠项：</Typography.Text>
                            {simResult.discounts.map((d, i) => (
                              <div
                                key={i}
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  marginTop: 4,
                                }}
                              >
                                <span>{d.name}</span>
                                <Typography.Text type="danger">
                                  -¥{fenToYuanString(d.amountFen)}
                                </Typography.Text>
                              </div>
                            ))}
                          </div>
                        )}

                        {simResult.promoHints.length > 0 && (
                          <div style={{ marginTop: 10 }}>
                            {simResult.promoHints.map((h) => (
                              <Alert
                                key={h.promotionId}
                                type={h.kind === 'gift_available' ? 'success' : 'warning'}
                                showIcon
                                style={{ marginTop: 6 }}
                                message={h.message}
                              />
                            ))}
                          </div>
                        )}
                      </Card>
                    </Col>
                  </Row>
                </div>
              ),
            },
          ]}
        />
      </Card>

      {drawerOpen && (
        <PromotionEditorDrawerInner
          editing={editingPromo}
          categories={categories}
          brands={brands}
          levels={levels}
          onClose={() => setDrawerOpen(false)}
          onSaved={() => {
            setDrawerOpen(false);
            void loadPromotions();
          }}
        />
      )}

      <Modal
        open={createCouponOpen}
        title="制券 / 批量生成预制代金券"
        confirmLoading={creatingCoupon}
        onCancel={() => setCreateCouponOpen(false)}
        onOk={() => void handleCreateCoupons()}
      >
        <Form layout="vertical">
          <Form.Item label="制券方式">
            <Radio.Group value={cpMode} onChange={(e) => setCpMode(e.target.value)}>
              <Radio.Button value="batch">按前缀批量生成随机券码</Radio.Button>
              <Radio.Button value="single">自定义单张指定券码</Radio.Button>
            </Radio.Group>
          </Form.Item>

          {cpMode === 'single' ? (
            <Form.Item label="指定券码（自动转大写）" required>
              <Input
                value={cpCustomCode}
                onChange={(e) => setCpCustomCode(e.target.value)}
                placeholder="如 VIP888888"
                maxLength={32}
              />
            </Form.Item>
          ) : (
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item label="券码前缀">
                  <Input
                    value={cpPrefix}
                    onChange={(e) => setCpPrefix(e.target.value)}
                    maxLength={12}
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item label="生成张数 (1 ~ 500)">
                  <InputNumber
                    min={1}
                    max={500}
                    style={{ width: '100%' }}
                    value={cpCount}
                    onChange={(v) => setCpCount(v ?? 10)}
                  />
                </Form.Item>
              </Col>
            </Row>
          )}

          <Row gutter={12}>
            <Col span={12}>
              <Form.Item label="券面额(元)" required>
                <Input
                  value={cpFaceYuan}
                  onChange={(e) => setCpFaceYuan(e.target.value)}
                  placeholder="10.00"
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label="最低消费门槛(元，0表示无门槛)">
                <Input
                  value={cpMinYuan}
                  onChange={(e) => setCpMinYuan(e.target.value)}
                  placeholder="100.00"
                />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item label="有效期范围（留空永久有效）">
            <DatePicker.RangePicker
              showTime
              style={{ width: '100%' }}
              value={cpDateRange}
              onChange={(vals) => setCpDateRange([vals?.[0] ?? null, vals?.[1] ?? null])}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
