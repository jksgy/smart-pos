/**
 * 购物车行数量修改 (*)、单品改价/单品折扣 (/)、以及整单折扣/议价 (F6) 弹窗组件
 * 全程集成 RBAC 权限点、员工最大折扣率校验与“店长单次授权”闭环
 */

import React, { useState } from 'react';
import { Button, Input, InputNumber, Modal, Radio, Space, Tag, Typography, message } from 'antd';
import { DashboardOutlined } from '@ant-design/icons';
import {
  bpToFoldString,
  fenToYuanString,
  foldToBp,
  milliToQtyString,
  qtyToMilli,
  yuanToFen,
} from '@shared/money';
import { canApplyDiscount, hasPermission } from '@shared/permissions';
import { SCALE_PROTOCOL_LABELS } from '@shared/types/backup-hardware';
import type { CartLineInput, OrderLevelManualAdjustment } from '@shared/types/pos';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useAppStore } from '../../../stores/app-store';

/** 1. 修改当前行商品数量弹窗 (*，称重商品支持一键电子秤读重) */
const QtyEditBody: React.FC<{
  line: CartLineInput;
  onConfirm: (qtyMilli: number) => void;
  onClose: () => void;
}> = ({ line, onConfirm, onClose }) => {
  const isWeighted = line.itemType === 'weighted';
  const [val, setVal] = useState<number>(() =>
    Number(milliToQtyString(line.qtyMilli, isWeighted)),
  );
  const [readingScale, setReadingScale] = useState(false);
  const [scaleNote, setScaleNote] = useState<string | null>(null);

  const handleReadScale = async (): Promise<void> => {
    setReadingScale(true);
    const res = await invokeIpc('hardware:readScaleWeight');
    setReadingScale(false);
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    const kgNum = Number(milliToQtyString(res.data.weightMilli, true));
    setVal(kgNum);
    setScaleNote(
      `${SCALE_PROTOCOL_LABELS[res.data.protocol]} · ${res.data.stable ? '称重稳定' : '称盘波动中'} (${kgNum} kg)`,
    );
    if (!res.data.stable) {
      message.warning('电子秤当前数值尚未完全稳定，请核对后再确认');
    } else {
      message.success(`已读取电子秤净重：${kgNum} kg`);
    }
  };

  const handleOk = (): void => {
    try {
      const milli = qtyToMilli(val, isWeighted);
      if (milli <= 0) {
        message.warning('数量必须大于 0');
        return;
      }
      onConfirm(milli);
      onClose();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '数量格式不正确');
    }
  };

  return (
    <Modal
      open
      title={`修改数量 — ${line.productName}`}
      okText="确定 (Enter)"
      onOk={handleOk}
      onCancel={onClose}
      width={420}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Typography.Text type="secondary">
          {isWeighted ? '称重商品精确到克（最多 3 位小数）：' : '计件商品请输入正整数数量：'}
        </Typography.Text>
        {isWeighted && (
          <Button
            size="small"
            type="primary"
            ghost
            icon={<DashboardOutlined />}
            loading={readingScale}
            onClick={() => void handleReadScale()}
          >
            电子秤读重
          </Button>
        )}
      </div>
      <InputNumber
        autoFocus
        size="large"
        min={isWeighted ? 0.001 : 1}
        precision={isWeighted ? 3 : 0}
        value={val}
        onChange={(v) => setVal(v ?? 1)}
        onPressEnter={handleOk}
        style={{ width: '100%', marginTop: 10 }}
      />
      {scaleNote && (
        <div style={{ marginTop: 8 }}>
          <Tag color="cyan">{scaleNote}</Tag>
        </div>
      )}
    </Modal>
  );
};

export const QtyEditModal: React.FC<{
  line: CartLineInput | null;
  onConfirm: (qtyMilli: number) => void;
  onClose: () => void;
}> = ({ line, onConfirm, onClose }) => {
  if (!line) return null;
  return <QtyEditBody line={line} onConfirm={onConfirm} onClose={onClose} />;
};

