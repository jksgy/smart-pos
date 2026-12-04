/**
 * F4 挂单备注弹窗 与 F5 挂单取回列表弹窗（含挂单超时醒目提醒，见需求第 5.1 节）
 */

import React, { useEffect, useState } from 'react';
import { Button, Input, Modal, Popconfirm, Space, Table, Tag, Typography, message } from 'antd';
import { ClockCircleOutlined } from '@ant-design/icons';
import { fenToYuanString } from '@shared/money';
import type { CartSnapshot, SuspendedOrderDTO } from '@shared/types/pos';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../../api/ipc-client';

/** 1. F4 挂单确认弹窗 */
const SuspendInputBody: React.FC<{
  cart: CartSnapshot;
  onSuspended: () => void;
  onClose: () => void;
}> = ({ cart, onSuspended, onClose }) => {
  const [remark, setRemark] = useState('');
  const [saving, setSaving] = useState(false);

  const handleConfirm = async (): Promise<void> => {
    setSaving(true);
    const res = await invokeIpc('pos:suspendCart', { cart, remark });
    setSaving(false);
    if (!res.ok) return showAppError(res.error);
    message.success('当前交易已挂单保存，重启软件也不会丢失');
    onSuspended();
    onClose();
  };

  return (
    <Modal
      open
      title="挂起当前交易 (F4)"
      okText="确认挂单 (Enter)"
      cancelText="取消 (Esc)"
      confirmLoading={saving}
      onOk={() => void handleConfirm()}
      onCancel={onClose}
      width={420}
    >
      <Typography.Paragraph type="secondary">
        挂单将完整保存当前购物车的 {cart.lines.length} 行商品与会员信息，方便先为下一位顾客结账。
      </Typography.Paragraph>
      <Input
        autoFocus
        size="large"
        value={remark}
        onChange={(e) => setRemark(e.target.value)}
        onPressEnter={() => void handleConfirm()}
        placeholder="选填挂单备注（如：蓝衣顾客去拿酸奶）"
      />
    </Modal>
  );
};

export const SuspendInputModal: React.FC<{
  open: boolean;
  cart: CartSnapshot;
  onSuspended: () => void;
  onClose: () => void;
}> = ({ open, cart, onSuspended, onClose }) => {
  if (!open) return null;
  return <SuspendInputBody cart={cart} onSuspended={onSuspended} onClose={onClose} />;
};

/** 2. F5 取单列表弹窗 */
const ResumeListBody: React.FC<{
  warnMinutes: number;
  hasActiveCart: boolean;
  onResumed: (cart: CartSnapshot, remainingCount: number) => void;
  onCountChange: (cnt: number) => void;
  onClose: () => void;
}> = ({ warnMinutes, hasActiveCart, onResumed, onCountChange, onClose }) => {
  const [items, setItems] = useState<SuspendedOrderDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [nowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    let active = true;
    invokeIpc('pos:listSuspended').then((res) => {
      if (!active) return;
      setLoading(false);
      if (res.ok) {
        setItems(res.data);
        onCountChange(res.data.length);
      } else {
        showAppError(res.error);
      }
    });
    return () => {
      active = false;
    };
  }, [onCountChange]);

  const handleResume = async (row: SuspendedOrderDTO): Promise<void> => {
    if (hasActiveCart) {
      message.warning('当前购物车中已有商品，请先挂单或清空后再取回挂单');
      return;
    }
    const res = await invokeIpc('pos:resumeSuspended', { id: row.id });
    if (!res.ok) return showAppError(res.error);
    const nextCnt = Math.max(0, items.length - 1);
    message.success('挂单已恢复到购物车');
    onResumed(res.data, nextCnt);
    onClose();
  };

  const handleCancelOrder = async (id: string): Promise<void> => {
    const res = await invokeIpc('pos:cancelSuspended', { id });
    if (!res.ok) return showAppError(res.error);
    const next = items.filter((i) => i.id !== id);
    setItems(next);
    onCountChange(next.length);
    message.success('已作废移除该笔挂单');
  };

  return (
    <Modal
      open
      title={`待取回挂单列表 (F5) — 共 ${items.length} 笔`}
      width={740}
      onCancel={onClose}
      footer={<Button onClick={onClose}>关闭 (Esc)</Button>}
    >
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={items}
        pagination={{ pageSize: 8 }}
        columns={[
          {
            title: '挂单时间',
            dataIndex: 'createdAt',
            width: 195,
            render: (ts: number) => {
              const elapsedMin = Math.floor((nowMs - ts) / 60000);
              const isOverdue = warnMinutes > 0 && elapsedMin >= warnMinutes;
              return (
                <div>
                  <div>{formatDateTime(ts)}</div>
                  {isOverdue && (
                    <Tag icon={<ClockCircleOutlined />} color="error" style={{ marginTop: 2 }}>
                      已超时 {elapsedMin} 分钟
                    </Tag>
                  )}
                </div>
              );
            },
          },
          { title: '商品行数', dataIndex: 'lineCount', width: 85, render: (v: number) => `${v} 行` },
          {
            title: '应付金额',
            dataIndex: 'amountFen',
            width: 110,
            align: 'right',
            render: (v: number) => (
              <strong style={{ color: '#dc2626' }}>{fenToYuanString(v, true)}</strong>
            ),
          },
          {
            title: '会员 / 备注',
            key: 'remark',
            render: (_, r) => (
              <div>
                {r.memberName && <Tag color="gold">{r.memberName}</Tag>}
                <span>{r.remark || '（无备注）'}</span>
              </div>
            ),
          },
          { title: '挂单人', dataIndex: 'cashierName', width: 90 },
          {
            title: '操作',
            width: 145,
            render: (_, r) => (
              <Space>
                <Button type="primary" size="small" onClick={() => void handleResume(r)}>
                  取单
                </Button>
                <Popconfirm title="确定作废这笔挂单吗？" onConfirm={() => void handleCancelOrder(r.id)}>
                  <Button danger size="small">
                    作废
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
    </Modal>
  );
};

export const ResumeListModal: React.FC<{
  open: boolean;
  warnMinutes: number;
  hasActiveCart: boolean;
  onResumed: (cart: CartSnapshot, remainingCount: number) => void;
  onCountChange: (cnt: number) => void;
  onClose: () => void;
}> = (props) => {
  if (!props.open) return null;
  return <ResumeListBody {...props} />;
};
