/**
 * 收银台无码快捷商品面板、临时商品金额录入、以及扫到未知条码现场快速建档弹窗组件
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import type { InputRef } from 'antd';
import { AppstoreAddOutlined, PlusCircleOutlined } from '@ant-design/icons';
import { fenToYuanString, yuanToFen } from '@shared/money';
import type { QuickPanelGroupDTO, QuickPanelItemDTO } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useAppStore } from '../../../stores/app-store';

/** 1. 无码快捷商品面板与临时商品弹窗 */
export const QuickPanelModal: React.FC<{
  open: boolean;
  groups: QuickPanelGroupDTO[];
  onPickSkuBarcode: (barcode: string) => void;
  onAddTemp: (name: string, priceFen: number, qtyMilli: number) => void;
  onClose: () => void;
}> = ({ open, groups, onPickSkuBarcode, onAddTemp, onClose }) => {
  const [tempOpen, setTempOpen] = useState(false);
  const [tempName, setTempName] = useState('临时商品');
  const [tempPriceYuan, setTempPriceYuan] = useState<number>(5);
  const [tempQty, setTempQty] = useState<number>(1);
  const priceRef = useRef<InputRef>(null);

  const handleClickItem = (item: QuickPanelItemDTO): void => {
    if (item.itemType === 'temp') {
      setTempName(item.label || '临时商品');
      setTempPriceYuan(5);
      setTempQty(1);
      setTempOpen(true);
      setTimeout(() => priceRef.current?.focus(), 60);
      return;
    }
    if (item.barcode) {
      onPickSkuBarcode(item.barcode);
      onClose();
    }
  };

  const handleConfirmTemp = (): void => {
    try {
      const fen = yuanToFen(tempPriceYuan);
      if (fen < 0) {
        message.warning('金额不能为负数');
        return;
      }
      onAddTemp(tempName, fen, Math.max(1, Math.round(tempQty)) * 1000);
      setTempOpen(false);
      onClose();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '金额格式错误');
    }
  };

  return (
    <>
      <Modal
        open={open}
        title={
          <Space>
            <AppstoreAddOutlined />
            <span>无码快捷商品面板 / 临时商品</span>
          </Space>
        }
        width={680}
        onCancel={onClose}
        footer={
          <Space>
            <Button
              type="primary"
              ghost
              icon={<PlusCircleOutlined />}
              onClick={() => {
                setTempName('临时无码商品');
                setTempPriceYuan(5);
                setTempQty(1);
                setTempOpen(true);
              }}
            >
              直接输入临时商品金额
            </Button>
            <Button onClick={onClose}>关闭 (Esc)</Button>
          </Space>
        }
      >
        {groups.length === 0 ? (
          <Typography.Text type="secondary">暂无快捷商品分组，可点击下方按钮直接录入临时商品。</Typography.Text>
        ) : (
          <Tabs
            items={groups.map((g) => ({
              key: String(g.id),
              label: g.name,
              children: (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: 12,
                    padding: '6px 0',
                  }}
                >
                  {g.items.map((it) => (
                    <button
                      key={it.id}
                      type="button"
                      className="pos-touch-btn"
                      style={{
                        minHeight: 68,
                        borderColor: it.itemType === 'temp' ? '#f59e0b' : '#93c5fd',
                        background: it.itemType === 'temp' ? '#fffbeb' : '#eff6ff',
                        color: '#1e293b',
                      }}
                      onClick={() => handleClickItem(it)}
                    >
                      <span style={{ fontSize: 16, fontWeight: 700 }}>{it.label}</span>
                      {it.retailPriceFen !== null && (
                        <Tag color="red" style={{ margin: 0 }}>
                          {fenToYuanString(it.retailPriceFen, true)}
                        </Tag>
                      )}
                      {it.itemType === 'temp' && (
                        <span style={{ fontSize: 12, color: '#b45309' }}>点击输入单价</span>
                      )}
                    </button>
                  ))}
                </div>
              ),
            }))}
          />
        )}
      </Modal>

      <Modal
        open={tempOpen}
        title="录入无码临时商品"
        okText="加入购物车 (Enter)"
        onOk={handleConfirmTemp}
        onCancel={() => setTempOpen(false)}
        width={420}
        destroyOnClose
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <Typography.Text strong>临时商品名称：</Typography.Text>
            <Input
              size="large"
              value={tempName}
              onChange={(e) => setTempName(e.target.value)}
              style={{ marginTop: 6 }}
            />
          </div>
          <div>
            <Typography.Text strong>单价（元）：</Typography.Text>
            <InputNumber
              size="large"
              min={0}
              precision={2}
              value={tempPriceYuan}
              onChange={(v) => setTempPriceYuan(v ?? 0)}
              onPressEnter={handleConfirmTemp}
              style={{ width: '100%', marginTop: 6 }}
            />
          </div>
          <div>
            <Typography.Text strong>数量（件）：</Typography.Text>
            <InputNumber
              size="large"
              min={1}
              precision={0}
              value={tempQty}
              onChange={(v) => setTempQty(v ?? 1)}
              onPressEnter={handleConfirmTemp}
              style={{ width: '100%', marginTop: 6 }}
            />
          </div>
        </div>
      </Modal>
    </>
  );
};

