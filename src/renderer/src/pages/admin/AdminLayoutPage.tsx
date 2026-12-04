/**
 * 后台管理中心经典布局：左侧按权限过滤菜单 + 顶部面包屑与收银台一键切换 + 主内容区
 */

import React, { useMemo, useState } from 'react';
import {
  Breadcrumb,
  Button,
  Card,
  Empty,
  Layout,
  Menu,
  Space,
  Tag,
  Typography,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  TeamOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  AuditOutlined,
  AppstoreOutlined,
  ApartmentOutlined,
  ShopOutlined,
  DatabaseOutlined,
  CrownOutlined,
  GiftOutlined,
  BarChartOutlined,
  ShoppingCartOutlined,
  LockOutlined,
  LogoutOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { hasPermission, PermissionCode } from '@shared/permissions';
import { invokeIpc } from '../../api/ipc-client';
import { useAppStore } from '../../stores/app-store';
import { AuditLogsPage } from './AuditLogsPage';
import { CategoriesPage } from './CategoriesPage';
import { EmployeesPage } from './EmployeesPage';
import { OrdersAndShiftsPage } from './OrdersAndShiftsPage';
import { ProductsPage } from './ProductsPage';
import { RolesPage } from './RolesPage';
import { SettingsPage } from './SettingsPage';
import { SuppliersPage } from './SuppliersPage';

const { Header, Sider, Content } = Layout;

interface AdminMenuDef {
  key: string;
  label: string;
  group: string;
  icon: React.ReactNode;
  requiredPerm: PermissionCode;
  stageHint?: string;
}

const ALL_MENU_DEFS: readonly AdminMenuDef[] = [
  {
    key: 'orders_shifts',
    label: '销售 / 退货 / 班次核对',
    group: '收银与对账',
    icon: <SwapOutlined />,
    requiredPerm: 'report.shift.view',
  },
  {
    key: 'products',
    label: '商品档案管理',
    group: '商品与供应链',
    icon: <AppstoreOutlined />,
    requiredPerm: 'product.view',
  },
  {
    key: 'categories',
    label: '分类 / 品牌 / 单位',
    group: '商品与供应链',
    icon: <ApartmentOutlined />,
    requiredPerm: 'product.view',
  },
  {
    key: 'suppliers',
    label: '供应商管理',
    group: '商品与供应链',
    icon: <ShopOutlined />,
    requiredPerm: 'product.view',
  },
  {
    key: 'employees',
    label: '员工与登录记录',
    group: '员工与权限',
    icon: <TeamOutlined />,
    requiredPerm: 'employee.view',
  },
  {
    key: 'roles',
    label: '角色与权限配置',
    group: '员工与权限',
    icon: <SafetyCertificateOutlined />,
    requiredPerm: 'employee.view',
  },
  {
    key: 'settings',
    label: '系统与硬件设置',
    group: '系统管理',
    icon: <SettingOutlined />,
    requiredPerm: 'admin.access',
  },
  {
    key: 'audit',
    label: '操作审计日志',
    group: '系统管理',
    icon: <AuditOutlined />,
    requiredPerm: 'report.audit_log.view',
  },
  {
    key: 'inventory',
    label: '采购与库存盘点',
    group: '后续阶段模块',
    icon: <DatabaseOutlined />,
    requiredPerm: 'stock.view',
    stageHint: '第 5 阶段开放：采购入库（移动加权平均成本）、盘点、报损报溢、库存流水与预警',
  },
  {
    key: 'members',
    label: '会员积分与储值',
    group: '后续阶段模块',
    icon: <CrownOutlined />,
    requiredPerm: 'member.view',
    stageHint: '第 6 阶段开放：会员等级、积分规则、储值充值（本金/赠送金分账）',
  },
  {
    key: 'promotions',
    label: '促销营销引擎',
    group: '后续阶段模块',
    icon: <GiftOutlined />,
    requiredPerm: 'promotion.view',
    stageHint: '第 7 阶段开放：满减、满折、第二件半价、买赠、N元任选等 11 类促销规则',
  },
  {
    key: 'reports',
    label: '营业报表与毛利',
    group: '后续阶段模块',
    icon: <BarChartOutlined />,
    requiredPerm: 'report.stock.view',
    stageHint: '第 8 阶段开放：营业仪表盘、商品排行、收银员业绩、毛利报表（需利润查看权限）与 Excel 导出',
  },
];

export const AdminLayoutPage: React.FC = () => {
  const session = useAppStore((s) => s.session);
  const switchWorkspace = useAppStore((s) => s.switchWorkspace);
  const setLocked = useAppStore((s) => s.setLocked);
  const clearSession = useAppStore((s) => s.clearSession);

  const visibleMenus = useMemo(() => {
    if (!session) return [];
    return ALL_MENU_DEFS.filter((m) =>
      hasPermission(session.permissions, m.requiredPerm, session.isOwner),
    );
  }, [session]);

  const [activeKey, setActiveKey] = useState<string>(() => visibleMenus[0]?.key ?? 'products');

  const currentMenu = useMemo(
    () => visibleMenus.find((m) => m.key === activeKey) ?? visibleMenus[0] ?? null,
    [visibleMenus, activeKey],
  );

  if (!session) return null;

  const canEnterPos = hasPermission(session.permissions, 'pos.access', session.isOwner);
  const canViewProfit = hasPermission(session.permissions, 'report.profit.view', session.isOwner);

  const menuItems: MenuProps['items'] = visibleMenus.map((m) => ({
    key: m.key,
    icon: m.icon,
    label: m.label,
  }));

  const handleLogout = async (): Promise<void> => {
    await invokeIpc('auth:logout');
    clearSession();
  };

  const handleLock = async (): Promise<void> => {
    const res = await invokeIpc('auth:lock');
    if (res.ok) setLocked(true);
  };

  const renderContent = (): React.ReactNode => {
    if (!currentMenu) {
      return <Empty description="您当前角色暂无可访问的后台菜单" />;
    }
    switch (currentMenu.key) {
      case 'orders_shifts':
        return <OrdersAndShiftsPage />;
      case 'products':
        return <ProductsPage />;
      case 'categories':
        return <CategoriesPage />;
      case 'suppliers':
        return <SuppliersPage />;
      case 'employees':
        return <EmployeesPage />;
      case 'roles':
        return <RolesPage />;
      case 'settings':
        return <SettingsPage />;
      case 'audit':
        return <AuditLogsPage />;
      default:
        return (
          <Card>
            <Empty
              description={
                <div>
                  <Typography.Title level={5} style={{ marginBottom: 6 }}>
                    {currentMenu.label}
                  </Typography.Title>
                  <Typography.Text type="secondary">{currentMenu.stageHint}</Typography.Text>
                  {currentMenu.key === 'reports' && (
                    <div style={{ marginTop: 10 }}>
                      <Tag color={canViewProfit ? 'green' : 'default'}>
                        毛利与成本利润权限：{canViewProfit ? '已授权可见' : '当前角色不可查看利润'}
                      </Tag>
                    </div>
                  )}
                </div>
              }
            />
          </Card>
        );
    }
  };

  return (
    <Layout style={{ height: '100vh' }}>
      <Sider width={224} theme="dark" style={{ overflowY: 'auto' }}>
        <div
          style={{
            height: 56,
            display: 'flex',
            alignItems: 'center',
            padding: '0 18px',
            color: '#ffffff',
            fontWeight: 700,
            fontSize: 17,
            borderBottom: '1px solid rgba(255,255,255,0.1)',
          }}
        >
          智慧收银 · 后台管理
        </div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={currentMenu ? [currentMenu.key] : []}
          items={menuItems}
          onClick={(info) => setActiveKey(info.key)}
          style={{ marginTop: 8 }}
        />
      </Sider>

      <Layout>
        <Header
          style={{
            height: 56,
            background: '#ffffff',
            padding: '0 20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid #e5e7eb',
          }}
        >
          <Breadcrumb
            items={[
              { title: session.store.name },
              { title: currentMenu?.group ?? '后台管理' },
              { title: currentMenu?.label ?? '' },
            ]}
          />

          <Space size={10}>
            <Tag color="blue">
              当前账号：{session.employee.name}（{session.employee.code} · {session.employee.roleName}）
            </Tag>
            {canEnterPos && (
              <Button
                type="primary"
                icon={<ShoppingCartOutlined />}
                style={{ background: '#16a34a' }}
                onClick={() => switchWorkspace('pos')}
              >
                返回收银前台
              </Button>
            )}
            <Button icon={<LockOutlined />} onClick={handleLock}>
              锁屏
            </Button>
            <Button danger icon={<LogoutOutlined />} onClick={handleLogout}>
              切换角色/退出
            </Button>
          </Space>
        </Header>

        <Content style={{ padding: 14, overflowY: 'auto', background: '#f3f4f6' }}>
          {renderContent()}
        </Content>
      </Layout>
    </Layout>
  );
};
