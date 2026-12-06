/**
 * F2 收银台会员快速查询（支持卡号 / 手机号 / 手机后四位）与现场快速注册会员弹窗
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Divider,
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
import { SearchOutlined, UserAddOutlined, WalletOutlined } from '@ant-design/icons';
import { bpToFoldString, fenToYuanString, yuanToFen } from '@shared/money';
import type { CartMemberSnapshot } from '@shared/types/pos';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useHasPermission } from '../../../components/PermissionGuard';

const MemberBindBody: React.FC<{
  currentMember: CartMemberSnapshot | null;
  onSelect: (m: CartMemberSnapshot | null) => void;
  onClose: () => void;
}> = ({ currentMember, onSelect, onClose }) => {
  const canCreateMember = useHasPermission('member.create');
  const canRecharge = useHasPermission('member.recharge');

  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<CartMemberSnapshot[]>([]);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm<{ phone: string; name: string }>();
  const [quickRechargeYuan, setQuickRechargeYuan] = useState<number>(200);
  const [quickRechargeMethod, setQuickRechargeMethod] = useState<string>('wechat');
  const [recharging, setRecharging] = useState(false);

  const searchRef = useRef<InputRef>(null);

  useEffect(() => {
    const t = setTimeout(() => searchRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  const doSearch = async (kw: string): Promise<void> => {
    if (!kw.trim()) {
      setResults([]);
      return;
    }
    const res = await invokeIpc('pos:searchMember', { keyword: kw.trim() });
    if (res.ok) {
      setResults(res.data);
      setHighlightIdx(0);
      if (res.data.length === 1) {
        onSelect(res.data[0]!);
        message.success(`已绑定会员：${res.data[0]!.name}（${res.data[0]!.levelName}）`);
        onClose();
      }
    } else {
      showAppError(res.error);
    }
  };

  const handleQuickCreate = async (): Promise<void> => {
    try {
      const vals = await createForm.validateFields();
      setCreating(true);
      const res = await invokeIpc('pos:quickCreateMember', vals);
      setCreating(false);
      if (!res.ok) return showAppError(res.error);

      onSelect(res.data);
      message.success(`新会员「${res.data.name}」注册成功并已绑定到当前交易`);
      onClose();
    } catch {
      setCreating(false);
    }
  };

  return (
    <Modal
      open
      title="会员查询与快速新增 (F2)"
      width={680}
      onCancel={onClose}
      footer={
        <Space>
          {currentMember && (
            <Button
              danger
              onClick={() => {
                onSelect(null);
                onClose();
              }}
            >
              取消当前会员绑定
            </Button>
          )}
          <Button onClick={onClose}>关闭 (Esc)</Button>
        </Space>
      }
    >
      {currentMember && (
        <Alert
          type={currentMember.isBirthdayToday ? 'warning' : 'info'}
          showIcon
          style={{ marginBottom: 12 }}
          message={
            <Space wrap>
              <strong>
                当前已绑定：{currentMember.name} ({currentMember.cardNo})
              </strong>
              <Tag color="gold">
                {currentMember.levelName} · {bpToFoldString(currentMember.discountBp)}
              </Tag>
              {currentMember.isBirthdayToday && <Tag color="magenta">今日生日专享折扣已生效</Tag>}
              <span>
                储值：<strong>{fenToYuanString(currentMember.totalBalanceFen, true)}</strong>
                {currentMember.balancePrincipalFen !== undefined &&
                  ` (本 ${fenToYuanString(currentMember.balancePrincipalFen)} / 赠 ${fenToYuanString(currentMember.balanceGiftFen ?? 0)})`}
              </span>
            </Space>
          }
          description={
            canRecharge ? (
              <Space wrap style={{ marginTop: 6 }}>
                <span>前台快捷储值：</span>
                {[100, 200, 500].map((y) => (
                  <Button key={y} size="small" onClick={() => setQuickRechargeYuan(y)}>
                    ¥{y}
                  </Button>
                ))}
                <InputNumber
                  size="small"
                  min={1}
                  precision={2}
                  prefix="¥"
                  value={quickRechargeYuan}
                  onChange={(v) => setQuickRechargeYuan(v ?? 0)}
                  style={{ width: 95 }}
                />
                <Select
                  size="small"
                  value={quickRechargeMethod}
                  onChange={setQuickRechargeMethod}
                  style={{ width: 95 }}
                  options={[
                    { value: 'wechat', label: '微信' },
                    { value: 'alipay', label: '支付宝' },
                    { value: 'cash', label: '现金' },
                  ]}
                />
                <Button
                  size="small"
                  type="primary"
                  icon={<WalletOutlined />}
                  loading={recharging}
                  onClick={() => {
                    setRecharging(true);
                    invokeIpc('member:recharge', {
                      memberId: currentMember.id,
                      principalAmountFen: yuanToFen(quickRechargeYuan),
                      giftAmountFen: 0,
                      giftPoints: 0,
                      payMethod: quickRechargeMethod,
                      remark: '收银台现场快捷充值',
                    }).then((res) => {
                      setRecharging(false);
                      if (!res.ok) return showAppError(res.error);
                      message.success(
                        `充值成功！本金 +¥${fenToYuanString(res.data.principalAmountFen)}，赠送 +¥${fenToYuanString(res.data.giftAmountFen)}`,
                      );
                      invokeIpc('pos:searchMember', { keyword: currentMember.phone }).then((s) => {
                        if (s.ok && s.data[0]) onSelect(s.data[0]);
                      });
                    });
                  }}
                >
                  立即充值
                </Button>
              </Space>
            ) : undefined
          }
        />
      )}

      <Input.Search
        ref={searchRef}
        size="large"
        enterButton="查询会员 (Enter)"
        prefix={<SearchOutlined />}
        placeholder="扫会员卡 / 输入手机号 / 手机后 4 位（演示可输 8001 或 13910018001）"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        onSearch={(v) => void doSearch(v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && results.length > 0) {
            e.preventDefault();
            setHighlightIdx((i) => Math.min(results.length - 1, i + 1));
          } else if (e.key === 'ArrowUp' && results.length > 0) {
            e.preventDefault();
            setHighlightIdx((i) => Math.max(0, i - 1));
          } else if (e.key === 'Enter' && results.length > 1 && results[highlightIdx]) {
            e.preventDefault();
            onSelect(results[highlightIdx]);
            onClose();
          }
        }}
        style={{ marginBottom: 12 }}
      />

      {results.length > 0 && (
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={results}
          onRow={(record, idx) => ({
            onClick: () => {
              onSelect(record);
              onClose();
            },
            style: {
              cursor: 'pointer',
              background: idx === highlightIdx ? '#dbeafe' : undefined,
            },
          })}
          columns={[
            { title: '会员卡号', dataIndex: 'cardNo', width: 110 },
            { title: '姓名', dataIndex: 'name', width: 100, render: (v: string) => <strong>{v}</strong> },
            { title: '手机号', dataIndex: 'phone', width: 130 },
            {
              title: '等级权益',
              key: 'level',
              render: (_, r) => (
                <Tag color="gold">
                  {r.levelName} · {bpToFoldString(r.discountBp)}
                </Tag>
              ),
            },
            { title: '积分', dataIndex: 'points', width: 80, align: 'right' },
            {
              title: '储值余额',
              dataIndex: 'totalBalanceFen',
              width: 100,
              align: 'right',
              render: (v: number) => fenToYuanString(v, true),
            },
          ]}
        />
      )}

      {canCreateMember && (
        <>
          <Divider plain style={{ margin: '16px 0 12px' }}>
            新顾客？10 秒快速注册会员
          </Divider>
          <Form form={createForm} layout="inline" onFinish={handleQuickCreate}>
            <Form.Item
              name="phone"
              rules={[
                { required: true, message: '请输入11位手机号' },
                { pattern: /^1\d{10}$/, message: '手机号格式不正确' },
              ]}
            >
              <Input placeholder="11 位手机号 *" style={{ width: 190 }} />
            </Form.Item>
            <Form.Item name="name">
              <Input placeholder="顾客姓名（选填）" style={{ width: 160 }} />
            </Form.Item>
            <Form.Item>
              <Button type="primary" htmlType="submit" icon={<UserAddOutlined />} loading={creating}>
                立即注册并绑定
              </Button>
            </Form.Item>
          </Form>
        </>
      )}

      <Typography.Text type="secondary" style={{ display: 'block', marginTop: 10, fontSize: 12 }}>
        绑定会员后，购物车自动按对顾客最优惠原则应用「商品会员特惠价」或「会员等级折扣」。
      </Typography.Text>
    </Modal>
  );
};

export const MemberBindModal: React.FC<{
  open: boolean;
  currentMember: CartMemberSnapshot | null;
  onSelect: (m: CartMemberSnapshot | null) => void;
  onClose: () => void;
}> = ({ open, currentMember, onSelect, onClose }) => {
  if (!open) return null;
  return <MemberBindBody currentMember={currentMember} onSelect={onSelect} onClose={onClose} />;
};