/** 2. 扫到未知条码时：现场快速建档弹窗（见需求第 5.1 节第 8 条） */
const UnknownBarcodeBody: React.FC<{
  barcode: string;
  onCreated: (hit: PosSkuHitDTO) => void;
  onClose: () => void;
}> = ({ barcode, onCreated, onClose }) => {
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);
  const [form] = Form.useForm<{
    name: string;
    retailYuan: number;
    unitName: string;
    isWeighted: boolean;
  }>();
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<InputRef>(null);

  useEffect(() => {
    const t = setTimeout(() => nameRef.current?.focus(), 70);
    return () => clearTimeout(t);
  }, []);

  const submitCreate = async (grantToken?: string): Promise<void> => {
    try {
      const vals = await form.validateFields();
      setSaving(true);
      const res = await invokeIpc('pos:quickCreateProduct', {
        barcode,
        name: vals.name,
        retailPriceFen: yuanToFen(vals.retailYuan),
        unitName: vals.unitName || '个',
        isWeighted: vals.isWeighted,
        grantToken,
      });
      setSaving(false);

      if (res.ok) {
        message.success(`商品「${res.data.name}」已建档并加入购物车`);
        onCreated(res.data);
        onClose();
        return;
      }

      if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
        const auth = await requestSupervisorAuth({
          title: `收银台快速建档 (${barcode})`,
          requiredPermission: 'pos.quick_create_product',
          defaultReason: `新到货条码 ${barcode} 现场建档`,
        });
        if (auth) {
          await submitCreate(auth.grantToken);
        }
        return;
      }

      showAppError(res.error);
    } catch {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={`未找到条码「${barcode}」 — 现场快速建档`}
      okText="立即建档并入购物车 (Enter)"
      cancelText="取消 (Esc)"
      confirmLoading={saving}
      onOk={() => void submitCreate()}
      onCancel={onClose}
      width={460}
    >
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        该条码尚未录入商品库。您可直接填写名称与售价快速建档并继续收银（无建档权限时将自动提示店长单次授权）。
      </Typography.Paragraph>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ retailYuan: 5, unitName: '个', isWeighted: false }}
        onFinish={() => void submitCreate()}
      >
        <Form.Item
          name="name"
          label="商品名称"
          rules={[{ required: true, message: '请输入商品名称' }]}
        >
          <Input ref={nameRef} size="large" placeholder="输入新商品名称" />
        </Form.Item>
        <Space size={16} style={{ width: '100%' }}>
          <Form.Item
            name="retailYuan"
            label="零售价（元）"
            rules={[{ required: true, message: '请输入售价' }]}
          >
            <InputNumber size="large" min={0} precision={2} style={{ width: 170 }} />
          </Form.Item>
          <Form.Item name="unitName" label="单位">
            <Input size="large" style={{ width: 100 }} />
          </Form.Item>
          <Form.Item name="isWeighted" label="称重" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Space>
      </Form>
    </Modal>
  );
};

export const UnknownBarcodeModal: React.FC<{
  barcode: string | null;
  onCreated: (hit: PosSkuHitDTO) => void;
  onClose: () => void;
}> = ({ barcode, onCreated, onClose }) => {
  if (!barcode) return null;
  return <UnknownBarcodeBody barcode={barcode} onCreated={onCreated} onClose={onClose} />;
};
