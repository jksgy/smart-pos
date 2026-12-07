/**
 * 第 9 阶段：独立副屏 LCD 顾客显示屏页面（?window=customer-display）
 *
 * 设计特性：
 * - 商业级高对比度深色大字排版，3 米外清晰可读；
 * - 左侧 62%：门店抬头、会员欢迎与积分徽章、实时自动滚动的购物商品清单、件数/原价/已省汇总、超大字号应收金额（或结账完成后的绿色实收与找零看板）；
 * - 右侧 38%：欢迎标题、每 5 秒自动轮播的门店促销海报卡片、离柜核对温馨提示 + 底部 8 位串口 VFD 数码管实时同步模拟器。
 */

import React, { useEffect, useRef, useState } from 'react';
import { Tag } from 'antd';
import { CheckCircleFilled, CrownFilled, GiftFilled, ShoppingCartOutlined } from '@ant-design/icons';
import { fenToYuanString } from '@shared/money';
import {
  CustomerDisplayConfig,
  CustomerDisplayStateDTO,
  DEFAULT_CUSTOMER_DISPLAY_CONFIG,
} from '@shared/types/backup-hardware';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc } from '../../api/ipc-client';

const INITIAL_STATE: CustomerDisplayStateDTO = {
  mode: 'idle',
  storeName: '智慧收银',
  memberName: null,
  memberPoints: null,
  lines: [],
  totalPieceCount: 0,
  originalAmountFen: 0,
  totalSavedFen: 0,
  payableAmountFen: 0,
  paidAmountFen: 0,
  changeAmountFen: 0,
  lastOrderNo: null,
  vfdLedMode: 'clear',
  vfdDigitsText: '0.00',
  updatedAt: Date.now(),
};

const VFD_LED_LABELS: Record<CustomerDisplayStateDTO['vfdLedMode'], string> = {
  clear: '待机',
  price: '单价',
  total: '总计',
  collect: '收款',
  change: '找零',
};

