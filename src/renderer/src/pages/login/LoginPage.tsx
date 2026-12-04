/**
 * 收银系统员工登录页（支持工号+密码 / 员工卡扫码登录，全程支持纯键盘操作）
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Divider,
  Form,
  Input,
  Segmented,
  Space,
  Tag,
  Typography,
} from 'antd';
import type { InputRef } from 'antd';
import {
  UserOutlined,
  LockOutlined,
  CreditCardOutlined,
  DesktopOutlined,
  CheckCircleFilled,
} from '@ant-design/icons';
import { invokeIpc } from '../../api/ipc-client';
import { useAppStore } from '../../stores/app-store';
import { playBeepError, playBeepSuccess } from '../../utils/sound';

export const LoginPage: React.FC = () => {
  const store = useAppStore((s) => s.store);
  const terminal = useAppStore((s) => s.terminal);
  const appVersion = useAppStore((s) => s.appVersion);
  const hasDemoData = useAppStore((s) => s.hasDemoData);
  const enableSound = useAppStore((s) => s.businessSettings.enableSound);
  const applySession = useAppStore((s) => s.applySession);

  const [mode, setMode] = useState<'password' | 'card'>('password');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [form] = Form.useForm<{ code: string; password: string; cardCode: string }>();

  const codeRef = useRef<InputRef>(null);
  const pwdRef = useRef<InputRef>(null);
  const cardRef = useRef<InputRef>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      if (mode === 'password') {
        codeRef.current?.focus();
      } else {
        cardRef.current?.focus();
      }
    }, 60);
    return () => clearTimeout(t);
  }, [mode]);

  const handleLogin = async (): Promise<void> => {
    try {
      const vals = await form.validateFields();
      setLoading(true);
      setErrorMsg(null);

      const res =
        mode === 'password'
          ? await invokeIpc('auth:login', {
              mode: 'password',
              code: vals.code,
              password: vals.password,
            })
          : await invokeIpc('auth:login', {
              mode: 'card',
              cardCode: vals.cardCode,
            });

      setLoading(false);
      if (!res.ok) {
        playBeepError(enableSound);
        setErrorMsg(
          res.error.suggestion ? `${res.error.message}（${res.error.suggestion}）` : res.error.message,
        );
        return;
      }

      playBeepSuccess(enableSound);
      applySession(res.data);
    } catch {
      setLoading(false);
    }
  };

  const quickFillDemo = (code: string, pwd = ''): void => {
    setMode('password');
    form.setFieldsValue({ code, password: pwd });
    setTimeout(() => pwdRef.current?.focus(), 50);
  };

  return (
    <div
      style={{
        height: '100vh',
        background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <Card
        style={{
          width: 460,
          borderRadius: 14,
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.45)',
        }}
        styles={{ body: { padding: '32px 36px' } }}
      >
        <div style={{ textAlign: 'center', marginBottom: 20 }}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {store?.name ?? '智慧收银系统'}
          </Typography.Title>
          <Space size={8} style={{ marginTop: 8 }}>
            <Tag icon={<DesktopOutlined />} color="blue">
              收银机：{terminal?.code ?? '01'}（{terminal?.name ?? '本机'}）
            </Tag>
            <Tag icon={<CheckCircleFilled />} color="success">
              本地数据库正常
            </Tag>
          </Space>
        </div>

        <Segmented
          block
          size="large"
          value={mode}
          onChange={(v) => {
            setErrorMsg(null);
            setMode(v as 'password' | 'card');
          }}
          style={{ marginBottom: 20 }}
          options={[
            { value: 'password', label: '工号密码登录', icon: <UserOutlined /> },
            { value: 'card', label: '员工卡扫码登录', icon: <CreditCardOutlined /> },
          ]}
        />

        {errorMsg && (
          <Alert
            type="error"
            showIcon
            message={errorMsg}
            style={{ marginBottom: 16 }}
          />
        )}

        <Form form={form} layout="vertical" onFinish={handleLogin}>
          {mode === 'password' ? (
            <>
              <Form.Item
                name="code"
                label="员工工号"
                rules={[{ required: true, message: '请输入员工工号' }]}
              >
                <Input
                  ref={codeRef}
                  size="large"
                  prefix={<UserOutlined />}
                  placeholder="输入工号按 Tab 切到密码"
                  autoComplete="off"
                  onPressEnter={() => pwdRef.current?.focus()}
                />
              </Form.Item>
              <Form.Item
                name="password"
                label="登录密码"
                rules={[{ required: true, message: '请输入登录密码' }]}
              >
                <Input.Password
                  ref={pwdRef}
                  size="large"
                  prefix={<LockOutlined />}
                  placeholder="输入密码按 Enter 登录"
                />
              </Form.Item>
            </>
          ) : (
            <Form.Item
              name="cardCode"
              label="请用扫码枪扫描员工工牌条码"
              rules={[{ required: true, message: '请扫描或输入员工卡号' }]}
            >
              <Input
                ref={cardRef}
                size="large"
                prefix={<CreditCardOutlined />}
                placeholder="例如：CARD1001 / CARD1002 / CARD1003"
                autoComplete="off"
              />
            </Form.Item>
          )}

          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={loading}
            style={{ height: 50, fontSize: 17, fontWeight: 600, marginTop: 6 }}
          >
            登 录 收 银 系 统 (Enter)
          </Button>
        </Form>

        {hasDemoData && (
          <>
            <Divider plain style={{ margin: '18px 0 10px', fontSize: 12 }}>
              快速体验不同角色权限（演示密码均为 123456，店主为您设置的密码）
            </Divider>
            <Space wrap style={{ justifyContent: 'center', width: '100%' }}>
              <Button size="small" onClick={() => quickFillDemo('1001')}>
                店主 (1001)
              </Button>
              <Button size="small" onClick={() => quickFillDemo('1002', '123456')}>
                李店长 (1002)
              </Button>
              <Button size="small" onClick={() => quickFillDemo('1003', '123456')}>
                王收银 (1003)
              </Button>
              <Button size="small" onClick={() => quickFillDemo('1004', '123456')}>
                赵库管 (1004)
              </Button>
            </Space>
          </>
        )}

        <div style={{ textAlign: 'center', marginTop: 18 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            智慧收银本地单机版 v{appVersion} · 断网可 100% 正常收银
          </Typography.Text>
        </div>
      </Card>
    </div>
  );
};
