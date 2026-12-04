/**
 * 收银台锁屏保护遮罩弹窗（快捷键默认 Ctrl+L 或 15 分钟无操作自动触发）
 */

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Space, Typography } from 'antd';
import type { InputRef } from 'antd';
import { LockOutlined, SwapOutlined } from '@ant-design/icons';
import type { SessionInfo } from '@shared/types/domain';
import { invokeIpc } from '../api/ipc-client';
import { useAppStore } from '../stores/app-store';
import { playBeepError, playBeepSuccess } from '../utils/sound';

const LockScreenInner: React.FC<{ session: SessionInfo }> = ({ session }) => {
  const applySession = useAppStore((s) => s.applySession);
  const clearSession = useAppStore((s) => s.clearSession);
  const enableSound = useAppStore((s) => s.businessSettings.enableSound);

  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const pwdRef = useRef<InputRef>(null);

  useEffect(() => {
    const t = setTimeout(() => pwdRef.current?.focus(), 80);
    return () => clearTimeout(t);
  }, []);

  const handleUnlock = async (): Promise<void> => {
    if (!password) {
      setErrorText('请输入解锁密码');
      return;
    }
    setLoading(true);
    setErrorText(null);
    const res = await invokeIpc('auth:unlock', { password });
    setLoading(false);

    if (!res.ok) {
      playBeepError(enableSound);
      setErrorText(res.error.message);
      setPassword('');
      pwdRef.current?.focus();
      return;
    }

    playBeepSuccess(enableSound);
    applySession(res.data);
  };

  const handleSwitchUser = async (): Promise<void> => {
    await invokeIpc('auth:logout');
    clearSession();
  };

  return (
    <div style={{ textAlign: 'center', padding: '12px 4px 4px' }}>
      <LockOutlined style={{ fontSize: 44, color: '#2563eb', marginBottom: 8 }} />
      <Typography.Title level={4} style={{ margin: '0 0 4px' }}>
        收银台已锁屏保护
      </Typography.Title>
      <Typography.Text type="secondary">
        当前当班员工：{session.employee.name}（工号 {session.employee.code} · {session.employee.roleName}）
      </Typography.Text>

      {errorText && (
        <Alert type="error" showIcon message={errorText} style={{ marginTop: 14, textAlign: 'left' }} />
      )}

      <Form onFinish={handleUnlock} style={{ marginTop: 18 }}>
        <Form.Item style={{ marginBottom: 14 }}>
          <Input.Password
            ref={pwdRef}
            size="large"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入当班员工密码或店主密码按回车解锁"
          />
        </Form.Item>
        <Space direction="vertical" style={{ width: '100%' }} size={10}>
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={loading}
            style={{ height: 46, fontWeight: 600 }}
          >
            立即解锁 (Enter)
          </Button>
          <Button icon={<SwapOutlined />} size="large" block onClick={handleSwitchUser}>
            退出并切换其他收银员登录
          </Button>
        </Space>
      </Form>
    </div>
  );
};

export const LockScreenModal: React.FC = () => {
  const session = useAppStore((s) => s.session);
  const isOpen = Boolean(session?.locked);

  if (!session) return null;

  return (
    <Modal
      open={isOpen}
      closable={false}
      keyboard={false}
      maskClosable={false}
      destroyOnClose
      footer={null}
      centered
      width={420}
      styles={{ mask: { backdropFilter: 'blur(8px)', backgroundColor: 'rgba(15, 23, 42, 0.82)' } }}
    >
      {isOpen && <LockScreenInner session={session} />}
    </Modal>
  );
};
