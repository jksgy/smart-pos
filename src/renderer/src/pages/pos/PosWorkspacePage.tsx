/**
 * 收银前台核心工作台（第 3 阶段完整闭环版）
 *
 * 完整支持：
 * - 扫码枪全局捕获 / 拼音码与模糊检索 (F3) / 13&18位称重码反算 / 无码快捷面板与临时商品 / 未知条码现场快速建档；
 * - 购物车行操作：+ / - / * 改数量 / / 单品改价或打折 / 赠品标记 / Delete 删行 / 清空（全部接入 RBAC 与店长单次授权）；
 * - 会员查询与快速注册绑定 (F2)，自动应用最优会员价或等级折扣；
 * - 挂单 (F4) 与取单 (F5，支持多笔持久化与超时提醒) + 150ms 防抖实时持久化防断电丢单；
 * - 收款结账 (F12 / 空格)：现金快捷面额、多方式组合支付、找零计算、单一原子事务落库、ESC/POS 小票打印与自动弹钱箱；
 * - 重打上一单或指定单号小票 (F8)、价格查询 (F11)、开班备用金设置、练习/培训模式。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { InputRef } from 'antd';
import {
  SettingOutlined,
  LockOutlined,
  LogoutOutlined,
  PrinterOutlined,
  QuestionCircleOutlined,
  BulbOutlined,
  KeyOutlined,
  InboxOutlined,
  PercentageOutlined,
  UserOutlined,
  SearchOutlined,
  BarcodeOutlined,
  DeleteOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  AppstoreAddOutlined,
  GiftOutlined,
  EditOutlined,
  ExperimentOutlined,
  RollbackOutlined,
  SwapOutlined,
  BellOutlined,
  TagOutlined,
  DesktopOutlined,
  DashboardOutlined,
  WifiOutlined,
  DisconnectOutlined,
} from '@ant-design/icons';
import { bpToFoldString, fenToYuanString, milliToQtyString, yuanToFen } from '@shared/money';
import { hasPermission } from '@shared/permissions';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { PosSkuHitDTO } from '@shared/types/product';
import type { StockAlertDigestDTO } from '@shared/types/inventory';
import type { LanRuntimeStatusDTO } from '@shared/types/lan';
import { formatDateTime } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';
import { useBarcodeScanner } from '../../hooks/useBarcodeScanner';
import { useAppStore } from '../../stores/app-store';
import { usePosCartStore } from '../../stores/pos-cart-store';
import { playBeepError, playBeepSuccess } from '../../utils/sound';
import { CheckoutModal } from './components/CheckoutModal';
import {
  LinePriceAdjustModal,
  OrderAdjustModal,
  QtyEditModal,
} from './components/LineAndOrderAdjustModals';
import { MemberBindModal } from './components/MemberBindModal';
import { QuickPanelModal, UnknownBarcodeModal } from './components/QuickPanelAndTempModal';
import { RefundModal } from './components/RefundModal';
import { ShiftAndSettlementModal } from './components/ShiftAndSettlementModal';
import { ResumeListModal, SuspendInputModal } from './components/SuspendAndResumeModal';

export const PosWorkspacePage: React.FC = () => {
  const session = useAppStore((s) => s.session);
  const businessSettings = useAppStore((s) => s.businessSettings);
  const printerConfig = useAppStore((s) => s.printerConfig);
  const hotkeys = useAppStore((s) => s.hotkeys);
  const switchWorkspace = useAppStore((s) => s.switchWorkspace);
  const setLocked = useAppStore((s) => s.setLocked);
  const clearSession = useAppStore((s) => s.clearSession);
  const updateBusinessState = useAppStore((s) => s.updateBusinessState);
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);

  // 购物车 Store
  const lines = usePosCartStore((s) => s.lines);
  const selectedLineId = usePosCartStore((s) => s.selectedLineId);
  const member = usePosCartStore((s) => s.member);
  const orderAdjustment = usePosCartStore((s) => s.orderAdjustment);
  const appliedCoupons = usePosCartStore((s) => s.appliedCoupons);
  const isPractice = usePosCartStore((s) => s.isPractice);
  const payMethods = usePosCartStore((s) => s.payMethods);
  const quickGroups = usePosCartStore((s) => s.quickGroups);
  const activeShift = usePosCartStore((s) => s.activeShift);
  const suspendedCount = usePosCartStore((s) => s.suspendedCount);
  const restoredBanner = usePosCartStore((s) => s.restoredBanner);
  const activePromotions = usePosCartStore((s) => s.activePromotions);
  const conflictResolution = usePosCartStore((s) => s.conflictResolution);
  const memberPromoUsedQtyMap = usePosCartStore((s) => s.memberPromoUsedQtyMap);

  const initPosData = usePosCartStore((s) => s.initPosData);
  const refreshPromotions = usePosCartStore((s) => s.refreshPromotions);
  const dismissRestoredBanner = usePosCartStore((s) => s.dismissRestoredBanner);
  const setActiveShift = usePosCartStore((s) => s.setActiveShift);
  const setSuspendedCount = usePosCartStore((s) => s.setSuspendedCount);
  const getSnapshot = usePosCartStore((s) => s.getSnapshot);
  const selectLine = usePosCartStore((s) => s.selectLine);
  const moveSelection = usePosCartStore((s) => s.moveSelection);
  const addProductHit = usePosCartStore((s) => s.addProductHit);
  const addTempProduct = usePosCartStore((s) => s.addTempProduct);
  const updateLineQty = usePosCartStore((s) => s.updateLineQty);
  const stepSelectedQty = usePosCartStore((s) => s.stepSelectedQty);
  const applyLineManualPrice = usePosCartStore((s) => s.applyLineManualPrice);
  const toggleLineGift = usePosCartStore((s) => s.toggleLineGift);
  const removeLine = usePosCartStore((s) => s.removeLine);
  const setMember = usePosCartStore((s) => s.setMember);
  const setOrderAdjustment = usePosCartStore((s) => s.setOrderAdjustment);
  const addAppliedCoupon = usePosCartStore((s) => s.addAppliedCoupon);
  const removeAppliedCoupon = usePosCartStore((s) => s.removeAppliedCoupon);
  const setPracticeMode = usePosCartStore((s) => s.setPracticeMode);
  const loadSnapshot = usePosCartStore((s) => s.loadSnapshot);
  const clearCartAndNewId = usePosCartStore((s) => s.clearCartAndNewId);

  const canEnterAdmin = useHasPermission('admin.access');
  const canPractice = useHasPermission('pos.practice_mode');

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [scanInput, setScanInput] = useState('');
  const [lastLookupMs, setLastLookupMs] = useState<number | null>(null);

  // 各功能弹窗状态
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [memberModalOpen, setMemberModalOpen] = useState(false);
  const [quickPanelOpen, setQuickPanelOpen] = useState(false);
  const [unknownBarcode, setUnknownBarcode] = useState<string | null>(null);
  const [qtyEditTargetId, setQtyEditTargetId] = useState<string | null>(null);
  const [priceEditTargetId, setPriceEditTargetId] = useState<string | null>(null);
  const [orderAdjOpen, setOrderAdjOpen] = useState(false);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);

  // F8 重打小票弹窗 & F7 退货 & F10 交接班/日结弹窗
  const [reprintModalOpen, setReprintModalOpen] = useState(false);
  const [reprintOrderNo, setReprintOrderNo] = useState('');
  const [receiptPreview, setReceiptPreview] = useState<{ title: string; text: string } | null>(null);
  const [refundModalOpen, setRefundModalOpen] = useState(false);
  const [refundInitOrderNo, setRefundInitOrderNo] = useState<string | undefined>(undefined);
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [shiftInitialTab, setShiftInitialTab] = useState<'shift' | 'settlement'>('shift');
  const [handoverSlip, setHandoverSlip] = useState<{ shiftNo: string; text: string } | null>(null);

  // F3 搜索与 F11 查价
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchResults, setSearchResults] = useState<PosSkuHitDTO[]>([]);
  const [searchHighlightIdx, setSearchHighlightIdx] = useState(0);
  const [searchStats, setSearchStats] = useState({ elapsedMs: 0, totalSkus: 0 });

  const [priceQueryOpen, setPriceQueryOpen] = useState(false);
  const [priceQueryInput, setPriceQueryInput] = useState('');
  const [priceQueryHit, setPriceQueryHit] = useState<PosSkuHitDTO | null>(null);
  const [priceQueryMs, setPriceQueryMs] = useState<number | null>(null);

  // 开班备用金弹窗 & 其他弹窗
  const [shiftCashOpen, setShiftCashOpen] = useState(false);
  const [openingCashYuan, setOpeningCashYuan] = useState<number>(200);
  const [helpOpen, setHelpOpen] = useState(false);
  const [drawerModalOpen, setDrawerModalOpen] = useState(false);
  const [drawerReason, setDrawerReason] = useState('日常备零/兑零');
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [pwdForm] = Form.useForm<{ oldPassword: string; newPassword: string }>();
  const [stockAlertDigest, setStockAlertDigest] = useState<StockAlertDigestDTO | null>(null);
  const [stockAlertModalOpen, setStockAlertModalOpen] = useState(false);

  // 第 7 阶段：代金券/优惠券核销弹窗状态
  const [couponModalOpen, setCouponModalOpen] = useState(false);
  const [couponInputCode, setCouponInputCode] = useState('');
  const [manualCouponYuan, setManualCouponYuan] = useState('');
  const [verifyingCoupon, setVerifyingCoupon] = useState(false);

  // 第 10 阶段：局域网一主多副实时联机与临时离线收银状态监控
  const [lanStatus, setLanStatus] = useState<LanRuntimeStatusDTO | null>(null);

  const scanInputRef = useRef<InputRef>(null);
  const searchInputRef = useRef<InputRef>(null);
  const priceQueryInputRef = useRef<InputRef>(null);
  const couponCodeInputRef = useRef<InputRef>(null);
  /** 标记刚完成结账清空购物车的那一次渲染，保留副屏客显找零信息直到下一单扫入商品 */
  const justSettledKeepDisplayRef = useRef(false);

  // 按分钟对齐时间戳，避免每秒跳动触发无意义的促销复算，同时跨时段（如 20:00 清货）准时切换
  const minuteAlignedMs = Math.floor(nowMs / 60000) * 60000;

  // 实时纯函数计价 + 促销引擎 + 代金券分摊结果（100 行商品耗时 < 0.5ms）
  const calc = useMemo(
    () =>
      calculateCart(lines, member, orderAdjustment, {
        roundingMode: businessSettings.roundingMode,
        promotions: activePromotions,
        appliedCoupons,
        nowMs: minuteAlignedMs,
        conflictResolution,
        memberPromoUsedQtyMap,
      }),
    [
      lines,
      member,
      orderAdjustment,
      businessSettings.roundingMode,
      activePromotions,
      appliedCoupons,
      minuteAlignedMs,
      conflictResolution,
      memberPromoUsedQtyMap,
    ],
  );

  const selectedRawLine = useMemo(
    () => lines.find((l) => l.lineId === selectedLineId) ?? null,
    [lines, selectedLineId],
  );

  useEffect(() => {
    void initPosData();
    let active = true;
    invokeIpc('stock:alertDigest').then((res) => {
      if (!active || !res.ok) return;
      setStockAlertDigest(res.data);
      if (res.data.totalAttentionCount > 0) {
        message.warning(
          `库存提醒：当前有 ${res.data.lowStockCount} 种商品低于下限、${res.data.nearExpiryCount + res.data.expiredCount} 种临期/过期商品，点击顶部预警标签可查看`,
        );
      }
    });
    return () => {
      active = false;
    };
  }, [initPosData]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // 第 10 阶段：定时轮询局域网主/副机连接状态与离线队列待传订单数（副机恢复在线时自动刷新收银台促销缓存）
  useEffect(() => {
    let active = true;
    const pollLan = (): void => {
      invokeIpc('lan:getStatus').then((res) => {
        if (!active || !res.ok) return;
        setLanStatus((prev) => {
          if (
            prev &&
            prev.mode === 'client' &&
            prev.lastSyncAt !== res.data.lastSyncAt &&
            res.data.clientState === 'online'
          ) {
            void refreshPromotions();
          }
          return res.data;
        });
      });
    };
    pollLan();
    const lanTimer = setInterval(pollLan, 5000);
    return () => {
      active = false;
      clearInterval(lanTimer);
    };
  }, [refreshPromotions]);

  // 第 9 阶段：购物车与会员变动时自动向双屏 LCD 客显与串口 VFD 客显实时推送
  useEffect(() => {
    if (calc.lines.length > 0) {
      justSettledKeepDisplayRef.current = false;
      void invokeIpc('hardware:pushCustomerDisplayState', {
        mode: 'shopping',
        memberName: member?.name ?? null,
        memberPoints: member?.points ?? null,
        lines: calc.lines.map((l) => ({
          lineNo: l.lineNo,
          name: l.productName,
          qtyText: `${milliToQtyString(l.qtyMilli, l.itemType === 'weighted')}${l.unitName ? ` ${l.unitName}` : ''}`,
          unitPriceFen: l.effectiveUnitPriceFen,
          amountFen: l.finalAmountFen,
          discountLabel: l.isGift ? '赠品' : l.lineDiscountLabel,
        })),
        totalPieceCount: calc.displayPieceCount,
        originalAmountFen: calc.originalAmountFen,
        totalSavedFen: calc.totalSavedFen,
        payableAmountFen: calc.payableAmountFen,
        paidAmountFen: 0,
        changeAmountFen: 0,
        lastOrderNo: null,
      });
    } else if (!justSettledKeepDisplayRef.current) {
      void invokeIpc('hardware:pushCustomerDisplayState', {
        mode: 'idle',
        memberName: member?.name ?? null,
        memberPoints: member?.points ?? null,
        lines: [],
        totalPieceCount: 0,
        originalAmountFen: 0,
        totalSavedFen: 0,
        payableAmountFen: 0,
        paidAmountFen: 0,
        changeAmountFen: 0,
        lastOrderNo: null,
      });
    }
  }, [calc, member]);

  const handleAddHitWithStockHint = useCallback(
    (hit: PosSkuHitDTO) => {
      const { negativeStockWarn } = addProductHit(hit, businessSettings.mergeDuplicateScan);
      if (negativeStockWarn) {
        if (!businessSettings.allowNegativeStock) {
          message.warning(`注意：商品「${hit.name}」账面库存不足，结账时将拦截`);
        } else {
          message.info(`提示：商品「${hit.name}」当前为负库存销售，请稍后补录采购入库`);
        }
      }
    },
    [addProductHit, businessSettings.mergeDuplicateScan, businessSettings.allowNegativeStock],
  );

  const openSearchWithKeyword = useCallback(async (kw: string) => {
    setSearchKeyword(kw);
    setSearchModalOpen(true);
    const res = await invokeIpc('product:fastSearch', { keyword: kw, limit: 40 });
    if (res.ok) {
      setSearchResults(res.data.items);
      setSearchHighlightIdx(0);
      setSearchStats({
        elapsedMs: res.data.elapsedMs,
        totalSkus: res.data.totalIndexedSkus,
      });
    }
    setTimeout(() => searchInputRef.current?.focus(), 60);
  }, []);

  const handleBarcodeOrKeywordSubmit = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;
      setScanInput('');

      const lookupRes = await invokeIpc('product:lookupBarcode', { barcode: text });
      if (lookupRes.ok && lookupRes.data.hit) {
        playBeepSuccess(businessSettings.enableSound);
        setLastLookupMs(lookupRes.data.elapsedMs);
        handleAddHitWithStockHint(lookupRes.data.hit);
        return;
      }

      if (!/^\d{8,18}$/.test(text)) {
        const searchRes = await invokeIpc('product:fastSearch', { keyword: text, limit: 30 });
        if (searchRes.ok && searchRes.data.items.length === 1) {
          playBeepSuccess(businessSettings.enableSound);
          setLastLookupMs(searchRes.data.elapsedMs);
          handleAddHitWithStockHint(searchRes.data.items[0]!);
          return;
        }
        if (searchRes.ok && searchRes.data.items.length > 1) {
          setSearchKeyword(text);
          setSearchResults(searchRes.data.items);
          setSearchHighlightIdx(0);
          setSearchStats({
            elapsedMs: searchRes.data.elapsedMs,
            totalSkus: searchRes.data.totalIndexedSkus,
          });
          setSearchModalOpen(true);
          setTimeout(() => searchInputRef.current?.focus(), 60);
          return;
        }
      }

      // 扫到不存在的条码 -> 警告提示音 + 打开现场快速建档弹窗
      playBeepError(businessSettings.enableSound);
      setUnknownBarcode(text);
    },
    [businessSettings.enableSound, handleAddHitWithStockHint],
  );

  /** 删除指定行（按设置校验是否需要店长授权并写日志） */
  const handleDeleteLineWithAuth = useCallback(
    async (lineId: string) => {
      if (!session) return;
      const target = lines.find((l) => l.lineId === lineId);
      if (!target) return;

      if (businessSettings.requireAuthOnDeleteLine) {
        const selfHas = hasPermission(session.permissions, 'pos.delete_line', session.isOwner);
        if (!selfHas) {
          playBeepError(businessSettings.enableSound);
          const auth = await requestSupervisorAuth({
            title: `删除商品行 — ${target.productName}`,
            requiredPermission: 'pos.delete_line',
            defaultReason: '顾客取消购买该商品',
          });
          if (!auth) return;
          await invokeIpc('pos:recordAudit', {
            action: 'pos.delete_line',
            targetId: target.barcode,
            beforeValue: target,
            reason: '经店长授权删除购物车行',
            grantToken: auth.grantToken,
          });
        } else {
          await invokeIpc('pos:recordAudit', {
            action: 'pos.delete_line',
            targetId: target.barcode,
            beforeValue: target,
            reason: '删除购物车商品行',
          });
        }
      }
      removeLine(lineId);
    },
    [
      session,
      lines,
      businessSettings.requireAuthOnDeleteLine,
      businessSettings.enableSound,
      requestSupervisorAuth,
      removeLine,
    ],
  );

  /** 清空整个购物车（二次确认 + 权限/授权保护） */
  const handleClearCartConfirm = useCallback(() => {
    if (!session || lines.length === 0) return;
    Modal.confirm({
      title: '确定清空整个购物车吗？',
      content: `当前共有 ${lines.length} 行商品，清空后不可撤销。`,
      okText: '确认清空',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        if (businessSettings.requireAuthOnDeleteLine) {
          const selfHas = hasPermission(session.permissions, 'pos.clear_cart', session.isOwner);
          if (!selfHas) {
            const auth = await requestSupervisorAuth({
              title: '整单清空购物车',
              requiredPermission: 'pos.clear_cart',
              defaultReason: '顾客整单放弃购买',
            });
            if (!auth) return;
            await invokeIpc('pos:recordAudit', {
              action: 'pos.clear_cart',
              beforeValue: { lineCount: lines.length },
              grantToken: auth.grantToken,
            });
          }
        }
        clearCartAndNewId(true);
      },
    });
  }, [
    session,
    lines.length,
    businessSettings.requireAuthOnDeleteLine,
    requestSupervisorAuth,
    clearCartAndNewId,
  ]);

  /** 标记/取消赠品（需 pos.mark_gift 权限或店长授权） */
  const handleToggleGift = useCallback(
    async (lineId: string) => {
      if (!session) return;
      const target = lines.find((l) => l.lineId === lineId);
      if (!target) return;

      if (!target.isGift) {
        const selfHas = hasPermission(session.permissions, 'pos.mark_gift', session.isOwner);
        let authId: number | null = session.employee.id;
        if (!selfHas) {
          const auth = await requestSupervisorAuth({
            title: `标记赠品 — ${target.productName}`,
            requiredPermission: 'pos.mark_gift',
            defaultReason: '活动赠送商品',
          });
          if (!auth) return;
          authId = auth.authorizerId;
        }
        toggleLineGift(lineId, authId);
      } else {
        toggleLineGift(lineId, null);
      }
    },
    [session, lines, requestSupervisorAuth, toggleLineGift],
  );

  const anyModalOpen =
    checkoutOpen ||
    memberModalOpen ||
    quickPanelOpen ||
    Boolean(unknownBarcode) ||
    Boolean(qtyEditTargetId) ||
    Boolean(priceEditTargetId) ||
    orderAdjOpen ||
    suspendOpen ||
    resumeOpen ||
    reprintModalOpen ||
    Boolean(receiptPreview) ||
    refundModalOpen ||
    shiftModalOpen ||
    Boolean(handoverSlip) ||
    searchModalOpen ||
    priceQueryOpen ||
    shiftCashOpen ||
    helpOpen ||
    drawerModalOpen ||
    pwdModalOpen ||
    stockAlertModalOpen ||
    couponModalOpen;

  useBarcodeScanner({
    enabled: Boolean(session && !session.locked && !anyModalOpen),
    onScan: (code) => {
      void handleBarcodeOrKeywordSubmit(code);
    },
  });

  // 全套收银台快捷键绑定（见需求第 5.1 节快捷键表格）
  useEffect(() => {
    if (!session || session.locked) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (anyModalOpen) return;
      const activeTag = (document.activeElement?.tagName ?? '').toLowerCase();
      const focusInEditable = activeTag === 'input' || activeTag === 'textarea';
      // 焦点在空的扫码框上时，仍允许直接使用 空格 / ↑ / ↓ / + / - / * / / / Delete 操作购物车
      const onEmptyScanInput =
        document.activeElement === scanInputRef.current?.input && scanInput.length === 0;
      const inInput = focusInEditable && !onEmptyScanInput;

      const keyUpper = e.key.toUpperCase();

      if (keyUpper === hotkeys.help.toUpperCase()) {
        e.preventDefault();
        setHelpOpen(true);
      } else if (keyUpper === hotkeys.member.toUpperCase()) {
        e.preventDefault();
        setMemberModalOpen(true);
      } else if (keyUpper === hotkeys.search.toUpperCase()) {
        e.preventDefault();
        void openSearchWithKeyword('');
      } else if (keyUpper === hotkeys.suspend.toUpperCase()) {
        e.preventDefault();
        if (lines.length > 0) setSuspendOpen(true);
      } else if (keyUpper === hotkeys.resume.toUpperCase()) {
        e.preventDefault();
        setResumeOpen(true);
      } else if (keyUpper === hotkeys.orderDiscount.toUpperCase()) {
        e.preventDefault();
        if (lines.length > 0) setOrderAdjOpen(true);
      } else if (keyUpper === hotkeys.refund.toUpperCase()) {
        e.preventDefault();
        setRefundInitOrderNo(undefined);
        setRefundModalOpen(true);
      } else if (keyUpper === hotkeys.reprint.toUpperCase()) {
        e.preventDefault();
        setReprintOrderNo('');
        setReprintModalOpen(true);
      } else if (keyUpper === hotkeys.openDrawer.toUpperCase()) {
        e.preventDefault();
        setDrawerModalOpen(true);
      } else if (keyUpper === hotkeys.shift.toUpperCase()) {
        e.preventDefault();
        setShiftInitialTab('shift');
        setShiftModalOpen(true);
      } else if (keyUpper === hotkeys.priceQuery.toUpperCase()) {
        e.preventDefault();
        setPriceQueryHit(null);
        setPriceQueryInput('');
        setPriceQueryOpen(true);
        setTimeout(() => priceQueryInputRef.current?.focus(), 60);
      } else if (
        keyUpper === hotkeys.checkout.toUpperCase() ||
        (e.key === ' ' && !inInput)
      ) {
        if (lines.length > 0) {
          e.preventDefault();
          setCheckoutOpen(true);
        }
      } else if (!inInput && lines.length > 0) {
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveSelection(-1);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveSelection(1);
        } else if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          stepSelectedQty(1);
        } else if (e.key === '-') {
          e.preventDefault();
          stepSelectedQty(-1);
        } else if (e.key === '*') {
          e.preventDefault();
          if (selectedLineId) setQtyEditTargetId(selectedLineId);
        } else if (e.key === '/') {
          e.preventDefault();
          if (selectedLineId) setPriceEditTargetId(selectedLineId);
        } else if (e.key === 'Delete') {
          e.preventDefault();
          if (selectedLineId) void handleDeleteLineWithAuth(selectedLineId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    session,
    hotkeys,
    anyModalOpen,
    scanInput,
    lines.length,
    selectedLineId,
    openSearchWithKeyword,
    moveSelection,
    stepSelectedQty,
    handleDeleteLineWithAuth,
  ]);

  if (!session) return null;

  const isDark = businessSettings.posTheme === 'dark';

  const handleReprintSubmit = async (): Promise<void> => {
    const res = await invokeIpc('pos:reprintReceipt', {
      orderNo: reprintOrderNo.trim() || undefined,
    });
    if (!res.ok) return showAppError(res.error);
    setReprintModalOpen(false);
    playBeepSuccess(businessSettings.enableSound);
    setReceiptPreview({
      title: `重打小票预览 — 单号 ${res.data.receipt.orderNo}`,
      text: res.data.previewText,
    });
  };

  const handleSaveOpeningCash = async (): Promise<void> => {
    const res = await invokeIpc('pos:openShift', {
      openingCashFen: yuanToFen(openingCashYuan ?? 0),
    });
    if (!res.ok) return showAppError(res.error);
    setActiveShift(res.data);
    setShiftCashOpen(false);
    message.success('本班次备用金已登记');
  };

  const executeOpenDrawer = async (grantToken?: string): Promise<void> => {
    setDrawerLoading(true);
    const res = await invokeIpc('hardware:openCashDrawer', {
      reason: drawerReason,
      grantToken,
    });
    setDrawerLoading(false);

    if (res.ok) {
      playBeepSuccess(businessSettings.enableSound);
      setDrawerModalOpen(false);
      message.success(res.data.previewText);
      return;
    }

    if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
      playBeepError(businessSettings.enableSound);
      const auth = await requestSupervisorAuth({
        title: '手动弹开钱箱',
        requiredPermission: 'pos.open_drawer',
        defaultReason: drawerReason,
      });
      if (auth) {
        await executeOpenDrawer(auth.grantToken);
      }
      return;
    }
    showAppError(res.error);
  };

  const handleToggleTheme = async (): Promise<void> => {
    const nextTheme = isDark ? 'light' : 'dark';
    if (hasPermission(session.permissions, 'setting.business.manage', session.isOwner)) {
      const res = await invokeIpc('setting:updateBusiness', {
        ...businessSettings,
        posTheme: nextTheme,
      });
      if (res.ok) updateBusinessState(res.data);
    } else {
      updateBusinessState({ ...businessSettings, posTheme: nextTheme });
    }
  };

  const handleChangeOwnPwd = async (): Promise<void> => {
    try {
      const vals = await pwdForm.validateFields();
      const res = await invokeIpc('auth:changeOwnPassword', vals);
      if (!res.ok) return showAppError(res.error);
      message.success('密码修改成功');
      setPwdModalOpen(false);
      pwdForm.resetFields();
    } catch {
      // 忽略校验错误
    }
  };

  return (
    <div
      className={isDark ? 'pos-shell-dark' : 'pos-shell-light'}
      style={{
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--pos-bg)',
        color: 'var(--pos-text)',
      }}
    >
      {/* 练习模式顶部强提醒横幅 */}
      {isPractice && (
        <div
          style={{
            background: '#f59e0b',
            color: '#111827',
            textAlign: 'center',
            padding: '4px 12px',
            fontWeight: 700,
            fontSize: 13,
          }}
        >
          <ExperimentOutlined /> 当前处于【练习 / 培训收银模式】：所有结账订单不计入营业报表、不扣减商品库存，小票自动标注“练习”水印！
        </div>
      )}

      {/* 第 10 阶段：副机断网临时离线收银模式强提示横幅 */}
      {lanStatus?.mode === 'client' && lanStatus.clientState !== 'online' && (
        <div
          style={{
            background: lanStatus.clientState === 'offline_degraded' ? '#ea580c' : '#2563eb',
            color: '#ffffff',
            textAlign: 'center',
            padding: '5px 14px',
            fontWeight: 600,
            fontSize: 13,
          }}
        >
          <DisconnectOutlined />{' '}
          {lanStatus.clientState === 'offline_degraded'
            ? `与收银主机连接已断开，已自动进入【临时离线收银模式】：使用本地缓存商品与价格正常收银，当前离线待上传订单 ${lanStatus.pendingOutboxCount} 笔（主机恢复后自动防重上传）`
            : `局域网副机状态：${lanStatus.clientStateMessage}`}
        </div>
      )}

      {/* 崩溃恢复横幅 */}
      {restoredBanner && (
        <Alert
          banner
          closable
          type="info"
          message="已自动为您恢复上次未结账的购物车商品！"
          onClose={dismissRestoredBanner}
        />
      )}

      {/* 顶部状态栏 */}
      <header
        style={{
          height: 52,
          background: 'var(--pos-header-bg)',
          color: 'var(--pos-header-text)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 16px',
          flexShrink: 0,
        }}
      >
        <Space size={12}>
          <span style={{ fontSize: 18, fontWeight: 700 }}>{session.store.name}</span>
          <Tag color="blue" style={{ margin: 0 }}>
            机号 {session.terminal.code}
          </Tag>
          {lanStatus?.mode === 'host' && (
            <Tag color="success" icon={<WifiOutlined />} style={{ margin: 0 }}>
              主机在线 ({lanStatus.connectedWsClientCount}副机)
              {lanStatus.pendingApprovalCount > 0 ? ` · ${lanStatus.pendingApprovalCount}待批` : ''}
            </Tag>
          )}
          {lanStatus?.mode === 'client' && (
            <Tag
              color={lanStatus.clientState === 'online' ? 'success' : 'warning'}
              icon={lanStatus.clientState === 'online' ? <WifiOutlined /> : <DisconnectOutlined />}
              style={{ margin: 0 }}
            >
              {lanStatus.clientState === 'online'
                ? '副机实时同步'
                : `离线收银(待传${lanStatus.pendingOutboxCount})`}
            </Tag>
          )}
          <Tag color="cyan" style={{ margin: 0 }}>
            {session.employee.name} ({session.employee.code})
          </Tag>
          {activeShift && (
            <Tag
              color="geekblue"
              style={{ margin: 0, cursor: 'pointer' }}
              onClick={() => {
                setOpeningCashYuan(Number(fenToYuanString(activeShift.openingCashFen)));
                setShiftCashOpen(true);
              }}
              title="点击登记或查看本班备用金"
            >
              本班 {activeShift.orderCount} 单 · 备用金 {fenToYuanString(activeShift.openingCashFen, true)}
            </Tag>
          )}
          <Badge
            status="success"
            text={
              <span style={{ color: '#cbd5e1', fontSize: 12 }}>
                {printerConfig.connectionType === 'simulator' ? '模拟打印' : printerConfig.target} ({printerConfig.paperWidth}mm)
              </span>
            }
          />
          {stockAlertDigest && stockAlertDigest.totalAttentionCount > 0 && (
            <Tag
              color="volcano"
              style={{ margin: 0, cursor: 'pointer' }}
              onClick={() => setStockAlertModalOpen(true)}
            >
              <BellOutlined /> 库存/效期预警 ({stockAlertDigest.totalAttentionCount})
            </Tag>
          )}
        </Space>

        <Space size={8}>
          <span style={{ fontFamily: 'Consolas, monospace', fontSize: 14 }}>
            {formatDateTime(nowMs)}
          </span>
          {canPractice && (
            <Switch
              size="small"
              checked={isPractice}
              onChange={setPracticeMode}
              checkedChildren="练习中"
              unCheckedChildren="正式"
            />
          )}
          <Button
            size="small"
            ghost
            icon={<DesktopOutlined />}
            onClick={() => {
              void invokeIpc('hardware:openCustomerDisplayWindow').then((r) => {
                if (r.ok && r.data.opened) {
                  message.success(
                    r.data.fullscreenOnSecondary
                      ? '已在第二显示器全屏打开副屏客显'
                      : '已打开副屏客显独立预览窗口（双屏环境将自动吸附副屏全屏）',
                  );
                }
              });
            }}
          >
            副屏客显
          </Button>
          <Button size="small" ghost icon={<BulbOutlined />} onClick={handleToggleTheme}>
            {isDark ? '浅色' : '深色'}
          </Button>
          <Button size="small" ghost icon={<KeyOutlined />} onClick={() => setPwdModalOpen(true)}>
            改密
          </Button>
          <Button
            size="small"
            ghost
            icon={<LockOutlined />}
            onClick={() => {
              invokeIpc('auth:lock').then((r) => {
                if (r.ok) setLocked(true);
              });
            }}
          >
            锁屏
          </Button>
          {canEnterAdmin && (
            <Button
              size="small"
              type="primary"
              icon={<SettingOutlined />}
              onClick={() => switchWorkspace('admin')}
            >
              后台管理
            </Button>
          )}
          <Button
            size="small"
            danger
            icon={<LogoutOutlined />}
            onClick={() => {
              invokeIpc('auth:logout').then(() => clearSession());
            }}
          >
            退出
          </Button>
        </Space>
      </header>

      {/* 主体横屏 60% / 40% 分栏 */}
      <main style={{ flex: 1, display: 'flex', gap: 12, padding: 12, minHeight: 0 }}>
        {/* 左侧 60%：扫码录入 + 购物车商品行 + 已享优惠明细 */}
        <section
          style={{
            flex: '0 0 60%',
            background: 'var(--pos-panel-bg)',
            border: '1px solid var(--pos-border)',
            borderRadius: 10,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* 顶部条码录入条 */}
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--pos-border)',
              display: 'flex',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <Input
              ref={scanInputRef}
              size="large"
              prefix={<BarcodeOutlined />}
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              onPressEnter={() => void handleBarcodeOrKeywordSubmit(scanInput)}
              placeholder="扫码枪扫码，或输入条码 / 拼音码 (kkkl) 按回车录入（按空格或 F12 结账）"
              style={{ fontSize: 16 }}
            />
            {lastLookupMs !== null && (
              <Tag color="success" style={{ margin: 0 }}>
                {lastLookupMs}ms
              </Tag>
            )}
            <Button icon={<AppstoreAddOutlined />} onClick={() => setQuickPanelOpen(true)}>
              无码/快捷
            </Button>
            {lines.length > 0 && (
              <Button danger icon={<DeleteOutlined />} onClick={handleClearCartConfirm}>
                清空
              </Button>
            )}
          </div>

          {/* 购物车表头 */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '44px 135px 1fr 80px 85px 85px 85px 95px',
              padding: '9px 14px',
              fontWeight: 700,
              fontSize: 13,
              borderBottom: '2px solid var(--pos-border)',
              color: 'var(--pos-subtext)',
            }}
          >
            <span>序号</span>
            <span>条码</span>
            <span>品名</span>
            <span>规格</span>
            <span style={{ textAlign: 'right' }}>单价</span>
            <span style={{ textAlign: 'center' }}>数量</span>
            <span style={{ textAlign: 'center' }}>优惠</span>
            <span style={{ textAlign: 'right' }}>小计</span>
          </div>

          {/* 购物车列表区 */}
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {calc.lines.length === 0 ? (
              <div
                style={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--pos-subtext)',
                }}
              >
                <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 6 }}>
                  购物车为空，请扫码或按 {hotkeys.search} 搜索商品开始收银
                </div>
                <div style={{ fontSize: 13 }}>
                  支持扫码枪直扫 · 电子秤称重码 · 一品多码 · 未知条码现场快速建档 · 无码快捷面板
                </div>
              </div>
            ) : (
              calc.lines.map((line) => {
                const selected = line.lineId === selectedLineId;
                const totalRowSaved = line.lineDiscountFen + line.allocDiscountFen;
                return (
                  <div
                    key={line.lineId}
                    onClick={() => selectLine(line.lineId)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '44px 135px 1fr 80px 85px 85px 85px 95px',
                      padding: '10px 14px',
                      fontSize: 15,
                      alignItems: 'center',
                      cursor: 'pointer',
                      borderBottom: '1px solid var(--pos-border)',
                      background: selected ? 'var(--pos-row-selected)' : 'transparent',
                      color: selected && isDark ? '#ffffff' : 'var(--pos-text)',
                    }}
                  >
                    <span>{line.lineNo}</span>
                    <span style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}>
                      {line.barcode}
                    </span>
                    <span style={{ fontWeight: 600 }}>
                      {line.isGift && <Tag color="magenta">赠</Tag>}
                      {line.productName}
                      {line.lineDiscountLabel && !line.isGift && (
                        <Tag color="orange" style={{ marginLeft: 6, fontSize: 11 }}>
                          {line.lineDiscountLabel}
                        </Tag>
                      )}
                    </span>
                    <span style={{ fontSize: 12 }}>{line.specText || '-'}</span>
                    <span style={{ textAlign: 'right' }}>
                      {line.effectiveUnitPriceFen !== line.retailPriceFen && (
                        <div
                          style={{
                            fontSize: 11,
                            textDecoration: 'line-through',
                            opacity: 0.65,
                          }}
                        >
                          {fenToYuanString(line.retailPriceFen)}
                        </div>
                      )}
                      {fenToYuanString(line.effectiveUnitPriceFen, true)}
                    </span>
                    <span style={{ textAlign: 'center', fontWeight: 700 }}>
                      {milliToQtyString(line.qtyMilli, line.itemType === 'weighted')}
                      {line.unitName ? <small style={{ fontWeight: 400 }}> {line.unitName}</small> : ''}
                    </span>
                    <span style={{ textAlign: 'center', fontSize: 12 }}>
                      {totalRowSaved > 0 ? (
                        <Tag color="volcano" style={{ margin: 0 }}>
                          -{fenToYuanString(totalRowSaved)}
                        </Tag>
                      ) : (
                        '-'
                      )}
                    </span>
                    <span style={{ textAlign: 'right', fontWeight: 700, color: '#dc2626' }}>
                      {fenToYuanString(line.finalAmountFen, true)}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {/* 实时促销凑单与买赠领赠品提醒条 */}
          {calc.promoHints.length > 0 && (
            <div
              style={{
                padding: '6px 14px',
                borderTop: '1px solid var(--pos-border)',
                background: isDark ? '#1e293b' : '#fffbeb',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 6,
              }}
            >
              <Space size={8} wrap>
                <GiftOutlined style={{ color: '#d97706' }} />
                {calc.promoHints.slice(0, 2).map((h) => (
                  <Space key={h.promotionId} size={4}>
                    <Tag color={h.kind === 'gift_available' ? 'success' : 'gold'} style={{ margin: 0 }}>
                      {h.message}
                    </Tag>
                    {h.kind === 'gift_available' && h.giftBarcode && (
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => void handleBarcodeOrKeywordSubmit(h.giftBarcode!)}
                      >
                        一键扫入赠品
                      </Button>
                    )}
                  </Space>
                ))}
              </Space>
              <Button size="small" type="link" onClick={() => void refreshPromotions()}>
                刷新活动
              </Button>
            </div>
          )}

          {/* 选中商品行快捷触控操作栏 + 已享优惠明细条 */}
          {selectedRawLine && (
            <div
              style={{
                padding: '8px 14px',
                borderTop: '1px solid var(--pos-border)',
                background: isDark ? '#0f172a' : '#f8fafc',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <Space size={6} wrap>
                <Typography.Text strong style={{ color: 'var(--pos-text)', fontSize: 13 }}>
                  当前行操作：
                </Typography.Text>
                {selectedRawLine.itemType !== 'weighted' ? (
                  <>
                    <Button size="small" onClick={() => stepSelectedQty(-1)}>
                      -1
                    </Button>
                    <Button size="small" onClick={() => stepSelectedQty(1)}>
                      +1
                    </Button>
                  </>
                ) : (
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<DashboardOutlined />}
                    onClick={() => {
                      void invokeIpc('hardware:readScaleWeight').then((r) => {
                        if (!r.ok) return showAppError(r.error);
                        updateLineQty(selectedRawLine.lineId, r.data.weightMilli);
                        playBeepSuccess(businessSettings.enableSound);
                        message.success(
                          `已从电子秤读取净重：${milliToQtyString(r.data.weightMilli, true)} kg`,
                        );
                      });
                    }}
                  >
                    电子秤读重
                  </Button>
                )}
                <Button
                  size="small"
                  icon={<EditOutlined />}
                  onClick={() => setQtyEditTargetId(selectedRawLine.lineId)}
                >
                  数量 (*)
                </Button>
                <Button
                  size="small"
                  icon={<PercentageOutlined />}
                  onClick={() => setPriceEditTargetId(selectedRawLine.lineId)}
                >
                  改价/打折 (/)
                </Button>
                <Button
                  size="small"
                  icon={<GiftOutlined />}
                  type={selectedRawLine.isGift ? 'primary' : 'default'}
                  onClick={() => void handleToggleGift(selectedRawLine.lineId)}
                >
                  {selectedRawLine.isGift ? '取消赠品' : '赠品'}
                </Button>
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => void handleDeleteLineWithAuth(selectedRawLine.lineId)}
                >
                  删行 (Del)
                </Button>
              </Space>

              {calc.discounts.length > 0 && (
                <Space size={4} wrap>
                  {calc.discounts.map((d, i) => (
                    <Tag color="green" key={i} style={{ margin: 0 }}>
                      {d.name}: -{fenToYuanString(d.amountFen, true)}
                    </Tag>
                  ))}
                </Space>
              )}
            </div>
          )}
        </section>

        {/* 右侧 40%：超大字号应收合计 + 会员卡面板 + 触摸屏大按钮阵列 */}
        <section style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          {/* 应收合计区（字号 >= 48px） */}
          <div
            style={{
              background: 'var(--pos-total-bg)',
              border: '2px solid var(--pos-total-border)',
              borderRadius: 10,
              padding: '14px 20px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--pos-subtext)' }}>
                应收合计（元）
              </div>
              <div style={{ fontSize: 13, color: 'var(--pos-subtext)', marginTop: 6 }}>
                共 <strong>{calc.displayPieceCount}</strong> 件 · 原价{' '}
                {fenToYuanString(calc.originalAmountFen, true)} · 已省{' '}
                <strong style={{ color: '#16a34a' }}>
                  {fenToYuanString(calc.totalSavedFen, true)}
                </strong>
              </div>
            </div>
            <div
              style={{
                fontSize: 54,
                fontWeight: 900,
                lineHeight: 1,
                color: 'var(--pos-total-price)',
                fontFamily: 'Consolas, "Microsoft YaHei", sans-serif',
              }}
            >
              {fenToYuanString(calc.payableAmountFen, true)}
            </div>
          </div>

          {/* 会员信息卡（点击或按 F2 绑定） */}
          <div
            onClick={() => setMemberModalOpen(true)}
            style={{
              background: 'var(--pos-panel-bg)',
              border: member ? '2px solid #f59e0b' : '1px solid var(--pos-border)',
              borderRadius: 10,
              padding: '12px 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              cursor: 'pointer',
            }}
          >
            <Space size={10}>
              <UserOutlined style={{ fontSize: 24, color: member ? '#d97706' : '#2563eb' }} />
              {member ? (
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15 }}>
                    {member.name}{' '}
                    <Tag color="gold">
                      {member.levelName} · {bpToFoldString(member.discountBp)}
                    </Tag>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--pos-subtext)' }}>
                    卡号 {member.cardNo} · 积分 <strong>{member.points}</strong> · 储值{' '}
                    <strong>{fenToYuanString(member.totalBalanceFen, true)}</strong>
                  </div>
                </div>
              ) : (
                <div>
                  <div style={{ fontWeight: 600, fontSize: 15 }}>点击或按 {hotkeys.member} 绑定会员</div>
                  <div style={{ fontSize: 12, color: 'var(--pos-subtext)' }}>
                    支持扫卡 / 手机号 / 手机后4位查询，也可现场注册新会员
                  </div>
                </div>
              )}
            </Space>
            <Tag color={member ? 'gold' : 'default'}>{member ? '更换/解绑' : '散客'}</Tag>
          </div>

          {/* 功能大按钮网格 */}
          <div
            style={{
              flex: 1,
              background: 'var(--pos-panel-bg)',
              border: '1px solid var(--pos-border)',
              borderRadius: 10,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
              <button
                type="button"
                className="pos-touch-btn"
                onClick={() => void openSearchWithKeyword('')}
              >
                <span><SearchOutlined /> 商品搜索</span>
                <span className="pos-hotkey-badge">{hotkeys.search} · 拼音/品名</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn"
                disabled={lines.length === 0}
                onClick={() => setSuspendOpen(true)}
              >
                <span><PauseCircleOutlined /> 挂单</span>
                <span className="pos-hotkey-badge">{hotkeys.suspend}</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn"
                onClick={() => setResumeOpen(true)}
              >
                <span>
                  <PlayCircleOutlined /> 取单{' '}
                  {suspendedCount > 0 && <Badge count={suspendedCount} style={{ marginLeft: 4 }} />}
                </span>
                <span className="pos-hotkey-badge">{hotkeys.resume}</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn"
                onClick={() => setQuickPanelOpen(true)}
              >
                <span><AppstoreAddOutlined /> 快捷/临时品</span>
                <span className="pos-hotkey-badge">无码商品录入</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn pos-touch-btn-warn"
                disabled={lines.length === 0}
                onClick={() => setOrderAdjOpen(true)}
              >
                <span><PercentageOutlined /> 整单折/议价</span>
                <span className="pos-hotkey-badge">{hotkeys.orderDiscount}</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn pos-touch-btn-warn"
                onClick={() => {
                  setRefundInitOrderNo(undefined);
                  setRefundModalOpen(true);
                }}
              >
                <span><RollbackOutlined /> 退货退款</span>
                <span className="pos-hotkey-badge">{hotkeys.refund} · 原单/无单</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn"
                onClick={() => {
                  setShiftInitialTab('shift');
                  setShiftModalOpen(true);
                }}
              >
                <span><SwapOutlined /> 交班 / 日结</span>
                <span className="pos-hotkey-badge">{hotkeys.shift} · 点钞对账</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn"
                onClick={() => {
                  setReprintOrderNo('');
                  setReprintModalOpen(true);
                }}
              >
                <span><PrinterOutlined /> 重打小票</span>
                <span className="pos-hotkey-badge">{hotkeys.reprint} · 带重打标识</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn pos-touch-btn-warn"
                onClick={() => setDrawerModalOpen(true)}
              >
                <span><InboxOutlined /> 开钱箱</span>
                <span className="pos-hotkey-badge">{hotkeys.openDrawer}</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn"
                onClick={() => {
                  setPriceQueryHit(null);
                  setPriceQueryInput('');
                  setPriceQueryOpen(true);
                  setTimeout(() => priceQueryInputRef.current?.focus(), 60);
                }}
              >
                <span><BarcodeOutlined /> 价格查询</span>
                <span className="pos-hotkey-badge">{hotkeys.priceQuery}</span>
              </button>

              <button type="button" className="pos-touch-btn" onClick={() => setHelpOpen(true)}>
                <span><QuestionCircleOutlined /> 快捷键帮助</span>
                <span className="pos-hotkey-badge">{hotkeys.help}</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn pos-touch-btn-warn"
                disabled={lines.length === 0}
                onClick={() => {
                  setCouponInputCode('');
                  setManualCouponYuan('');
                  setCouponModalOpen(true);
                  setTimeout(() => couponCodeInputRef.current?.focus(), 60);
                }}
              >
                <span>
                  <TagOutlined /> 优惠券核销{' '}
                  {appliedCoupons.length > 0 && (
                    <Badge count={appliedCoupons.length} style={{ marginLeft: 4 }} />
                  )}
                </span>
                <span className="pos-hotkey-badge">预制券码 / 手工券</span>
              </button>
            </div>

            <button
              type="button"
              className="pos-touch-btn pos-touch-btn-primary"
              disabled={lines.length === 0}
              onClick={() => setCheckoutOpen(true)}
            >
              <span>
                收 款 结 账 {lines.length > 0 ? fenToYuanString(calc.payableAmountFen, true) : ''}（{hotkeys.checkout} / 空格）
              </span>
            </button>
          </div>
        </section>
      </main>

      {/* 底部快捷键提示条 */}
      <footer
        style={{
          height: 36,
          background: 'var(--pos-footer-bg)',
          color: 'var(--pos-footer-text)',
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          padding: '0 16px',
          fontSize: 12,
          overflowX: 'auto',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <span><strong>{hotkeys.help}</strong> 帮助</span>
        <span><strong>{hotkeys.member}</strong> 会员</span>
        <span><strong>{hotkeys.search}</strong> 搜索</span>
        <span><strong>{hotkeys.suspend}/{hotkeys.resume}</strong> 挂/取单</span>
        <span><strong>*</strong> 改数量</span>
        <span><strong>/</strong> 单品改价</span>
        <span><strong>{hotkeys.orderDiscount}</strong> 整单折</span>
        <span><strong>{hotkeys.refund}</strong> 退货</span>
        <span><strong>{hotkeys.reprint}</strong> 重打</span>
        <span><strong>{hotkeys.openDrawer}</strong> 开钱箱</span>
        <span><strong>{hotkeys.shift}</strong> 交班/日结</span>
        <span><strong>{hotkeys.priceQuery}</strong> 查价</span>
        <span><strong>{hotkeys.checkout}/空格</strong> 结账</span>
        <span><strong>{hotkeys.lockScreen}</strong> 锁屏</span>
      </footer>

      {/* 1. 核心结账收款弹窗 */}
      <CheckoutModal
        open={checkoutOpen}
        cart={getSnapshot()}
        calc={calc}
        payMethods={payMethods}
        defaultPayMethod={businessSettings.defaultPayMethod}
        onClose={() => setCheckoutOpen(false)}
        onCompleted={() => {
          justSettledKeepDisplayRef.current = true;
          setCheckoutOpen(false);
          clearCartAndNewId(false);
          void initPosData();
          void invokeIpc('lan:getStatus').then((r) => {
            if (r.ok) setLanStatus(r.data);
          });
          setTimeout(() => scanInputRef.current?.focus(), 60);
        }}
      />

      {/* 2. F2 会员绑定弹窗 */}
      <MemberBindModal
        open={memberModalOpen}
        currentMember={member}
        onSelect={setMember}
        onClose={() => setMemberModalOpen(false)}
      />

      {/* 3. 快捷无码面板 & 临时商品弹窗 */}
      <QuickPanelModal
        open={quickPanelOpen}
        groups={quickGroups}
        onPickSkuBarcode={(bc) => void handleBarcodeOrKeywordSubmit(bc)}
        onAddTemp={(name, priceFen, qtyMilli) => {
          playBeepSuccess(businessSettings.enableSound);
          addTempProduct({ name, priceFen, qtyMilli });
        }}
        onClose={() => setQuickPanelOpen(false)}
      />

      {/* 4. 未知条码现场快速建档弹窗 */}
      <UnknownBarcodeModal
        barcode={unknownBarcode}
        onCreated={(hit) => {
          playBeepSuccess(businessSettings.enableSound);
          handleAddHitWithStockHint(hit);
        }}
        onClose={() => setUnknownBarcode(null)}
      />

      {/* 5. 数量修改 / 单品改价 / 整单调价弹窗 */}
      <QtyEditModal
        line={lines.find((l) => l.lineId === qtyEditTargetId) ?? null}
        onConfirm={(qtyMilli) => {
          if (qtyEditTargetId) updateLineQty(qtyEditTargetId, qtyMilli);
        }}
        onClose={() => setQtyEditTargetId(null)}
      />

      <LinePriceAdjustModal
        line={lines.find((l) => l.lineId === priceEditTargetId) ?? null}
        onApply={(patch) => {
          if (priceEditTargetId) applyLineManualPrice(priceEditTargetId, patch);
        }}
        onClose={() => setPriceEditTargetId(null)}
      />

      <OrderAdjustModal
        open={orderAdjOpen}
        currentSubtotalFen={calc.lines.reduce((s, l) => s + l.subtotalAfterLineDiscountFen, 0)}
        currentAdj={orderAdjustment}
        onApply={setOrderAdjustment}
        onClose={() => setOrderAdjOpen(false)}
      />

      {/* 6. F4 挂单 & F5 取单弹窗 */}
      <SuspendInputModal
        open={suspendOpen}
        cart={getSnapshot()}
        onSuspended={() => {
          clearCartAndNewId(false);
          setSuspendedCount(suspendedCount + 1);
        }}
        onClose={() => setSuspendOpen(false)}
      />

      <ResumeListModal
        open={resumeOpen}
        warnMinutes={businessSettings.suspendWarnMinutes}
        hasActiveCart={lines.length > 0}
        onResumed={(snapshot, remaining) => {
          loadSnapshot(snapshot);
          setSuspendedCount(remaining);
        }}
        onCountChange={setSuspendedCount}
        onClose={() => setResumeOpen(false)}
      />

      {/* 7. F8 重打小票弹窗 */}
      <Modal
        open={reprintModalOpen}
        title="重打销售小票 (F8)"
        okText="立即重打 (Enter)"
        onOk={() => void handleReprintSubmit()}
        onCancel={() => setReprintModalOpen(false)}
        width={440}
      >
        <Typography.Paragraph type="secondary">
          留空直接回车将重打本台收银机的<strong>上一笔订单</strong>；也可扫描或输入指定订单号重打（小票自动标注「重打小票」字样）。
        </Typography.Paragraph>
        <Input
          autoFocus
          size="large"
          value={reprintOrderNo}
          onChange={(e) => setReprintOrderNo(e.target.value)}
          onPressEnter={() => void handleReprintSubmit()}
          placeholder="留空重打上一单，或输入 15 位订单号"
        />
      </Modal>

      <Modal
        open={Boolean(receiptPreview)}
        title={receiptPreview?.title ?? '小票预览'}
        onCancel={() => setReceiptPreview(null)}
        footer={<Button type="primary" onClick={() => setReceiptPreview(null)}>关闭 (Esc)</Button>}
        width={520}
      >
        {receiptPreview && <pre className="receipt-preview-box">{receiptPreview.text}</pre>}
      </Modal>

      {/* 7.5 第 4 阶段：F7 退货弹窗 & F10 交接班/日结弹窗 */}
      <RefundModal
        open={refundModalOpen}
        initialOrderNo={refundInitOrderNo}
        payMethods={payMethods}
        isPractice={isPractice}
        onClose={() => setRefundModalOpen(false)}
        onCompleted={(title, previewText) => {
          setRefundModalOpen(false);
          void initPosData();
          setReceiptPreview({ title, text: previewText });
        }}
      />

      <ShiftAndSettlementModal
        open={shiftModalOpen}
        initialTab={shiftInitialTab}
        onClose={() => setShiftModalOpen(false)}
        onOpenRefundForOrder={(orderNo) => {
          setShiftModalOpen(false);
          setRefundInitOrderNo(orderNo);
          setRefundModalOpen(true);
        }}
        onShowPreview={(title, text) => {
          setReceiptPreview({ title, text });
        }}
        onHandoverCompleted={(shiftNo, previewText) => {
          setShiftModalOpen(false);
          setActiveShift(null);
          setHandoverSlip({ shiftNo, text: previewText });
        }}
      />

      <Modal
        open={Boolean(handoverSlip)}
        title={`交接班完成 — 班次单号 ${handoverSlip?.shiftNo ?? ''}`}
        closable={false}
        maskClosable={false}
        width={540}
        footer={
          <Space>
            <Button
              onClick={() => {
                setHandoverSlip(null);
                setShiftInitialTab('settlement');
                setShiftModalOpen(true);
              }}
            >
              继续执行今日营业日结
            </Button>
            <Button
              type="primary"
              danger
              icon={<LogoutOutlined />}
              onClick={() => {
                setHandoverSlip(null);
                invokeIpc('auth:logout').then(() => clearSession());
              }}
            >
              完成交班并退出账号（换班登录）
            </Button>
          </Space>
        }
      >
        {handoverSlip && <pre className="receipt-preview-box">{handoverSlip.text}</pre>}
      </Modal>

      {/* 8. F3 商品极速搜索弹窗 */}
      <Modal
        open={searchModalOpen}
        title={
          <Space>
            <span>商品检索（内存索引共 {searchStats.totalSkus} 个 SKU）</span>
            <Tag color="green">耗时 {searchStats.elapsedMs} ms</Tag>
          </Space>
        }
        width={760}
        onCancel={() => setSearchModalOpen(false)}
        footer={
          <Typography.Text type="secondary">
            键盘操作：↑ / ↓ 选择商品行，Enter 加入购物车，Esc 关闭窗口
          </Typography.Text>
        }
      >
        <Input
          ref={searchInputRef}
          size="large"
          prefix={<SearchOutlined />}
          placeholder="输入条码尾号 / 拼音首字母（如 kkkl） / 商品名称实时检索"
          value={searchKeyword}
          onChange={(e) => {
            const v = e.target.value;
            setSearchKeyword(v);
            invokeIpc('product:fastSearch', { keyword: v, limit: 40 }).then((r) => {
              if (r.ok) {
                setSearchResults(r.data.items);
                setSearchHighlightIdx(0);
                setSearchStats({
                  elapsedMs: r.data.elapsedMs,
                  totalSkus: r.data.totalIndexedSkus,
                });
              }
            });
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSearchHighlightIdx((i) => Math.min(searchResults.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSearchHighlightIdx((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter' && searchResults[searchHighlightIdx]) {
              e.preventDefault();
              playBeepSuccess(businessSettings.enableSound);
              handleAddHitWithStockHint(searchResults[searchHighlightIdx]);
              setSearchModalOpen(false);
            }
          }}
          style={{ marginBottom: 12 }}
        />

        <Table
          rowKey="skuId"
          size="small"
          pagination={false}
          scroll={{ y: 340 }}
          dataSource={searchResults}
          onRow={(record, index) => ({
            onClick: () => {
              playBeepSuccess(businessSettings.enableSound);
              handleAddHitWithStockHint(record);
              setSearchModalOpen(false);
            },
            style: {
              cursor: 'pointer',
              background: index === searchHighlightIdx ? '#dbeafe' : undefined,
            },
          })}
          columns={[
            { title: '条码', dataIndex: 'primaryBarcode', width: 145 },
            { title: '商品名称', dataIndex: 'name' },
            { title: '规格', dataIndex: 'specText', width: 100 },
            { title: '拼音', dataIndex: 'pinyin', width: 95 },
            {
              title: '零售价',
              dataIndex: 'retailPrice',
              width: 95,
              align: 'right',
              render: (v: number) => <strong>{fenToYuanString(v, true)}</strong>,
            },
            {
              title: '库存',
              key: 'stock',
              width: 85,
              align: 'right',
              render: (_, r) => milliToQtyString(r.currentStockQty, r.productType === 'weighted'),
            },
          ]}
        />
      </Modal>

      {/* 9. F11 查价弹窗 */}
      <Modal
        open={priceQueryOpen}
        title="商品价格与库存快速查询（不加入购物车）"
        width={540}
        onCancel={() => setPriceQueryOpen(false)}
        footer={<Button onClick={() => setPriceQueryOpen(false)}>关闭 (Esc)</Button>}
      >
        <Input.Search
          ref={priceQueryInputRef}
          size="large"
          enterButton="查询"
          placeholder="请扫描商品条码查看价格"
          value={priceQueryInput}
          onChange={(e) => setPriceQueryInput(e.target.value)}
          onSearch={(v) => {
            if (!v.trim()) return;
            invokeIpc('product:lookupBarcode', { barcode: v.trim() }).then((r) => {
              if (r.ok && r.data.hit) {
                playBeepSuccess(businessSettings.enableSound);
                setPriceQueryHit(r.data.hit);
                setPriceQueryMs(r.data.elapsedMs);
              } else {
                playBeepError(businessSettings.enableSound);
                setPriceQueryHit(null);
                message.warning(`未查询到条码「${v}」对应的商品`);
              }
              setPriceQueryInput('');
            });
          }}
          style={{ marginBottom: 16 }}
        />
        {priceQueryHit && (
          <Descriptions bordered column={2} size="small">
            <Descriptions.Item label="商品名称" span={2}>
              <strong style={{ fontSize: 16 }}>{priceQueryHit.name}</strong>
            </Descriptions.Item>
            <Descriptions.Item label="主条码">{priceQueryHit.primaryBarcode}</Descriptions.Item>
            <Descriptions.Item label="查询耗时">{priceQueryMs} ms</Descriptions.Item>
            <Descriptions.Item label="零售价">
              <span style={{ fontSize: 20, fontWeight: 800, color: '#dc2626' }}>
                {fenToYuanString(priceQueryHit.retailPrice, true)}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="会员价">
              {priceQueryHit.memberPrice !== null
                ? fenToYuanString(priceQueryHit.memberPrice, true)
                : '无单独会员价'}
            </Descriptions.Item>
            <Descriptions.Item label="规格 / 单位">
              {priceQueryHit.specText || '-'} / {priceQueryHit.unitName || '-'}
            </Descriptions.Item>
            <Descriptions.Item label="当前库存">
              {milliToQtyString(
                priceQueryHit.currentStockQty,
                priceQueryHit.productType === 'weighted',
              )}
            </Descriptions.Item>
          </Descriptions>
        )}
      </Modal>

      {/* 10. 本班备用金登记弹窗 */}
      <Modal
        open={shiftCashOpen}
        title={`当前班次信息 — ${activeShift?.shiftNo ?? ''}`}
        okText="保存备用金"
        onOk={() => void handleSaveOpeningCash()}
        onCancel={() => setShiftCashOpen(false)}
        width={420}
      >
        {activeShift && (
          <>
            <Descriptions bordered size="small" column={1} style={{ marginBottom: 14 }}>
              <Descriptions.Item label="开班时间">{formatDateTime(activeShift.startAt)}</Descriptions.Item>
              <Descriptions.Item label="本班已完成单数">{activeShift.orderCount} 单</Descriptions.Item>
              <Descriptions.Item label="本班累计收款">
                {fenToYuanString(activeShift.salesAmountFen, true)}
              </Descriptions.Item>
            </Descriptions>
            <InputNumber
              size="large"
              min={0}
              precision={2}
              disabled={activeShift.orderCount > 0}
              value={openingCashYuan}
              onChange={(v) => setOpeningCashYuan(v ?? 0)}
              addonBefore="本班钱箱备用金 ¥"
              style={{ width: '100%' }}
            />
          </>
        )}
      </Modal>

      {/* 11. F1 帮助、F9 开钱箱、修改密码弹窗 */}
      <Modal
        open={helpOpen}
        title="收银员键盘快捷键速查表"
        onCancel={() => setHelpOpen(false)}
        footer={<Button type="primary" onClick={() => setHelpOpen(false)}>知道了 (Esc)</Button>}
        width={620}
      >
        <Descriptions bordered size="small" column={2}>
          <Descriptions.Item label="Enter">确认 / 添加商品</Descriptions.Item>
          <Descriptions.Item label="+ / -">当前行数量加 / 减 1</Descriptions.Item>
          <Descriptions.Item label="*">修改商品数量</Descriptions.Item>
          <Descriptions.Item label="/">单品改价 / 折扣</Descriptions.Item>
          <Descriptions.Item label="Delete">删除当前商品行</Descriptions.Item>
          <Descriptions.Item label="↑ / ↓">上下选择购物车行</Descriptions.Item>
          <Descriptions.Item label={hotkeys.help}>打开帮助</Descriptions.Item>
          <Descriptions.Item label={hotkeys.member}>会员查询/新增</Descriptions.Item>
          <Descriptions.Item label={hotkeys.search}>商品模糊搜索</Descriptions.Item>
          <Descriptions.Item label={`${hotkeys.suspend} / ${hotkeys.resume}`}>挂单 / 取单</Descriptions.Item>
          <Descriptions.Item label={hotkeys.orderDiscount}>整单折扣/议价</Descriptions.Item>
          <Descriptions.Item label={hotkeys.refund}>退货退款管理</Descriptions.Item>
          <Descriptions.Item label={hotkeys.reprint}>重打小票</Descriptions.Item>
          <Descriptions.Item label={hotkeys.openDrawer}>手动弹开钱箱</Descriptions.Item>
          <Descriptions.Item label={hotkeys.shift}>当班查询/交接班/日结</Descriptions.Item>
          <Descriptions.Item label={hotkeys.priceQuery}>价格查询</Descriptions.Item>
          <Descriptions.Item label={`${hotkeys.checkout} / 空格`}>收款结账</Descriptions.Item>
          <Descriptions.Item label={hotkeys.lockScreen}>一键锁屏</Descriptions.Item>
        </Descriptions>
      </Modal>

      <Modal
        open={drawerModalOpen}
        title="手动弹开钱箱"
        okText="弹开钱箱 (Enter)"
        confirmLoading={drawerLoading}
        onOk={() => void executeOpenDrawer()}
        onCancel={() => setDrawerModalOpen(false)}
      >
        <Select
          size="large"
          style={{ width: '100%' }}
          value={drawerReason}
          onChange={setDrawerReason}
          options={[
            { value: '日常备零/兑零', label: '日常备零 / 顾客兑换零钱' },
            { value: '盘点备用金', label: '班中清点备用金' },
            { value: '找零核对', label: '找零异议现场核对' },
          ]}
        />
      </Modal>

      <Modal
        open={pwdModalOpen}
        title="修改本人登录密码"
        okText="保存新密码"
        onOk={() => void handleChangeOwnPwd()}
        onCancel={() => setPwdModalOpen(false)}
        destroyOnClose
      >
        <Form form={pwdForm} layout="vertical">
          <Form.Item name="oldPassword" label="原密码" rules={[{ required: true }]}>
            <Input.Password size="large" />
          </Form.Item>
          <Form.Item name="newPassword" label="新密码（至少 4 位）" rules={[{ required: true }, { min: 4 }]}>
            <Input.Password size="large" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={couponModalOpen}
        title="代金券 / 优惠券核销"
        onCancel={() => setCouponModalOpen(false)}
        footer={
          <Button type="primary" onClick={() => setCouponModalOpen(false)}>
            完成 (Esc)
          </Button>
        }
        width={540}
      >
        <div style={{ marginBottom: 14 }}>
          <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
            方式一：扫描或输入后台预制代金券码（自动校验面额、门槛与有效期）
          </Typography.Text>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              ref={couponCodeInputRef}
              size="large"
              placeholder="请扫描或输入代金券码（如 CP88888888）"
              value={couponInputCode}
              onChange={(e) => setCouponInputCode(e.target.value)}
              onPressEnter={() => {
                const code = couponInputCode.trim();
                if (!code) return;
                setVerifyingCoupon(true);
                void invokeIpc('promotion:verifyCouponForPos', {
                  code,
                  currentSubtotalFen: calc.beforeRoundingFen + calc.couponDiscountFen,
                }).then((res) => {
                  setVerifyingCoupon(false);
                  if (!res.ok) {
                    playBeepError(businessSettings.enableSound);
                    showAppError(res.error);
                    return;
                  }
                  playBeepSuccess(businessSettings.enableSound);
                  addAppliedCoupon(res.data);
                  setCouponInputCode('');
                  message.success(`已应用优惠券：${res.data.name}`);
                });
              }}
            />
            <Button
              size="large"
              type="primary"
              loading={verifyingCoupon}
              onClick={() => {
                const code = couponInputCode.trim();
                if (!code) {
                  message.warning('请输入代金券码');
                  return;
                }
                setVerifyingCoupon(true);
                void invokeIpc('promotion:verifyCouponForPos', {
                  code,
                  currentSubtotalFen: calc.beforeRoundingFen + calc.couponDiscountFen,
                }).then((res) => {
                  setVerifyingCoupon(false);
                  if (!res.ok) {
                    playBeepError(businessSettings.enableSound);
                    showAppError(res.error);
                    return;
                  }
                  playBeepSuccess(businessSettings.enableSound);
                  addAppliedCoupon(res.data);
                  setCouponInputCode('');
                  message.success(`已应用优惠券：${res.data.name}`);
                });
              }}
            >
              校验用券
            </Button>
          </Space.Compact>
        </div>

        <div style={{ marginBottom: 14 }}>
          <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
            方式二：手工录入纸质优惠券立减面额（需打折权限或店长授权）
          </Typography.Text>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              size="large"
              prefix="¥"
              placeholder="输入立减面额（元），如 5.00"
              value={manualCouponYuan}
              onChange={(e) => setManualCouponYuan(e.target.value)}
            />
            <Button
              size="large"
              onClick={async () => {
                let faceFen = 0;
                try {
                  faceFen = yuanToFen(manualCouponYuan);
                } catch (err) {
                  message.error(err instanceof Error ? err.message : '金额格式不正确');
                  return;
                }
                if (faceFen <= 0) {
                  message.warning('手工券面额必须大于 0');
                  return;
                }

                let authorizerId: number | null = null;
                if (!hasPermission(session.permissions, 'pos.discount', session.isOwner)) {
                  const auth = await requestSupervisorAuth({
                    title: `手工录入优惠券减免 ¥${fenToYuanString(faceFen)}`,
                    requiredPermission: 'pos.discount',
                    defaultReason: '核销纸质活动优惠券',
                  });
                  if (!auth) return;
                  authorizerId = auth.authorizerId;
                }

                const manualCode = `MANUAL-${generateUuidV7().slice(-6).toUpperCase()}`;
                addAppliedCoupon({
                  couponId: null,
                  code: manualCode,
                  name: `手工优惠券(¥${fenToYuanString(faceFen)})`,
                  faceAmountFen: faceFen,
                  minAmountFen: 0,
                  isManual: true,
                  authorizerId,
                });
                setManualCouponYuan('');
                playBeepSuccess(businessSettings.enableSound);
                message.success(`已添加手工优惠券 ¥${fenToYuanString(faceFen)}`);
              }}
            >
              应用手工券
            </Button>
          </Space.Compact>
        </div>

        {appliedCoupons.length > 0 && (
          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
              本单已应用的优惠券（结账时自动按比例分摊并核销）：
            </Typography.Text>
            <Space direction="vertical" style={{ width: '100%' }}>
              {appliedCoupons.map((cp) => (
                <div
                  key={cp.code}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '8px 12px',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: 6,
                  }}
                >
                  <div>
                    <Tag color={cp.isManual ? 'orange' : 'blue'}>{cp.code}</Tag>
                    <Typography.Text strong>{cp.name}</Typography.Text>
                    {cp.minAmountFen > 0 && (
                      <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
                        (满 ¥{fenToYuanString(cp.minAmountFen)} 可用)
                      </Typography.Text>
                    )}
                  </div>
                  <Button
                    size="small"
                    danger
                    type="link"
                    onClick={() => removeAppliedCoupon(cp.code)}
                  >
                    移除
                  </Button>
                </div>
              ))}
            </Space>
          </div>
        )}
      </Modal>

      <Modal
        open={stockAlertModalOpen}
        title="收银台库存不足与保质期预警提醒"
        onCancel={() => setStockAlertModalOpen(false)}
        footer={
          <Button type="primary" onClick={() => setStockAlertModalOpen(false)}>
            知道了 (Esc)
          </Button>
        }
      >
        {stockAlertDigest && (
          <>
            <Space wrap style={{ marginBottom: 12 }}>
              <Tag color="error">已过期：{stockAlertDigest.expiredCount} 种</Tag>
              <Tag color="warning">保质期临期：{stockAlertDigest.nearExpiryCount} 种</Tag>
              <Tag color="volcano">低于安全库存：{stockAlertDigest.lowStockCount} 种</Tag>
            </Space>
            <Table
              rowKey="skuId"
              size="small"
              pagination={false}
              dataSource={stockAlertDigest.topItems}
              columns={[
                { title: '条码', dataIndex: 'barcode', width: 135 },
                { title: '商品名称', dataIndex: 'productName' },
                { title: '提醒说明', dataIndex: 'detailText' },
              ]}
            />
          </>
        )}
      </Modal>
    </div>
  );
};

