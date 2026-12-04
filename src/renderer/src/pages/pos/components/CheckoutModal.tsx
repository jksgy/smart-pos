/**
 * F12 / 空格 收款结账弹窗组件（见需求第 5.1 节 & 第 9 节）
 *
 * 支持：
 * - 现金（输入实收自动算找零 + ¥10/¥20/¥50/¥100/凑整/刚好 快捷按钮）；
 * - 微信收款码 / 支付宝收款码 / 银行卡 POS 记账；
 * - 组合混合支付（一笔订单拆分多种支付方式，自动补算剩余待付差额）；
 * - 结账按钮防重复提交锁定，结账成功后展示找零大字与热敏小票实时排版预览，按 Enter / Esc 直接开启下一单！
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Divider,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import {
  CheckCircleFilled,
  PlusOutlined,
  DeleteOutlined,
  DollarOutlined,
} from '@ant-design/icons';
import { fenToYuanString, yuanToFen } from '@shared/money';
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

/** 计算向上凑整的常见人民币面额（分） */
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
  const enableSound = useAppStore((s) => s.businessSettings.enableSound);

  const initialMethod =
    payMethods.find((m) => m.code === defaultPayMethod)?.code ?? payMethods[0]?.code ?? 'cash';

  const [rows, setRows] = useState<PaymentDraftRow[]>(() => [
    {
      id: 'p-1',
      payMethod: initialMethod,
      amountYuan: Number(fenToYuanString(calc.payableAmountFen)),
    },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [doneResult, setDoneResult] = useState<CheckoutResultDTO | null>(null);

  // 计算当前实收合计与待补差额 / 应找零
  const totalTenderedFen = rows.reduce((sum, r) => {
    try {
      return sum + yuanToFen(r.amountYuan ?? 0);
    } catch {
      return sum;
    }
  }, 0);

  const diffFen = totalTenderedFen - calc.payableAmountFen;
  const hasCashRow = rows.some((r) => r.payMethod === 'cash');
  const changeFen = diffFen > 0 && hasCashRow ? diffFen : 0;
  const shortFen = diffFen < 0 ? -diffFen : 0;

  // 结账成功结果界面按 Enter 自动完成进入下一单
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
    const fen = customFen ?? calc.payableAmountFen;
    setRows([{ id: 'p-1', payMethod: methodCode, amountYuan: Number(fenToYuanString(fen)) }]);
  };

  const addComboRow = (): void => {
    const usedCodes = new Set(rows.map((r) => r.payMethod));
    const nextMethod = payMethods.find((m) => !usedCodes.has(m.code))?.code ?? 'cash';
    const remainYuan = shortFen > 0 ? Number(fenToYuanString(shortFen)) : 0;
    setRows((prev) => [
      ...prev,
      { id: `p-${Date.now()}`, payMethod: nextMethod, amountYuan: remainYuan },
    ]);
  };

  const handleSubmit = async (): Promise<void> => {
    if (submitting || doneResult) return;
    setSubmitting(true);

    const paymentsPayload = rows.map((r) => ({
      payMethod: r.payMethod,
      tenderedAmountFen: yuanToFen(r.amountYuan ?? 0),
    }));

    const res = await invokeIpc('pos:checkout', {
      cart,
      expectedPayableFen: calc.payableAmountFen,
      payments: paymentsPayload,
    });

    setSubmitting(false);
    if (!res.ok) {
      playBeepError(enableSound);
      showAppError(res.error);
      return;
    }

    playBeepSuccess(enableSound);
    setDoneResult(res.data);
  };

  // 结账已完成：展示大字找零 + 小票预览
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
      width={720}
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
            onClick={() => void handleSubmit()}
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
          marginBottom: 16,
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

      {/* 快捷支付方式选择条 */}
      <div style={{ marginBottom: 14 }}>
        <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
          1. 一键切换单一支付方式（微信/支付宝为顾客扫码后店员确认记账）：
        </Typography.Text>
        <Space wrap size={10}>
          {payMethods.map((pm) => {
            const active = rows.length === 1 && rows[0]?.payMethod === pm.code;
            return (
              <Button
                key={pm.code}
                size="large"
                type={active ? 'primary' : 'default'}
                style={{ minWidth: 125, height: 46, fontWeight: 600 }}
                onClick={() => setSingleQuickMethod(pm.code)}
              >
                {pm.name}
              </Button>
            );
          })}
        </Space>
      </div>

      {/* 现金快捷面额大按钮 */}
      <div style={{ marginBottom: 14 }}>
        <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>
          现金快捷实收按钮：
        </Typography.Text>
        <Space wrap>
          <Button onClick={() => setSingleQuickMethod('cash', calc.payableAmountFen)}>
            刚好 ({fenToYuanString(calc.payableAmountFen, true)})
          </Button>
          <Button onClick={() => setSingleQuickMethod('cash', computeRoundUpFen(calc.payableAmountFen))}>
            凑整 ({fenToYuanString(computeRoundUpFen(calc.payableAmountFen), true)})
          </Button>
          {[1000, 2000, 5000, 10000].map((fen) => (
            <Button
              key={fen}
              disabled={fen < calc.payableAmountFen && rows.length === 1}
              onClick={() => setSingleQuickMethod('cash', fen)}
            >
              {fenToYuanString(fen, true)}
            </Button>
          ))}
        </Space>
      </div>

      <Divider style={{ margin: '12px 0' }} />

      {/* 实收明细与组合支付编辑区 */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <Typography.Text strong>2. 收款金额明细（可添加多种方式组合支付）：</Typography.Text>
          <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={addComboRow}>
            添加组合支付方式
          </Button>
        </div>

        {rows.map((r, idx) => (
          <Row gutter={12} key={r.id} style={{ marginBottom: 10 }} align="middle">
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
                  if (shortFen === 0) void handleSubmit();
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
        ))}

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
