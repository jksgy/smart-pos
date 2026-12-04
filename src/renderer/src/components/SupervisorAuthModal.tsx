/**
 * 店长单次授权弹窗（见需求第 4 节 & 第 8 节）
 *
 * 特性：
 * - 收银员执行无权限操作（如手动开钱箱、大额折扣、改价、退货）时弹出；
 * - 支持“工号 + 密码”或“刷员工卡”两种方式；
 * - 弹窗打开后自动聚焦到首个输入框，支持全程纯键盘 Enter 提交、Esc 取消；
 * - 授权通过后返回主进程签发的一次性 grantToken 并记录授权人。
 */

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Form, Input, Modal, Radio, Space, Tag, Typography } from 'antd';
import type { InputRef } from 'antd';
import { SafetyCertificateOutlined, CreditCardOutlined, KeyOutlined } from '@ant-design/icons';
import { bpToFoldString } from '@shared/money';
import { PERMISSION_DEFINITIONS } from '@shared/permissions';
import { invokeIpc } from '../api/ipc-client';
import { SupervisorPromptState, useAppStore } from '../stores/app-store';
import { playBeepError, playBeepSuccess } from '../utils/sound';

const SupervisorAuthBody: React.FC<{ prompt: SupervisorPromptState }> = ({ prompt }) => {
  const closeSupervisorAuth = useAppStore((s) => s.closeSupervisorAuth);
  const enableSound = useAppStore((s) => s.businessSettings.enableSound);

  const [authMode, setAuthMode] = useState<'password' | 'card'>('password');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [form] = Form.useForm<{
    code: string;
    password: string;
    cardCode: string;
    reason: string;
  }>();

  const codeInputRef = useRef<InputRef>(null);
  const cardInputRef = useRef<InputRef>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      if (authMode === 'password') {
        codeInputRef.current?.focus();
      } else {
        cardInputRef.current?.focus();
      }
    }, 60);
    return () => clearTimeout(t);
  }, [authMode]);

  const permName = prompt.requiredPermission
    ? PERMISSION_DEFINITIONS.find((p) => p.code === prompt.requiredPermission)?.name ??
      prompt.requiredPermission
    : null;

  const handleSubmit = async (): Promise<void> => {
    try {
      const values = await form.validateFields();
      setSubmitting(true);
      setErrorMsg(null);

      const res = await invokeIpc('auth:supervisorAuthorize', {
        mode: authMode,
        code: values.code,
        password: values.password,
        cardCode: values.cardCode,
        requiredPermission: prompt.requiredPermission,
        requiredDiscountBp: prompt.requiredDiscountBp,
        reason: values.reason,
      });

      setSubmitting(false);
      if (!res.ok) {
        playBeepError(enableSound);
        setErrorMsg(
          res.error.suggestion ? `${res.error.message}（${res.error.suggestion}）` : res.error.message,
        );
        return;
      }

      playBeepSuccess(enableSound);
      closeSupervisorAuth(res.data);
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={prompt.open}
      title={
        <Space>
          <SafetyCertificateOutlined style={{ color: '#d97706', fontSize: 20 }} />
          <span>店长 / 店主现场单次授权 — {prompt.title}</span>
        </Space>
      }
      okText="确认授权 (Enter)"
      cancelText="取消 (Esc)"
      confirmLoading={submitting}
      onOk={handleSubmit}
      onCancel={() => closeSupervisorAuth(null)}
      destroyOnClose
      maskClosable={false}
      width={460}
    >
      <div style={{ marginBottom: 12 }}>
        <Typography.Text type="secondary">本次申请放行内容：</Typography.Text>{' '}
        {permName && <Tag color="gold">{permName}</Tag>}
        {prompt.requiredDiscountBp !== undefined && (
          <Tag color="volcano">目标折扣：{bpToFoldString(prompt.requiredDiscountBp)}</Tag>
        )}
      </div>

      {errorMsg && <Alert type="error" showIcon message={errorMsg} style={{ marginBottom: 12 }} />}

      <div style={{ marginBottom: 16 }}>
        <Radio.Group
          value={authMode}
          onChange={(e) => {
            setErrorMsg(null);
            setAuthMode(e.target.value as 'password' | 'card');
          }}
          optionType="button"
          buttonStyle="solid"
        >
          <Radio.Button value="password">
            <KeyOutlined /> 工号 + 密码授权
          </Radio.Button>
          <Radio.Button value="card">
            <CreditCardOutlined /> 刷员工卡授权
          </Radio.Button>
        </Radio.Group>
      </div>

      <Form
        form={form}
        layout="vertical"
        initialValues={{ reason: prompt.defaultReason ?? '' }}
        onFinish={handleSubmit}
      >
        {authMode === 'password' ? (
          <>
            <Form.Item
              name="code"
              label="授权人工号（店长或店主）"
              rules={[{ required: true, message: '请输入店长或店主工号' }]}
            >
              <Input
                ref={codeInputRef}
                size="large"
                placeholder="例如：1001 或 1002"
                autoComplete="off"
              />
            </Form.Item>
            <Form.Item
              name="password"
              label="授权人密码"
              rules={[{ required: true, message: '请输入授权密码' }]}
            >
              <Input.Password
                size="large"
                placeholder="输入密码后按回车即可放行"
                onPressEnter={handleSubmit}
              />
            </Form.Item>
          </>
        ) : (
          <Form.Item
            name="cardCode"
            label="请刷店长或店主员工卡"
            rules={[{ required: true, message: '请用扫码枪扫描员工卡条码' }]}
          >
            <Input
              ref={cardInputRef}
              size="large"
              placeholder="扫码枪刷卡自动回车（演示店长卡：CARD1002）"
              autoComplete="off"
              onPressEnter={handleSubmit}
            />
          </Form.Item>
        )}

        <Form.Item name="reason" label="授权原因备注（选填，记入审计日志）">
          <Input placeholder="例如：顾客包装轻微破损议价 / 兑零钱开钱箱" onPressEnter={handleSubmit} />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export const SupervisorAuthModal: React.FC = () => {
  const prompt = useAppStore((s) => s.supervisorPrompt);
  if (!prompt.open) return null;
  return <SupervisorAuthBody prompt={prompt} />;
};