/** 2. 单品改价 / 单品折扣弹窗 (/) */
const LinePriceAdjustBody: React.FC<{
  line: CartLineInput;
  onApply: (patch: {
    manualUnitPriceFen: number | null;
    manualDiscountBp: number | null;
    priceChangedBy: number | null;
  }) => void;
  onClose: () => void;
}> = ({ line, onApply, onClose }) => {
  const session = useAppStore((s) => s.session)!;
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);

  const [mode, setMode] = useState<'price' | 'discount'>('price');
  const [priceYuan, setPriceYuan] = useState<number>(() =>
    Number(fenToYuanString(line.manualUnitPriceFen ?? line.retailPriceFen)),
  );
  const [foldVal, setFoldVal] = useState<number>(() =>
    line.manualDiscountBp !== null ? line.manualDiscountBp / 1000 : 9.0,
  );
  const [reason, setReason] = useState('临期/包装微瑕现场议价');

  const handleConfirm = async (): Promise<void> => {
    if (mode === 'price') {
      const targetFen = yuanToFen(priceYuan);
      const selfHas = hasPermission(session.permissions, 'pos.change_price', session.isOwner);
      let authorizerId: number | null = session.employee.id;

      if (!selfHas) {
        const auth = await requestSupervisorAuth({
          title: `单品改价 — ${line.productName} -> ¥${fenToYuanString(targetFen)}`,
          requiredPermission: 'pos.change_price',
          defaultReason: reason,
        });
        if (!auth) return;
        authorizerId = auth.authorizerId;
        await invokeIpc('pos:recordAudit', {
          action: 'pos.change_price',
          targetId: line.barcode,
          beforeValue: { retailPriceFen: line.retailPriceFen },
          afterValue: { manualUnitPriceFen: targetFen },
          reason,
          grantToken: auth.grantToken,
        });
      } else {
        await invokeIpc('pos:recordAudit', {
          action: 'pos.change_price',
          targetId: line.barcode,
          beforeValue: { retailPriceFen: line.retailPriceFen },
          afterValue: { manualUnitPriceFen: targetFen },
          reason,
        });
      }

      onApply({ manualUnitPriceFen: targetFen, manualDiscountBp: null, priceChangedBy: authorizerId });
      onClose();
    } else {
      const bp = foldToBp(foldVal);
      const selfHasPerm = hasPermission(session.permissions, 'pos.discount', session.isOwner);
      const selfWithin = canApplyDiscount(
        session.employee.effectiveMaxDiscountBp,
        bp,
        session.isOwner,
      );
      let authorizerId: number | null = session.employee.id;

      if (!selfHasPerm || !selfWithin) {
        const auth = await requestSupervisorAuth({
          title: `单品折扣 — ${line.productName} (${bpToFoldString(bp)})`,
          requiredPermission: 'pos.discount',
          requiredDiscountBp: bp,
          defaultReason: reason,
        });
        if (!auth) return;
        authorizerId = auth.authorizerId;
      }

      onApply({ manualUnitPriceFen: null, manualDiscountBp: bp, priceChangedBy: authorizerId });
      onClose();
    }
  };

  return (
    <Modal
      open
      title={`单品调价 / 折扣 — ${line.productName}`}
      okText="应用调价 (Enter)"
      width={440}
      onOk={() => void handleConfirm()}
      onCancel={onClose}
      footer={
        <Space>
          {(line.manualUnitPriceFen !== null || line.manualDiscountBp !== null) && (
            <Button
              onClick={() => {
                onApply({ manualUnitPriceFen: null, manualDiscountBp: null, priceChangedBy: null });
                onClose();
              }}
            >
              恢复原零售价
            </Button>
          )}
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" onClick={() => void handleConfirm()}>
            确定 (Enter)
          </Button>
        </Space>
      }
    >
      <div style={{ marginBottom: 14 }}>
        <Typography.Text type="secondary">
          原零售价：<strong>{fenToYuanString(line.retailPriceFen, true)}</strong>
        </Typography.Text>
      </div>

      <Radio.Group
        value={mode}
        onChange={(e) => setMode(e.target.value)}
        optionType="button"
        buttonStyle="solid"
        style={{ marginBottom: 14 }}
      >
        <Radio.Button value="price">直接指定单价 (元)</Radio.Button>
        <Radio.Button value="discount">按折扣率打折 (折)</Radio.Button>
      </Radio.Group>

      {mode === 'price' ? (
        <InputNumber
          autoFocus
          size="large"
          min={0}
          precision={2}
          value={priceYuan}
          onChange={(v) => setPriceYuan(v ?? 0)}
          onPressEnter={() => void handleConfirm()}
          addonBefore="新单价 ¥"
          style={{ width: '100%', marginBottom: 12 }}
        />
      ) : (
        <Space style={{ marginBottom: 12 }}>
          <InputNumber
            autoFocus
            size="large"
            min={0.1}
            max={10}
            step={0.5}
            precision={1}
            value={foldVal}
            onChange={(v) => setFoldVal(v ?? 9)}
            onPressEnter={() => void handleConfirm()}
          />
          <Tag color="orange">{bpToFoldString(foldToBp(foldVal))}</Tag>
        </Space>
      )}

      <Input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="改价/打折原因（记入操作审计日志）"
      />
    </Modal>
  );
};

export const LinePriceAdjustModal: React.FC<{
  line: CartLineInput | null;
  onApply: (patch: {
    manualUnitPriceFen: number | null;
    manualDiscountBp: number | null;
    priceChangedBy: number | null;
  }) => void;
  onClose: () => void;
}> = ({ line, onApply, onClose }) => {
  if (!line) return null;
  return <LinePriceAdjustBody line={line} onApply={onApply} onClose={onClose} />;
};