export const CustomerDisplayPage: React.FC = () => {
  const [config, setConfig] = useState<CustomerDisplayConfig>(DEFAULT_CUSTOMER_DISPLAY_CONFIG);
  const [state, setState] = useState<CustomerDisplayStateDTO>(INITIAL_STATE);
  const [bannerIdx, setBannerIdx] = useState(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const listBottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    invokeIpc('hardware:getCustomerDisplayState').then((res) => {
      if (!active || !res.ok) return;
      setConfig(res.data.config);
      setState(res.data.state);
    });

    const unsubscribe = window.posApi.onCustomerDisplayUpdate((nextState) => {
      if (!active) return;
      setState(nextState);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const clockTimer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(clockTimer);
  }, []);

  useEffect(() => {
    const banners = config.promoBanners.length > 0 ? config.promoBanners : DEFAULT_CUSTOMER_DISPLAY_CONFIG.promoBanners;
    const bannerTimer = setInterval(() => {
      setBannerIdx((prev) => (prev + 1) % banners.length);
    }, 5000);
    return () => clearInterval(bannerTimer);
  }, [config.promoBanners]);

  useEffect(() => {
    listBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [state.lines.length, state.updatedAt]);

  const banners =
    config.promoBanners.length > 0
      ? config.promoBanners
      : DEFAULT_CUSTOMER_DISPLAY_CONFIG.promoBanners;
  const activeBanner = banners[bannerIdx % banners.length] ?? '';

  return (
    <div
      style={{
        height: '100vh',
        width: '100vw',
        overflow: 'hidden',
        background: 'linear-gradient(135deg, #020617 0%, #0f172a 60%, #1e293b 100%)',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif',
        userSelect: 'none',
      }}
    >
      {/* 顶部品牌状态栏 */}
      <header
        style={{
          height: 58,
          padding: '0 24px',
          background: 'rgba(15, 23, 42, 0.88)',
          borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <ShoppingCartOutlined style={{ fontSize: 26, color: '#38bdf8' }} />
          <span style={{ fontSize: 22, fontWeight: 800, letterSpacing: 1 }}>{state.storeName}</span>
          <Tag color="blue" style={{ fontSize: 13, margin: 0 }}>
            顾客核对显示屏
          </Tag>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          {state.memberName && (
            <div
              style={{
                background: 'rgba(245, 158, 11, 0.18)',
                border: '1px solid rgba(245, 158, 11, 0.5)',
                borderRadius: 999,
                padding: '4px 14px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                color: '#fcd34d',
                fontWeight: 700,
              }}
            >
              <CrownFilled />
              <span>尊贵会员：{state.memberName}</span>
              {state.memberPoints !== null && <span>· 当前积分 {state.memberPoints}</span>}
            </div>
          )}
          <span style={{ fontFamily: 'Consolas, monospace', fontSize: 16, color: '#94a3b8' }}>
            {formatDateTime(nowMs)}
          </span>
        </div>
      </header>

      {/* 主体左右分栏：左侧 62% 实时账单，右侧 38% 欢迎海报与 VFD 模拟回显 */}
      <main style={{ flex: 1, display: 'flex', gap: 16, padding: 16, minHeight: 0 }}>
        {/* 左侧 62%：商品明细与超大应付/找零 */}
        <section
          style={{
            flex: '0 0 62%',
            background: 'rgba(15, 23, 42, 0.78)',
            border: '1px solid rgba(148, 163, 184, 0.22)',
            borderRadius: 14,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* 表头 */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '48px 1fr 100px 100px 115px',
              padding: '12px 18px',
              background: 'rgba(30, 41, 59, 0.9)',
              color: '#94a3b8',
              fontWeight: 700,
              fontSize: 14,
              borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
            }}
          >
            <span>#</span>
            <span>商品名称</span>
            <span style={{ textAlign: 'right' }}>成交单价</span>
            <span style={{ textAlign: 'center' }}>数量</span>
            <span style={{ textAlign: 'right' }}>小计</span>
          </div>

          {/* 购物清单 */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '4px 0' }}>
            {state.lines.length === 0 && state.mode === 'idle' ? (
              <div
                style={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#94a3b8',
                  padding: 24,
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 30, fontWeight: 800, color: '#e2e8f0', marginBottom: 10 }}>
                  {config.welcomeHeadline}
                </div>
                <div style={{ fontSize: 16 }}>请将您选购的商品放置于收银台，我们将竭诚为您服务</div>
              </div>
            ) : (
              state.lines.map((line, idx) => {
                const isLatest = idx === state.lines.length - 1 && state.mode === 'shopping';
                return (
                  <div
                    key={`${line.lineNo}-${line.name}`}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '48px 1fr 100px 100px 115px',
                      padding: '11px 18px',
                      fontSize: 17,
                      alignItems: 'center',
                      borderBottom: '1px solid rgba(148, 163, 184, 0.12)',
                      background: isLatest ? 'rgba(56, 189, 248, 0.14)' : 'transparent',
                    }}
                  >
                    <span style={{ color: '#94a3b8' }}>{line.lineNo}</span>
                    <div style={{ fontWeight: 700, color: '#f8fafc' }}>
                      {line.name}
                      {line.discountLabel && (
                        <Tag color="gold" style={{ marginLeft: 8, fontSize: 12 }}>
                          {line.discountLabel}
                        </Tag>
                      )}
                    </div>
                    <span style={{ textAlign: 'right', color: '#cbd5e1' }}>
                      {fenToYuanString(line.unitPriceFen, true)}
                    </span>
                    <span style={{ textAlign: 'center', fontWeight: 700, color: '#38bdf8' }}>
                      {line.qtyText}
                    </span>
                    <span style={{ textAlign: 'right', fontWeight: 800, color: '#fbbf24' }}>
                      {fenToYuanString(line.amountFen, true)}
                    </span>
                  </div>
                );
              })
            )}
            <div ref={listBottomRef} />
          </div>

          {/* 底部结算金额汇总大横幅 */}
          {state.mode === 'settled' ? (
            <div
              style={{
                padding: '16px 22px',
                background: 'linear-gradient(90deg, #064e3b 0%, #065f46 100%)',
                borderTop: '2px solid #34d399',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 20, fontWeight: 800, color: '#6ee7b7' }}>
                  <CheckCircleFilled />
                  <span>收款成功 · 谢谢惠顾！</span>
                </div>
                <div style={{ fontSize: 15, color: '#d1fae5', marginTop: 4 }}>
                  {state.lastOrderNo ? `单号 ${state.lastOrderNo} · ` : ''}
                  应收 {fenToYuanString(state.payableAmountFen, true)} · 实收{' '}
                  <strong>{fenToYuanString(state.paidAmountFen, true)}</strong>
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 14, color: '#a7f3d0' }}>找零金额（元）</div>
                <div
                  style={{
                    fontSize: 52,
                    fontWeight: 900,
                    lineHeight: 1,
                    color: '#fef08a',
                    fontFamily: 'Consolas, sans-serif',
                  }}
                >
                  {fenToYuanString(state.changeAmountFen, true)}
                </div>
              </div>
            </div>
          ) : (
            <div
              style={{
                padding: '14px 22px',
                background: 'rgba(2, 6, 23, 0.85)',
                borderTop: '2px solid rgba(56, 189, 248, 0.45)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ fontSize: 16, color: '#cbd5e1' }}>
                  共 <strong style={{ color: '#38bdf8', fontSize: 22 }}>{state.totalPieceCount}</strong> 件商品
                </div>
                <div style={{ fontSize: 14, color: '#94a3b8', marginTop: 4 }}>
                  原价 {fenToYuanString(state.originalAmountFen, true)} · 本单已省{' '}
                  <strong style={{ color: '#4ade80' }}>
                    {fenToYuanString(state.totalSavedFen, true)}
                  </strong>
                </div>
              </div>

              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 14, color: '#94a3b8' }}>应付合计（元）</div>
                <div
                  style={{
                    fontSize: 54,
                    fontWeight: 900,
                    lineHeight: 1,
                    color: '#f43f5e',
                    fontFamily: 'Consolas, sans-serif',
                  }}
                >
                  {fenToYuanString(state.payableAmountFen, true)}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 右侧 38%：轮播营销活动海报 + VFD 8 位数码客显实时状态 */}
        <section style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          {/* 促销轮播卡片 */}
          <div
            style={{
              flex: 1,
              background: 'linear-gradient(160deg, rgba(30, 58, 138, 0.55) 0%, rgba(15, 23, 42, 0.85) 100%)',
              border: '1px solid rgba(96, 165, 250, 0.3)',
              borderRadius: 14,
              padding: 24,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
            }}
          >
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#fbbf24', fontSize: 15, fontWeight: 700 }}>
                <GiftFilled />
                <span>门店精选活动推荐</span>
              </div>
              <div
                style={{
                  marginTop: 22,
                  fontSize: 24,
                  fontWeight: 800,
                  lineHeight: 1.5,
                  color: '#f8fafc',
                }}
              >
                {activeBanner}
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
                {banners.map((_, i) => (
                  <span
                    key={i}
                    style={{
                      height: 6,
                      width: i === bannerIdx % banners.length ? 26 : 10,
                      borderRadius: 99,
                      background: i === bannerIdx % banners.length ? '#38bdf8' : 'rgba(148,163,184,0.35)',
                      transition: 'all 0.3s ease',
                    }}
                  />
                ))}
              </div>
              <div
                style={{
                  fontSize: 13,
                  color: '#94a3b8',
                  borderTop: '1px solid rgba(148,163,184,0.18)',
                  paddingTop: 10,
                }}
              >
                温馨提示：支持现金、微信、支付宝、银联卡、会员储值及积分抵现组合付款。
              </div>
            </div>
          </div>

          {/* 底部：标准 8 位串口 VFD 数码管同步仿真器 */}
          <div
            style={{
              background: '#020617',
              border: '2px solid #1e293b',
              borderRadius: 12,
              padding: '12px 18px',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
              }}
            >
              <span style={{ fontSize: 12, color: '#64748b' }}>VFD 串口顾显同步回显</span>
              <div style={{ display: 'flex', gap: 10 }}>
                {(['price', 'total', 'collect', 'change'] as const).map((k) => {
                  const lit = state.vfdLedMode === k;
                  return (
                    <span
                      key={k}
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: lit ? '#22c55e' : '#334155',
                        textShadow: lit ? '0 0 8px rgba(34,197,94,0.7)' : 'none',
                      }}
                    >
                      ● {VFD_LED_LABELS[k]}
                    </span>
                  );
                })}
              </div>
            </div>
            <div
              style={{
                background: '#051b11',
                border: '1px inset #064e3b',
                borderRadius: 6,
                padding: '6px 14px',
                textAlign: 'right',
                fontFamily: 'Consolas, "Courier New", monospace',
                fontSize: 32,
                fontWeight: 900,
                letterSpacing: 4,
                color: '#34d399',
                textShadow: '0 0 10px rgba(52, 211, 153, 0.6)',
              }}
            >
              {state.vfdDigitsText}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
