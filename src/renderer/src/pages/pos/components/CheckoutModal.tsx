/**
 * F12 / 空格 收款结账弹窗组件（第 6 阶段增强版：支持储值分账+支付密码、积分抵现、赊账挂账与任意组合支付）
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Divider,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckCircleFilled,
  DeleteOutlined,
  DollarOutlined,
  KeyOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { fenToYuanString, milliToQtyString, yuanToFen } from '@shared/money';
import { calcPointsRedeemFen } from '@shared/pricing/member-calc';
import type { CreditAccountDTO } from '@shared/types/member';
import type {
  CartCalculationResult,
  CartSnapshot,
  CheckoutResultDTO,
  PayMethodDTO,
} from '@shared/types/pos';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useAppStore } from '../../../stores/app-store';
import { playBeepError, playBeepSuccess } from '../../../utils/sound';

interface PaymentDraftRow {
  id: string;
  payMethod: string;
  amountYuan: number;
  refNo?: string;
}

interface CheckoutModalProps {
  open: boolean;
  cart: CartSnapshot;
  calc: CartCalculationResult;
  payMethods: PayMethodDTO[];
  defaultPayMethod: string;
  onCompleted: (res: CheckoutResultDTO) => void;
  onClose: () => void;
}

function computeRoundUpFen(payableFen: number): number {
  if (payableFen <= 0) return 0;
  const yuan = Math.ceil(payableFen / 100);
  if (yuan % 10 === 0 && yuan * 100 > payableFen) return yuan * 100;
  const next10 = Math.ceil((yuan + 0.01) / 10) * 10;
  return next10 * 100;
}

const CheckoutBody: React.FC<CheckoutModalProps> = ({
  cart,
  calc,
  payMethods,
  defaultPayMethod,
  onCompleted,
  onClose,
}) => {
  const businessSettings = useAppStore((s) => s.businessSettings);
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);
  const enableSound = businessSettings.enableSound;

  const initialMethod =
    payMethods.find((m) => m.code === defaultPayMethod)?.code ?? payMethods[0]?.code ?? 'cash';

  const [rows, setRows] = useState<PaymentDraftRow[]>(() => [
    {
      id: 'p-1',
      payMethod: initialMethod,
      amountYuan: Number(fenToYuanString(calc.payableAmountFen)),
    },
  ]);
  const [memberPayPassword, setMemberPayPassword] = useState('');
  const [creditAccounts, setCreditAccounts] = useState<CreditAccountDTO[]>([]);
  const [creditAccountId, setCreditAccountId] = useState<number | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);
  const [doneResult, setDoneResult] = useState<CheckoutResultDTO | null>(null);

  useEffect(() => {
    let active = true;
    invokeIpc('credit:listAccounts', { keyword: '', onlyWithDebt: false }).then((res) => {
      if (active && res.ok) {
        setCreditAccounts(res.data.filter((a) => a.status === 1));
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const totalTenderedFen = rows.reduce((sum, r) => {
    try {
      return sum + yuanToFen(r.amountYuan ?? 0);
    } catch {
      return sum;
    }
  }, 0);

  const diffFen = totalTenderedFen - calc.payableAmountFen;
  const hasCashRow = rows.some((r) => r.payMethod === 'cash');
  const usesBalance = rows.some((r) => r.payMethod === 'balance' && (r.amountYuan ?? 0) > 0);
  const usesCredit = rows.some((r) => r.payMethod === 'credit' && (r.amountYuan ?? 0) > 0);
  const changeFen = diffFen > 0 && hasCashRow ? diffFen : 0;
  const shortFen = diffFen < 0 ? -diffFen : 0;

  const maxPointsRedeemFen = cart.member
    ? Math.min(
        calc.payableAmountFen,
        calcPointsRedeemFen(cart.member.points, businessSettings.pointsRedeemRate),
      )
    : 0;

  useEffect(() => {
    if (!doneResult) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ') {
        e.preventDefault();
        onCompleted(doneResult);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doneResult, onCompleted]);

  const setSingleQuickMethod = (methodCode: string, customFen?: number): void => {
    if (methodCode === 'balance' && cart.member) {
      const balFen = Math.min(cart.member.totalBalanceFen, calc.payableAmountFen);
      const remainFen = calc.payableAmountFen - balFen;
      if (remainFen > 0 && balFen > 0) {
        setRows([
          { id: 'p-1', payMethod: 'balance', amountYuan: Number(fenToYuanString(balFen)) },
          { id: 'p-2', payMethod: 'cash', amountYuan: Number(fenToYuanString(remainFen)) },
        ]);
        return;
      }
    }
    if (methodCode === 'points' && cart.member && maxPointsRedeemFen > 0) {
      const ptsFen = Math.min(maxPointsRedeemFen, calc.payableAmountFen);
      const remainFen = calc.payableAmountFen - ptsFen;
      if (remainFen > 0) {
        setRows([
          { id: 'p-1', payMethod: 'points', amountYuan: Number(fenToYuanString(ptsFen)) },
          { id: 'p-2', payMethod: 'cash', amountYuan: Number(fenToYuanString(remainFen)) },
        ]);
        return;
      }
    }
    const fen = customFen ?? calc.payableAmountFen;
    setRows([{ id: 'p-1', payMethod: methodCode, amountYuan: Number(fenToYuanString(fen)) }]);
  };

  const addComboRow = (): void => {
    const usedCodes = new Set(rows.map((r) => r.payMethod));
    const nextMethod = payMethods.find((m) => !usedCodes.has(m.code))?.code ?? 'cash';
    const remainYuan = shortFen > 0 ? Number(fenToYuanString(shortFen)) : 0;
    setRows((prev) => [
      ...prev,
      { id: `p-${prev.length + 1}-${nextMethod}`, payMethod: nextMethod, amountYuan: remainYuan },
    ]);
  };

  const executeCheckout = async (grantToken?: string): Promise<void> => {
    if (submitting || doneResult) return;
    if (usesCredit && !creditAccountId) {
      message.warning('请先选择要挂账的赊账客户');
      return;
    }
    if (usesBalance && cart.member?.hasPayPassword && !memberPayPassword.trim()) {
      message.warning('该会员已开启储值支付密码保护，请输入支付密码');
      return;
    }

    setSubmitting(true);
    const paymentsPayload = rows.map((r) => ({
      payMethod: r.payMethod,
      tenderedAmountFen: yuanToFen(r.amountYuan ?? 0),
      refNo: r.refNo?.trim() || undefined,
    }));

    const res = await invokeIpc('pos:checkout', {
      cart,
      expectedPayableFen: calc.payableAmountFen,
      payments: paymentsPayload,
      memberPayPassword: memberPayPassword.trim() || undefined,
      creditAccountId: usesCredit ? creditAccountId : undefined,
      grantToken,
    });

    setSubmitting(false);
    if (res.ok) {
      playBeepSuccess(enableSound);
      setDoneResult(res.data);
      // 结账成功即刻向双屏 LCD 客显与串口 VFD 客显推送实收与找零
      void invokeIpc('hardware:pushCustomerDisplayState', {
        mode: 'settled',
        memberName: cart.member?.name ?? null,
        memberPoints: cart.member ? cart.member.points + res.data.pointsEarned : null,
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
        payableAmountFen: res.data.payableAmountFen,
        paidAmountFen: res.data.paidAmountFen,
        changeAmountFen: res.data.changeAmountFen,
        lastOrderNo: res.data.orderNo,
      });
      return;
    }

    if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
      playBeepError(enableSound);
      const auth = await requestSupervisorAuth({
        title: '赊账/挂账收款店长授权',
        requiredPermission: res.error.authRequirement.permission,
        defaultReason: '收银台办理客户挂账消费',
      });
      if (auth) {
        await executeCheckout(auth.grantToken);
      }
      return;
    }

    playBeepError(enableSound);
    showAppError(res.error);
  };

  if (doneResult) {
    return (
      <Modal
        open
        title={
          <Space>
            <CheckCircleFilled style={{ color: '#16a34a', fontSize: 22 }} />
            <span>收款结账成功 — 单号 {doneResult.orderNo}</span>
            {doneResult.drawerOpened && <Tag color="gold">钱箱已弹开</Tag>}
          </Space>
        }
        width={720}
        onCancel={() => onCompleted(doneResult)}
        footer={
          <Button
            type="primary"
            size="large"
            style={{ background: '#16a34a', minWidth: 200, height: 48, fontSize: 17 }}
            onClick={() => onCompleted(doneResult)}
          >
            完成并开始下一单 (Enter / 空格)
          </Button>
        }
      >
        <Row gutter={18}>
          <Col span={11}>
            <div
              style={{
                background: '#f0fdf4',
                border: '2px solid #86efac',
                borderRadius: 10,
                padding: 18,
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: 14, color: '#166534' }}>实收金额</div>
              <div style={{ fontSize: 26, fontWeight: 700, marginBottom: 12 }}>
                {fenToYuanString(doneResult.paidAmountFen, true)}
              </div>

              <div style={{ fontSize: 15, fontWeight: 700, color: '#dc2626' }}>应找零钱（元）</div>
              <div style={{ fontSize: 48, fontWeight: 900, color: '#dc2626', lineHeight: 1.15 }}>
                {fenToYuanString(doneResult.changeAmountFen, true)}
              </div>

              {doneResult.pointsEarned > 0 && (
                <Tag color="gold" style={{ marginTop: 10 }}>
                  会员本单新增积分 +{doneResult.pointsEarned}
                </Tag>
              )}
            </div>
          </Col>

          <Col span={13}>
            <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
              热敏小票输出预览：
            </Typography.Text>
            <pre className="receipt-preview-box" style={{ maxHeight: 320 }}>
              {doneResult.printPreviewText || '（当前设置为不自动打印小票）'}
            </pre>
          </Col>
        </Row>
      </Modal>
    );
  }

  return (
    <Modal
      open
      title={
        <Space>
          <DollarOutlined />
          <span>收款结账确认</span>
          {cart.isPractice && <Tag color="warning">练习模式（不入账、不扣库存）</Tag>}
        </Space>
      }
      width={760}
      maskClosable={false}
      onCancel={submitting ? undefined : onClose}
      footer={
        <Space size={12}>
          <Button size="large" disabled={submitting} onClick={onClose}>
            返回修改购物车 (Esc)
          </Button>
          <Button
            type="primary"
            size="large"
            loading={submitting}
            disabled={shortFen > 0}
            onClick={() => void executeCheckout()}
            style={{
              background: '#16a34a',
              height: 50,
              minWidth: 210,
              fontSize: 18,
              fontWeight: 700,
            }}
          >
            确认收款结账 (Enter)
          </Button>
        </Space>
      }
    >
      {/* 顶部应收与找零大字看板 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr 1fr',
          gap: 12,
          background: '#f8fafc',
          border: '1px solid #e2e8f0',
          borderRadius: 10,
          padding: '12px 16px',
          marginBottom: 12,
        }}
      >
        <div>
          <div style={{ fontSize: 13, color: '#64748b' }}>本单应收合计</div>
          <div style={{ fontSize: 32, fontWeight: 800, color: '#dc2626' }}>
            {fenToYuanString(calc.payableAmountFen, true)}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 13, color: '#64748b' }}>已录实收合计</div>
          <div style={{ fontSize: 28, fontWeight: 700, color: '#0f172a' }}>
            {fenToYuanString(totalTenderedFen, true)}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 13, color: '#64748b' }}>
            {shortFen > 0 ? '待补齐差额' : '现金应找零'}
          </div>
          <div
            style={{
              fontSize: 32,
              fontWeight: 800,
              color: shortFen > 0 ? '#d97706' : '#16a34a',
            }}
          >
            {shortFen > 0 ? fenToYuanString(shortFen, true) : fenToYuanString(changeFen, true)}
          </div>
        </div>
      </div>

      {/* 已绑定会员的储值/积分钱包提示条 */}
      {cart.member && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={
            <Space wrap>
              <span>
                会员 <strong>{cart.member.name}</strong> ({cart.member.levelName})
              </span>
              {cart.member.isBirthdayToday && <Tag color="magenta">今日生日特惠</Tag>}
              <span>
                储值可用：<strong>{fenToYuanString(cart.member.totalBalanceFen, true)}</strong>
              </span>
              <span>
                积分：<strong>{cart.member.points}</strong>（最多可抵{' '}
                {fenToYuanString(maxPointsRedeemFen, true)}）
              </span>
            </Space>
          }
        />
      )}

      {/* 快捷支付方式选择条 */}
      <div style={{ marginBottom: 12 }}>
        <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
          1. 一键选择支付方式（储值/积分不足时自动拆分为组合支付）：
        </Typography.Text>
        <Space wrap size={8}>
          {payMethods.map((pm) => {
            const disabled =
              (pm.code === 'balance' && (!cart.member || cart.member.totalBalanceFen <= 0)) ||
              (pm.code === 'points' && (!cart.member || maxPointsRedeemFen <= 0));
            const active = rows.length === 1 && rows[0]?.payMethod === pm.code;
            return (
              <Button
                key={pm.code}
                size="large"
                disabled={disabled}
                type={active ? 'primary' : 'default'}
                style={{ minWidth: 108, height: 44, fontWeight: 600 }}
                onClick={() => setSingleQuickMethod(pm.code)}
              >
                {pm.name}
              </Button>
            );
          })}
        </Space>
      </div>

      {/* 现金快捷面额大按钮 */}
      <div style={{ marginBottom: 12 }}>
        <Space wrap>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            现金快捷实收：
          </Typography.Text>
          <Button size="small" onClick={() => setSingleQuickMethod('cash', calc.payableAmountFen)}>
            刚好 ({fenToYuanString(calc.payableAmountFen, true)})
          </Button>
          <Button
            size="small"
            onClick={() => setSingleQuickMethod('cash', computeRoundUpFen(calc.payableAmountFen))}
          >
            凑整 ({fenToYuanString(computeRoundUpFen(calc.payableAmountFen), true)})
          </Button>
          {[1000, 2000, 5000, 10000].map((fen) => (
            <Button
              key={fen}
              size="small"
              disabled={fen < calc.payableAmountFen && rows.length === 1}
              onClick={() => setSingleQuickMethod('cash', fen)}
            >
              {fenToYuanString(fen, true)}
            </Button>
          ))}
        </Space>
      </div>

      <Divider style={{ margin: '10px 0' }} />

      {/* 实收明细与组合支付编辑区 */}
      <div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 8,
          }}
        >
          <Typography.Text strong>2. 收款金额明细（支持储值 + 积分 + 现金等任意组合）：</Typography.Text>
          <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={addComboRow}>
            添加组合支付方式
          </Button>
        </div>

        {rows.map((r, idx) => (
          <div key={r.id} style={{ marginBottom: 10 }}>
            <Row gutter={12} align="middle">
              <Col span={9}>
                <Select
                  size="large"
                  style={{ width: '100%' }}
                  value={r.payMethod}
                  onChange={(val) =>
                    setRows((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, payMethod: val } : item)),
                    )
                  }
                  options={payMethods.map((m) => ({ value: m.code, label: m.name }))}
                />
              </Col>
              <Col span={12}>
                <InputNumber
                  autoFocus={idx === 0}
                  size="large"
                  min={0}
                  precision={2}
                  addonBefore="实收 ¥"
                  style={{ width: '100%' }}
                  value={r.amountYuan}
                  onChange={(val) =>
                    setRows((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, amountYuan: val ?? 0 } : item)),
                    )
                  }
                  onPressEnter={() => {
                    if (shortFen === 0) void executeCheckout();
                  }}
                />
              </Col>
              <Col span={3}>
                {rows.length > 1 && (
                  <Button
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                  />
                )}
              </Col>
            </Row>

            {r.payMethod === 'coupon' && (
              <Row gutter={8} style={{ marginTop: 6 }}>
                <Col span={16}>
                  <Input
                    placeholder="可选：扫描或输入预制代金券码（纸质不记名券可留空）"
                    value={r.refNo ?? ''}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, refNo: e.target.value } : item,
                        ),
                      )
                    }
                  />
                </Col>
                <Col span={8}>
                  <Button
                    block
                    onClick={() => {
                      const code = (r.refNo ?? '').trim();
                      if (!code) {
                        message.info('请输入预制代金券码后再点查验，纸质不记名券直接填实收金额即可');
                        return;
                      }
                      void invokeIpc('promotion:verifyCouponForPos', { code }).then((res) => {
                        if (!res.ok) {
                          showAppError(res.error);
                          return;
                        }
                        const applyFen = Math.min(res.data.faceAmountFen, calc.payableAmountFen);
                        setRows((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? {
                                  ...item,
                                  refNo: res.data.code,
                                  amountYuan: Number(fenToYuanString(applyFen)),
                                }
                              : item,
                          ),
                        );
                        message.success(
                          `券码有效：面额 ¥${fenToYuanString(res.data.faceAmountFen)}，已填入抵扣金额`,
                        );
                      });
                    }}
                  >
                    查验券码并填入面额
                  </Button>
                </Col>
              </Row>
            )}
          </div>
        ))}

        {/* 储值支付密码输入框（仅当会员设置了支付密码时显示） */}
        {usesBalance && cart.member?.hasPayPassword && (
          <div style={{ marginTop: 8, marginBottom: 8 }}>
            <Input.Password
              size="large"
              prefix={<KeyOutlined />}
              placeholder="该会员已启用储值安全密码，请让顾客输入支付密码"
              value={memberPayPassword}
              onChange={(e) => setMemberPayPassword(e.target.value)}
              onPressEnter={() => {
                if (shortFen === 0) void executeCheckout();
              }}
            />
          </div>
        )}

        {/* 赊账挂账客户选择器 */}
        {usesCredit && (
          <div style={{ marginTop: 8, marginBottom: 8 }}>
            <Select
              size="large"
              style={{ width: '100%' }}
              placeholder="请选择本次赊账挂账的客户（无客户请先在后台会员中心新增）"
              value={creditAccountId}
              onChange={setCreditAccountId}
              options={creditAccounts.map((a) => ({
                value: a.id,
                label: `${a.name}${a.phone ? ` (${a.phone})` : ''} · 当前欠款 ${fenToYuanString(a.balanceFen, true)}${a.creditLimitFen !== null ? ` / 限额 ${fenToYuanString(a.creditLimitFen, true)}` : ''}`,
              }))}
            />
          </div>
        )}

        {!hasCashRow && diffFen > 0 && (
          <Alert
            type="warning"
            showIcon
            message="非现金支付方式不支持找零，请将实收金额修改为恰好等于应收总额。"
          />
        )}
      </div>
    </Modal>
  );
};

export const CheckoutModal: React.FC<CheckoutModalProps> = (props) => {
  if (!props.open) return null;
  return <CheckoutBody {...props} />;
};