/** 3. F6 整单折扣 / 整单议价弹窗 */
const OrderAdjustBody: React.FC<{
  currentSubtotalFen: number;
  currentAdj: OrderLevelManualAdjustment;
  onApply: (adj: OrderLevelManualAdjustment) => void;
  onClose: () => void;
}> = ({ currentSubtotalFen, currentAdj, onApply, onClose }) => {
  const session = useAppStore((s) => s.session)!;
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);

  const [mode, setMode] = useState<'discount_bp' | 'bargain_amount'>(
    currentAdj.mode === 'bargain_amount' ? 'bargain_amount' : 'discount_bp',
  );
  const [foldVal, setFoldVal] = useState<number>(() =>
    currentAdj.discountBp !== undefined ? currentAdj.discountBp / 1000 : 9.5,
  );
  const [bargainYuan, setBargainYuan] = useState<number>(() =>
    Number(fenToYuanString(currentAdj.bargainAmountFen ?? currentSubtotalFen)),
  );
  const [reason, setReason] = useState(currentAdj.reason ?? '整单团购优惠');

  const handleConfirm = async (): Promise<void> => {
    if (mode === 'discount_bp') {
      const bp = foldToBp(foldVal);
      const selfHas = hasPermission(session.permissions, 'pos.discount', session.isOwner);
      const within = canApplyDiscount(
        session.employee.effectiveMaxDiscountBp,
        bp,
        session.isOwner,
      );
      let authorizerId: number | null = null;

      if (!selfHas || !within) {
        const auth = await requestSupervisorAuth({
          title: `整单打折 (${bpToFoldString(bp)})`,
          requiredPermission: 'pos.discount',
          requiredDiscountBp: bp,
          defaultReason: reason,
        });
        if (!auth) return;
        authorizerId = auth.authorizerId;
      }

      onApply({ mode: 'discount_bp', discountBp: bp, authorizerId, reason });
      onClose();
    } else {
      const targetFen = yuanToFen(bargainYuan);
      if (targetFen > currentSubtotalFen) {
        message.warning('议价目标金额不能高于当前折前小计');
        return;
      }
      const equivalentBp =
        currentSubtotalFen > 0
          ? Math.floor((targetFen * 10000) / currentSubtotalFen)
          : 10000;

      const selfHas = hasPermission(session.permissions, 'pos.change_price', session.isOwner);
      const within = canApplyDiscount(
        session.employee.effectiveMaxDiscountBp,
        equivalentBp,
        session.isOwner,
      );
      let authorizerId: number | null = null;

      if (!selfHas || !within) {
        const auth = await requestSupervisorAuth({
          title: `整单议价 -> ¥${fenToYuanString(targetFen)}`,
          requiredPermission: 'pos.change_price',
          requiredDiscountBp: equivalentBp,
          defaultReason: reason,
        });
        if (!auth) return;
        authorizerId = auth.authorizerId;
      }

      onApply({
        mode: 'bargain_amount',
        bargainAmountFen: targetFen,
        authorizerId,
        reason,
      });
      onClose();
    }
  };

  return (
    <Modal
      open
      title="整单折扣 / 整单议价 (F6)"
      width={460}
      onCancel={onClose}
      footer={
        <Space>
          {currentAdj.mode !== 'none' && (
            <Button
              danger
              onClick={() => {
                onApply({ mode: 'none' });
                onClose();
              }}
            >
              清除整单优惠
            </Button>
          )}
          <Button onClick={onClose}>取消 (Esc)</Button>
          <Button type="primary" onClick={() => void handleConfirm()}>
            应用整单优惠 (Enter)
          </Button>
        </Space>
      }
    >
      <Typography.Paragraph>
        当前商品小计：<strong>{fenToYuanString(currentSubtotalFen, true)}</strong> · 您的最大折扣额度：
        <Tag color="blue" style={{ marginLeft: 4 }}>
          {bpToFoldString(session.employee.effectiveMaxDiscountBp)}
        </Tag>
      </Typography.Paragraph>

      <Radio.Group
        value={mode}
        onChange={(e) => setMode(e.target.value)}
        optionType="button"
        buttonStyle="solid"
        style={{ marginBottom: 14 }}
      >
        <Radio.Button value="discount_bp">整单按比例打折</Radio.Button>
        <Radio.Button value="bargain_amount">整单直接议价 (一口价)</Radio.Button>
      </Radio.Group>

      {mode === 'discount_bp' ? (
        <div style={{ marginBottom: 12 }}>
          <Space>
            <InputNumber
              autoFocus
              size="large"
              min={0.1}
              max={10}
              step={0.5}
              precision={1}
              value={foldVal}
              onChange={(v) => setFoldVal(v ?? 9.5)}
              onPressEnter={() => void handleConfirm()}
            />
            <Tag color="orange">{bpToFoldString(foldToBp(foldVal))}</Tag>
          </Space>
        </div>
      ) : (
        <InputNumber
          autoFocus
          size="large"
          min={0}
          precision={2}
          value={bargainYuan}
          onChange={(v) => setBargainYuan(v ?? 0)}
          onPressEnter={() => void handleConfirm()}
          addonBefore="整单谈妥实收 ¥"
          style={{ width: '100%', marginBottom: 12 }}
        />
      )}

      <Input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="优惠备注原因"
      />
    </Modal>
  );
};

export const OrderAdjustModal: React.FC<{
  open: boolean;
  currentSubtotalFen: number;
  currentAdj: OrderLevelManualAdjustment;
  onApply: (adj: OrderLevelManualAdjustment) => void;
  onClose: () => void;
}> = (props) => {
  if (!props.open) return null;
  return <OrderAdjustBody {...props} />;
};
