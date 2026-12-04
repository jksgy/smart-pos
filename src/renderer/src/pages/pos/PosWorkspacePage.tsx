/**
 * 收银前台主界面（横屏 60% / 40% 经典高对比度大按钮布局）
 *
 * 第 1~2 阶段已实装：
 * - 全局 USB 扫码枪自动捕获 + 顶部条码/编码/拼音首字母极速录入框（微秒级响应耗时展示）；
 * - F3 商品模糊搜索弹窗（支持键盘 ↑ / ↓ 选行、Enter 录入）；
 * - F11 价格查询弹窗（仅查价、看库存与会员价，不入购物车）；
 * - 称重 13/18 位条码自动解析反算重量与总价；
 * - 购物车基础列表预览（+ / - / Delete 调整行，第 3 阶段将接入挂单、持久化与结账收银闭环）；
 * - F1 快捷键速查、F6 折扣权限与店长单次授权、F9 开钱箱审计、测试小票预览、Ctrl+L 锁屏。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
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
} from '@ant-design/icons';
import {
  bpToFoldString,
  calcLineAmount,
  fenToYuanString,
  foldToBp,
  milliToQtyString,
} from '@shared/money';
import { canApplyDiscount, hasPermission } from '@shared/permissions';
import type { PosSkuHitDTO } from '@shared/types/product';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';
import { useBarcodeScanner } from '../../hooks/useBarcodeScanner';
import { useAppStore } from '../../stores/app-store';
import { playBeepError, playBeepSuccess } from '../../utils/sound';

interface PreviewCartLine {
  lineKey: string;
  skuId: number;
  barcode: string;
  name: string;
  specText: string;
  unitName: string;
  isWeighted: boolean;
  unitPriceFen: number;
  qtyMilli: number;
  subtotalFen: number;
}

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

  const canEnterAdmin = useHasPermission('admin.access');

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [scanInput, setScanInput] = useState('');
  const [lastLookupMs, setLastLookupMs] = useState<number | null>(null);
  const [cartLines, setCartLines] = useState<PreviewCartLine[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number>(-1);

  // F3 商品搜索弹窗状态
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchResults, setSearchResults] = useState<PosSkuHitDTO[]>([]);
  const [searchHighlightIdx, setSearchHighlightIdx] = useState(0);
  const [searchStats, setSearchStats] = useState<{ elapsedMs: number; totalSkus: number }>({
    elapsedMs: 0,
    totalSkus: 0,
  });

  // F11 价格查询弹窗状态
  const [priceQueryOpen, setPriceQueryOpen] = useState(false);
  const [priceQueryInput, setPriceQueryInput] = useState('');
  const [priceQueryHit, setPriceQueryHit] = useState<PosSkuHitDTO | null>(null);
  const [priceQueryMs, setPriceQueryMs] = useState<number | null>(null);

  // 其他功能弹窗
  const [helpOpen, setHelpOpen] = useState(false);
  const [drawerModalOpen, setDrawerModalOpen] = useState(false);
  const [drawerReason, setDrawerReason] = useState('日常备零/兑零');
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [discountModalOpen, setDiscountModalOpen] = useState(false);
  const [targetFold, setTargetFold] = useState<number>(8.5);
  const [receiptPreview, setReceiptPreview] = useState<{ text: string; path: string } | null>(null);
  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [pwdForm] = Form.useForm<{ oldPassword: string; newPassword: string }>();

  const scanInputRef = useRef<InputRef>(null);
  const searchInputRef = useRef<InputRef>(null);
  const priceQueryInputRef = useRef<InputRef>(null);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  /** 将命中的商品加入购物车列表（遵循系统设置“重复扫码合并行”开关） */
  const appendHitToCart = useCallback(
    (hit: PosSkuHitDTO) => {
      const isWeighted = hit.productType === 'weighted';
      const addQty = hit.weightedParsed ? hit.weightedParsed.weightMilli : 1000;
      const fixedAmount = hit.weightedParsed?.amountFen;

      setCartLines((prev) => {
        if (!isWeighted && businessSettings.mergeDuplicateScan) {
          const existIdx = prev.findIndex((l) => l.skuId === hit.skuId && !l.isWeighted);
          if (existIdx >= 0) {
            const next = [...prev];
            const target = next[existIdx]!;
            const nextQty = target.qtyMilli + addQty;
            next[existIdx] = {
              ...target,
              qtyMilli: nextQty,
              subtotalFen: calcLineAmount(target.unitPriceFen, nextQty),
            };
            setSelectedIdx(existIdx);
            return next;
          }
        }

        const newLine: PreviewCartLine = {
          lineKey: `${hit.skuId}-${Date.now()}-${Math.random()}`,
          skuId: hit.skuId,
          barcode: hit.matchedBarcode || hit.primaryBarcode,
          name: hit.name,
          specText: hit.specText,
          unitName: hit.unitName,
          isWeighted,
          unitPriceFen: hit.retailPrice,
          qtyMilli: addQty,
          subtotalFen: fixedAmount ?? calcLineAmount(hit.retailPrice, addQty),
        };
        const next = [...prev, newLine];
        setSelectedIdx(next.length - 1);
        return next;
      });
    },
    [businessSettings.mergeDuplicateScan],
  );

  /** 打开 F3 搜索弹窗并执行高速检索 */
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

  /** 处理扫码枪或顶部输入框提交 */
  const handleBarcodeOrKeywordSubmit = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;
      setScanInput('');

      // 1. 先尝试精确条码 / 电子秤称重码 O(1) 查找
      const lookupRes = await invokeIpc('product:lookupBarcode', { barcode: text });
      if (lookupRes.ok && lookupRes.data.hit) {
        playBeepSuccess(businessSettings.enableSound);
        setLastLookupMs(lookupRes.data.elapsedMs);
        appendHitToCart(lookupRes.data.hit);
        return;
      }

      // 2. 若包含字母/中文（如拼音首字母 kkkl），自动转入模糊搜索
      if (!/^\d{8,18}$/.test(text)) {
        const searchRes = await invokeIpc('product:fastSearch', { keyword: text, limit: 30 });
        if (searchRes.ok && searchRes.data.items.length === 1) {
          playBeepSuccess(businessSettings.enableSound);
          setLastLookupMs(searchRes.data.elapsedMs);
          appendHitToCart(searchRes.data.items[0]!);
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

      // 3. 未找到商品：警告音 + 明确提示
      playBeepError(businessSettings.enableSound);
      Modal.warning({
        title: `未找到条码或商品「${text}」`,
        content: '请核对条码是否已建档，或按 F3 通过商品名称模糊查找（第 3 阶段将支持收银台现场一键建档）。',
        okText: '知道了 (Enter)',
      });
    },
    [appendHitToCart, businessSettings.enableSound],
  );

  const anyModalOpen =
    helpOpen ||
    drawerModalOpen ||
    discountModalOpen ||
    pwdModalOpen ||
    searchModalOpen ||
    priceQueryOpen ||
    Boolean(receiptPreview);

  // 全局扫码枪捕获（即使输入框未聚焦也能毫秒级识别扫码）
  useBarcodeScanner({
    enabled: Boolean(session && !session.locked && !anyModalOpen),
    onScan: (code) => {
      void handleBarcodeOrKeywordSubmit(code);
    },
  });

  // 收银台键盘快捷键监听（F1 / F3 / F6 / F9 / F11 / ↑ / ↓ / + / - / Delete）
  useEffect(() => {
    if (!session || session.locked) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (anyModalOpen) return;
      const activeTag = (document.activeElement?.tagName ?? '').toLowerCase();
      const inInput = activeTag === 'input' || activeTag === 'textarea';
      const keyUpper = e.key.toUpperCase();

      if (keyUpper === hotkeys.help.toUpperCase()) {
        e.preventDefault();
        setHelpOpen(true);
      } else if (keyUpper === hotkeys.search.toUpperCase()) {
        e.preventDefault();
        void openSearchWithKeyword('');
      } else if (keyUpper === hotkeys.priceQuery.toUpperCase()) {
        e.preventDefault();
        setPriceQueryHit(null);
        setPriceQueryInput('');
        setPriceQueryOpen(true);
        setTimeout(() => priceQueryInputRef.current?.focus(), 60);
      } else if (keyUpper === hotkeys.openDrawer.toUpperCase()) {
        e.preventDefault();
        setDrawerModalOpen(true);
      } else if (keyUpper === hotkeys.orderDiscount.toUpperCase()) {
        e.preventDefault();
        setDiscountModalOpen(true);
      } else if (!inInput && cartLines.length > 0) {
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedIdx((i) => Math.max(0, i - 1));
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedIdx((i) => Math.min(cartLines.length - 1, i + 1));
        } else if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          setCartLines((prev) =>
            prev.map((l, idx) => {
              if (idx !== selectedIdx || l.isWeighted) return l;
              const q = l.qtyMilli + 1000;
              return { ...l, qtyMilli: q, subtotalFen: calcLineAmount(l.unitPriceFen, q) };
            }),
          );
        } else if (e.key === '-') {
          e.preventDefault();
          setCartLines((prev) =>
            prev.map((l, idx) => {
              if (idx !== selectedIdx || l.isWeighted || l.qtyMilli <= 1000) return l;
              const q = l.qtyMilli - 1000;
              return { ...l, qtyMilli: q, subtotalFen: calcLineAmount(l.unitPriceFen, q) };
            }),
          );
        } else if (e.key === 'Delete') {
          e.preventDefault();
          setCartLines((prev) => {
            const next = prev.filter((_, idx) => idx !== selectedIdx);
            setSelectedIdx(Math.min(selectedIdx, next.length - 1));
            return next;
          });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session, hotkeys, anyModalOpen, cartLines.length, selectedIdx, openSearchWithKeyword]);

  if (!session) return null;

  const isDark = businessSettings.posTheme === 'dark';
  const totalPayableFen = cartLines.reduce((sum, l) => sum + l.subtotalFen, 0);
  const totalPieceDisplay = cartLines.reduce(
    (sum, l) => sum + (l.isWeighted ? 1 : Math.round(l.qtyMilli / 1000)),
    0,
  );

  const handleSearchKeywordChange = async (val: string): Promise<void> => {
    setSearchKeyword(val);
    const res = await invokeIpc('product:fastSearch', { keyword: val, limit: 40 });
    if (res.ok) {
      setSearchResults(res.data.items);
      setSearchHighlightIdx(0);
      setSearchStats({
        elapsedMs: res.data.elapsedMs,
        totalSkus: res.data.totalIndexedSkus,
      });
    }
  };

  const handlePriceQueryExec = async (code: string): Promise<void> => {
    if (!code.trim()) return;
    const res = await invokeIpc('product:lookupBarcode', { barcode: code.trim() });
    if (res.ok && res.data.hit) {
      playBeepSuccess(businessSettings.enableSound);
      setPriceQueryHit(res.data.hit);
      setPriceQueryMs(res.data.elapsedMs);
    } else {
      playBeepError(businessSettings.enableSound);
      setPriceQueryHit(null);
      message.warning(`未查询到条码「${code}」对应的在售商品`);
    }
    setPriceQueryInput('');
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

  const handleLock = async (): Promise<void> => {
    const res = await invokeIpc('auth:lock');
    if (res.ok) setLocked(true);
  };

  const handleLogout = async (): Promise<void> => {
    await invokeIpc('auth:logout');
    clearSession();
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

  const handleVerifyDiscount = async (): Promise<void> => {
    const bp = foldToBp(targetFold);
    const hasPerm = hasPermission(session.permissions, 'pos.discount', session.isOwner);
    const withinLimit = canApplyDiscount(
      session.employee.effectiveMaxDiscountBp,
      bp,
      session.isOwner,
    );

    if (hasPerm && withinLimit) {
      playBeepSuccess(businessSettings.enableSound);
      message.success(`权限校验通过：您的账号可直接执行 ${bpToFoldString(bp)}`);
      setDiscountModalOpen(false);
      return;
    }

    playBeepError(businessSettings.enableSound);
    const auth = await requestSupervisorAuth({
      title: `整单打折 (${bpToFoldString(bp)})`,
      requiredPermission: 'pos.discount',
      requiredDiscountBp: bp,
      defaultReason: `申请整单 ${bpToFoldString(bp)}`,
    });
    if (auth) {
      message.success(
        `已由「${auth.authorizerName}（${auth.roleName}）」现场授权放行 ${bpToFoldString(bp)}！`,
      );
      setDiscountModalOpen(false);
    }
  };

  const handleTestPrint = async (): Promise<void> => {
    const res = await invokeIpc('hardware:testPrint');
    if (!res.ok) return showAppError(res.error);
    playBeepSuccess(businessSettings.enableSound);
    setReceiptPreview({ text: res.data.previewText, path: res.data.filePath });
  };

  const handleChangeOwnPwd = async (): Promise<void> => {
    try {
      const vals = await pwdForm.validateFields();
      const res = await invokeIpc('auth:changeOwnPassword', vals);
      if (!res.ok) return showAppError(res.error);
      message.success('密码修改成功，下次登录请使用新密码');
      setPwdModalOpen(false);
      pwdForm.resetFields();
    } catch {
      // 忽略表单校验错误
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
        <Space size={14}>
          <span style={{ fontSize: 18, fontWeight: 700, letterSpacing: 0.5 }}>
            {session.store.name}
          </span>
          <Tag color="blue" style={{ margin: 0 }}>
            机号 {session.terminal.code} · {session.terminal.name}
          </Tag>
          <Tag color="cyan" style={{ margin: 0 }}>
            收银员：{session.employee.name} ({session.employee.code} / {session.employee.roleName})
          </Tag>
          <Badge
            status="success"
            text={
              <span style={{ color: '#cbd5e1', fontSize: 13 }}>
                打印机：{printerConfig.connectionType === 'simulator' ? '模拟就绪' : printerConfig.target} ({printerConfig.paperWidth}mm)
              </span>
            }
          />
        </Space>

        <Space size={8}>
          <span style={{ fontFamily: 'Consolas, monospace', fontSize: 15, marginRight: 6 }}>
            {formatDateTime(nowMs)}
          </span>
          <Button size="small" ghost icon={<BulbOutlined />} onClick={handleToggleTheme}>
            {isDark ? '浅色' : '深色'}
          </Button>
          <Button size="small" ghost icon={<KeyOutlined />} onClick={() => setPwdModalOpen(true)}>
            改密
          </Button>
          <Button size="small" ghost icon={<LockOutlined />} onClick={handleLock}>
            锁屏 ({hotkeys.lockScreen})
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
          <Button size="small" danger icon={<LogoutOutlined />} onClick={handleLogout}>
            切换账号
          </Button>
        </Space>
      </header>

      {/* 主体横屏 60% / 40% 分栏 */}
      <main style={{ flex: 1, display: 'flex', gap: 12, padding: 12, minHeight: 0 }}>
        {/* 左侧 60%：极速扫码录入栏 + 购物车商品行 */}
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
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--pos-border)',
              display: 'flex',
              gap: 10,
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
              placeholder="请扫描条码（示例 6901939621257），或输入拼音首字母（如 kkkl）按回车"
              style={{ fontSize: 16 }}
            />
            {lastLookupMs !== null && (
              <Tag color="success" style={{ margin: 0, padding: '5px 8px' }}>
                检索 {lastLookupMs} ms
              </Tag>
            )}
            {cartLines.length > 0 && (
              <Button
                danger
                icon={<DeleteOutlined />}
                onClick={() => {
                  setCartLines([]);
                  setSelectedIdx(-1);
                }}
              >
                清空
              </Button>
            )}
          </div>

          {/* 表头 */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '48px 145px 1fr 85px 90px 85px 75px 100px',
              padding: '10px 14px',
              fontWeight: 700,
              fontSize: 14,
              borderBottom: '2px solid var(--pos-border)',
              color: 'var(--pos-subtext)',
            }}
          >
            <span>序号</span>
            <span>条码</span>
            <span>商品名称</span>
            <span>规格</span>
            <span style={{ textAlign: 'right' }}>单价</span>
            <span style={{ textAlign: 'center' }}>数量</span>
            <span style={{ textAlign: 'center' }}>单位</span>
            <span style={{ textAlign: 'right' }}>小计</span>
          </div>

          {/* 购物车列表主体 */}
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {cartLines.length === 0 ? (
              <div
                style={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 24,
                  color: 'var(--pos-subtext)',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 19, fontWeight: 600, marginBottom: 8 }}>
                  请使用扫码枪扫码，或在上方输入条码 / 拼音码（如 kkkl）回车
                </div>
                <div style={{ maxWidth: 520, lineHeight: 1.7, fontSize: 14 }}>
                  主进程高速商品内存索引已启用（支持普通码、一品多码、电子秤 13/18 位称重条码解析）。
                  <br />
                  也可按 <strong>{hotkeys.search}</strong> 打开商品搜索，或按{' '}
                  <strong>{hotkeys.priceQuery}</strong> 单独查询商品价格与库存。
                </div>
              </div>
            ) : (
              cartLines.map((line, idx) => {
                const selected = idx === selectedIdx;
                return (
                  <div
                    key={line.lineKey}
                    onClick={() => setSelectedIdx(idx)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '48px 145px 1fr 85px 90px 85px 75px 100px',
                      padding: '12px 14px',
                      fontSize: 15,
                      alignItems: 'center',
                      cursor: 'pointer',
                      borderBottom: '1px solid var(--pos-border)',
                      background: selected ? 'var(--pos-row-selected)' : 'transparent',
                      color: selected && isDark ? '#ffffff' : 'var(--pos-text)',
                    }}
                  >
                    <span>{idx + 1}</span>
                    <span style={{ fontFamily: 'Consolas, monospace', fontSize: 13 }}>
                      {line.barcode}
                    </span>
                    <span style={{ fontWeight: 600 }}>{line.name}</span>
                    <span style={{ fontSize: 13 }}>{line.specText || '-'}</span>
                    <span style={{ textAlign: 'right' }}>
                      {fenToYuanString(line.unitPriceFen, true)}
                    </span>
                    <span style={{ textAlign: 'center', fontWeight: 700 }}>
                      {milliToQtyString(line.qtyMilli, line.isWeighted)}
                    </span>
                    <span style={{ textAlign: 'center', fontSize: 13 }}>
                      {line.unitName || '-'}
                    </span>
                    <span style={{ textAlign: 'right', fontWeight: 700, color: '#dc2626' }}>
                      {fenToYuanString(line.subtotalFen, true)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* 右侧 40%：超大应收金额 + 会员卡面板 + 大尺寸触摸功能按钮 */}
        <section style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          {/* 顶部应收合计区（字号 >= 48px） */}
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
                共 <strong>{totalPieceDisplay}</strong> 件 · 已优惠 <strong>¥0.00</strong>
              </div>
            </div>
            <div
              style={{
                fontSize: 54,
                fontWeight: 800,
                lineHeight: 1,
                color: 'var(--pos-total-price)',
                fontFamily: 'Consolas, "Microsoft YaHei", sans-serif',
              }}
            >
              {fenToYuanString(totalPayableFen, true)}
            </div>
          </div>

          {/* 中间会员信息区 */}
          <div
            style={{
              background: 'var(--pos-panel-bg)',
              border: '1px solid var(--pos-border)',
              borderRadius: 10,
              padding: '12px 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Space size={10}>
              <UserOutlined style={{ fontSize: 22, color: '#2563eb' }} />
              <div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>当前未关联会员</div>
                <div style={{ fontSize: 12, color: 'var(--pos-subtext)' }}>
                  按 {hotkeys.member} 输入手机号或扫会员卡（第 6 阶段接入积分储值）
                </div>
              </div>
            </Space>
            <Tag>散客收银</Tag>
          </div>

          {/* 下方大按钮网格 */}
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
                onClick={() => {
                  setPriceQueryHit(null);
                  setPriceQueryInput('');
                  setPriceQueryOpen(true);
                  setTimeout(() => priceQueryInputRef.current?.focus(), 60);
                }}
              >
                <span><BarcodeOutlined /> 价格查询</span>
                <span className="pos-hotkey-badge">{hotkeys.priceQuery} · 仅查价</span>
              </button>

              <button type="button" className="pos-touch-btn" onClick={() => setHelpOpen(true)}>
                <span><QuestionCircleOutlined /> 快捷键帮助</span>
                <span className="pos-hotkey-badge">{hotkeys.help}</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn pos-touch-btn-warn"
                onClick={() => setDiscountModalOpen(true)}
              >
                <span><PercentageOutlined /> 整单折扣</span>
                <span className="pos-hotkey-badge">{hotkeys.orderDiscount}</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn pos-touch-btn-warn"
                onClick={() => setDrawerModalOpen(true)}
              >
                <span><InboxOutlined /> 开钱箱</span>
                <span className="pos-hotkey-badge">{hotkeys.openDrawer}</span>
              </button>

              <button type="button" className="pos-touch-btn" onClick={handleTestPrint}>
                <span><PrinterOutlined /> 打印测试小票</span>
                <span className="pos-hotkey-badge">预览 {printerConfig.paperWidth}mm</span>
              </button>
            </div>

            <button type="button" className="pos-touch-btn pos-touch-btn-primary" disabled>
              <span>收款结账（第 3 阶段开放结账事务与打印） · {hotkeys.checkout} / 空格</span>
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
          gap: 18,
          padding: '0 16px',
          fontSize: 12,
          overflowX: 'auto',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <span><strong>{hotkeys.help}</strong> 帮助</span>
        <span><strong>{hotkeys.search}</strong> 商品搜索</span>
        <span><strong>{hotkeys.priceQuery}</strong> 查价</span>
        <span><strong>+/-</strong> 增减数量</span>
        <span><strong>Delete</strong> 删行</span>
        <span><strong>{hotkeys.orderDiscount}</strong> 整单折扣</span>
        <span><strong>{hotkeys.openDrawer}</strong> 开钱箱</span>
        <span><strong>{hotkeys.checkout}/空格</strong> 结账</span>
        <span><strong>{hotkeys.lockScreen}</strong> 锁屏</span>
      </footer>

      {/* F3 商品极速模糊搜索弹窗（支持键盘 ↑ / ↓ 选行 + Enter 确认） */}
      <Modal
        open={searchModalOpen}
        title={
          <Space>
            <span>商品检索（内存索引共 {searchStats.totalSkus} 个在售 SKU）</span>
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
          onChange={(e) => void handleSearchKeywordChange(e.target.value)}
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
              appendHitToCart(searchResults[searchHighlightIdx]);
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
              appendHitToCart(record);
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

      {/* F11 价格查询弹窗（仅查价，不加入购物车） */}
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
          onSearch={(v) => void handlePriceQueryExec(v)}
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
            <Descriptions.Item label="当前账面库存">
              {milliToQtyString(
                priceQueryHit.currentStockQty,
                priceQueryHit.productType === 'weighted',
              )}
            </Descriptions.Item>
          </Descriptions>
        )}
      </Modal>

      {/* F1 快捷键速查 */}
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
          <Descriptions.Item label="/">单品改价</Descriptions.Item>
          <Descriptions.Item label="Delete">删除当前商品行</Descriptions.Item>
          <Descriptions.Item label="↑ / ↓">上下选择购物车行</Descriptions.Item>
          <Descriptions.Item label={hotkeys.help}>打开帮助</Descriptions.Item>
          <Descriptions.Item label={hotkeys.member}>会员查询/新增</Descriptions.Item>
          <Descriptions.Item label={hotkeys.search}>商品模糊搜索</Descriptions.Item>
          <Descriptions.Item label={`${hotkeys.suspend} / ${hotkeys.resume}`}>挂单 / 取单</Descriptions.Item>
          <Descriptions.Item label={hotkeys.orderDiscount}>整单折扣</Descriptions.Item>
          <Descriptions.Item label={hotkeys.refund}>退货退款</Descriptions.Item>
          <Descriptions.Item label={hotkeys.reprint}>重打小票</Descriptions.Item>
          <Descriptions.Item label={hotkeys.openDrawer}>手动弹开钱箱</Descriptions.Item>
          <Descriptions.Item label={hotkeys.shift}>交接班</Descriptions.Item>
          <Descriptions.Item label={hotkeys.priceQuery}>价格查询</Descriptions.Item>
          <Descriptions.Item label={`${hotkeys.checkout} / 空格`}>收款结账</Descriptions.Item>
          <Descriptions.Item label={hotkeys.lockScreen}>一键锁屏</Descriptions.Item>
        </Descriptions>
      </Modal>

      {/* F9 手动开钱箱 */}
      <Modal
        open={drawerModalOpen}
        title="手动弹开钱箱"
        okText="弹开钱箱 (Enter)"
        cancelText="取消 (Esc)"
        confirmLoading={drawerLoading}
        onOk={() => executeOpenDrawer()}
        onCancel={() => setDrawerModalOpen(false)}
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          敏感操作保护：所有手动开钱箱行为均会记录操作人与原因；若当前账号无直接开钱箱权限，确认后将自动弹出「店长单次授权」。
        </Typography.Paragraph>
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

      {/* F6 整单折扣权限校验 */}
      <Modal
        open={discountModalOpen}
        title="整单折扣权限与店长授权验证"
        okText="执行折扣校验 (Enter)"
        cancelText="取消 (Esc)"
        onOk={handleVerifyDiscount}
        onCancel={() => setDiscountModalOpen(false)}
      >
        <Typography.Paragraph>
          您当前账号（<strong>{session.employee.roleName}</strong>）的最大折扣额度为：
          <Tag color="blue" style={{ marginLeft: 6 }}>
            {bpToFoldString(session.employee.effectiveMaxDiscountBp)}
          </Tag>
        </Typography.Paragraph>
        <Space align="center">
          <span>目标折扣（折）：</span>
          <InputNumber
            size="large"
            min={0}
            max={10}
            step={0.5}
            precision={1}
            value={targetFold}
            onChange={(v) => setTargetFold(v ?? 9.5)}
          />
          <Tag color="orange">{bpToFoldString(foldToBp(targetFold))}</Tag>
        </Space>
      </Modal>

      {/* 测试小票模拟输出预览 */}
      <Modal
        open={Boolean(receiptPreview)}
        title="热敏小票模拟打印预览"
        onCancel={() => setReceiptPreview(null)}
        footer={<Button type="primary" onClick={() => setReceiptPreview(null)}>关闭预览</Button>}
        width={520}
      >
        {receiptPreview && (
          <>
            <pre className="receipt-preview-box">{receiptPreview.text}</pre>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              预览文件已保存至：{receiptPreview.path}
            </Typography.Text>
          </>
        )}
      </Modal>

      {/* 修改本人登录密码 */}
      <Modal
        open={pwdModalOpen}
        title="修改本人登录密码"
        okText="保存新密码"
        onOk={handleChangeOwnPwd}
        onCancel={() => setPwdModalOpen(false)}
        destroyOnClose
      >
        <Form form={pwdForm} layout="vertical">
          <Form.Item
            name="oldPassword"
            label="原密码"
            rules={[{ required: true, message: '请输入原密码' }]}
          >
            <Input.Password size="large" />
          </Form.Item>
          <Form.Item
            name="newPassword"
            label="新密码（至少 4 位）"
            rules={[
              { required: true, message: '请输入新密码' },
              { min: 4, message: '新密码至少 4 位' },
            ]}
          >
            <Input.Password size="large" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
