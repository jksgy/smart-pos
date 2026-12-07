/**
 * 渲染进程根组件
 * 路由流转：启动自检 -> 首次运行向导 -> 登录页 -> 收银前台 / 后台管理（按权限切换）
 */

import React, { useEffect } from 'react';
import { Alert, ConfigProvider, Spin } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { LockScreenModal } from './components/LockScreenModal';
import { SupervisorAuthModal } from './components/SupervisorAuthModal';
import { useAutoLock } from './hooks/useAutoLock';
import { AdminLayoutPage } from './pages/admin/AdminLayoutPage';
import { CustomerDisplayPage } from './pages/customer-display/CustomerDisplayPage';
import { LoginPage } from './pages/login/LoginPage';
import { PosWorkspacePage } from './pages/pos/PosWorkspacePage';
import { SetupWizardPage } from './pages/setup/SetupWizardPage';
import { useAppStore } from './stores/app-store';

const IS_CUSTOMER_DISPLAY_WINDOW =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('window') === 'customer-display';

export const App: React.FC = () => {
  const loading = useAppStore((s) => s.loading);
  const initialized = useAppStore((s) => s.initialized);
  const integrityOk = useAppStore((s) => s.integrityOk);
  const integrityMessage = useAppStore((s) => s.integrityMessage);
  const session = useAppStore((s) => s.session);
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const loadBootstrap = useAppStore((s) => s.loadBootstrap);

  useAutoLock();

  useEffect(() => {
    if (IS_CUSTOMER_DISPLAY_WINDOW) return;
    loadBootstrap();
  }, [loadBootstrap]);

  if (IS_CUSTOMER_DISPLAY_WINDOW) {
    return (
      <ConfigProvider locale={zhCN}>
        <CustomerDisplayPage />
      </ConfigProvider>
    );
  }

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          borderRadius: 6,
          fontSize: 14,
        },
      }}
    >
      {!integrityOk && (
        <Alert
          banner
          type="error"
          message={`数据库完整性自检发现异常：${integrityMessage ?? '未知错误'}。请立即进入系统设置从最近备份恢复数据！`}
        />
      )}

      {loading ? (
        <div
          style={{
            height: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: '#0f172a',
          }}
        >
          <Spin size="large" tip="正在启动本地安全数据库..." />
        </div>
      ) : !initialized ? (
        <SetupWizardPage />
      ) : !session ? (
        <LoginPage />
      ) : activeWorkspace === 'admin' ? (
        <AdminLayoutPage />
      ) : (
        <PosWorkspacePage />
      )}

      <LockScreenModal />
      <SupervisorAuthModal />
    </ConfigProvider>
  );
};
