/**
 * 后台管理中心经典布局：左侧按权限过滤菜单 + 顶部面包屑与收银台一键切换 + 主内容区
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Breadcrumb,
  Button,
  Card,
  Empty,
  Layout,
  Menu,
  Modal,
  Space,
  Table,
  Tag,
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
  DashboardOutlined,
  ShoppingCartOutlined,
  LockOutlined,
  LogoutOutlined,
  SwapOutlined,
  BellOutlined,
} from '@ant-design/icons';
import { hasPermission, PermissionCode } from '@shared/permissions';
import type { StockAlertDigestDTO } from '@shared/types/inventory';
import type { LanRuntimeStatusDTO } from '@shared/types/lan';
import { invokeIpc } from '../../api/ipc-client';
import { useAppStore } from '../../stores/app-store';
import { AuditLogsPage } from './AuditLogsPage';
import { CategoriesPage } from './CategoriesPage';
import { DashboardPage } from './DashboardPage';
import { EmployeesPage } from './EmployeesPage';
import { InventoryPage } from './InventoryPage';
import { MembersPage } from './MembersPage';
import { OrdersAndShiftsPage } from './OrdersAndShiftsPage';
import { ProductsPage } from './ProductsPage';
import { PromotionsPage } from './PromotionsPage';
import { ReportsCenterPage } from './ReportsCenterPage';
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
    key: 'dashboard',
    label: '营业概况仪表盘',
    group: '经营与报表',
    icon: <DashboardOutlined />,
    requiredPerm: 'report.dashboard.view',
  },
  {
    key: 'reports',
    label: '综合统计报表中心',
    group: '经营与报表',
    icon: <BarChartOutlined />,
    requiredPerm: 'admin.access',
  },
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
    label: '供应商与往来账',
    group: '商品与供应链',
    icon: <ShopOutlined />,
    requiredPerm: 'product.view',
  },
  {
    key: 'inventory',
    label: '采购与库存盘点',
    group: '商品与供应链',
    icon: <DatabaseOutlined />,
    requiredPerm: 'stock.view',
  },
  {
    key: 'members',
    label: '会员积分与储值',
    group: '会员与营销',
    icon: <CrownOutlined />,
    requiredPerm: 'member.view',
  },
  {
    key: 'promotions',
    label: '促销与优惠券管理',
    group: '会员与营销',
    icon: <GiftOutlined />,
    requiredPerm: 'promotion.view',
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
  const [alertDigest, setAlertDigest] = useState<StockAlertDigestDTO | null>(null);
  const [alertModalOpen, setAlertModalOpen] = useState(false);
  const [lanStatus, setLanStatus] = useState<LanRuntimeStatusDTO | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([invokeIpc('stock:alertDigest'), invokeIpc('lan:getStatus')]).then(
      ([res, lanRes]) => {
        if (!active) return;
        if (res.ok) setAlertDigest(res.data);
        if (lanRes.ok) setLanStatus(lanRes.data);
      },
    );
    return () => {
      active = false;
    };
  }, [activeKey]);

  const effectiveMenus = useMemo(() => {
    if (lanStatus?.mode === 'client' && !lanStatus.hostAllowClientAdmin) {
      // 未被主机授权后台管理的副机：仅开放本机系统硬件/局域网设置与当班单据核对
      return visibleMenus.filter((m) => m.key === 'settings' || m.key === 'orders_shifts');
    }
    return visibleMenus;
  }, [visibleMenus, lanStatus]);

  const currentMenu = useMemo(
    () => effectiveMenus.find((m) => m.key === activeKey) ?? effectiveMenus[0] ?? null,
    [effectiveMenus, activeKey],
  );

  if (!session) return null;

  const canEnterPos = hasPermission(session.permissions, 'pos.access', session.isOwner);

  const menuItems: MenuProps['items'] = effectiveMenus.map((m) => ({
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
      case 'dashboard':
        return <DashboardPage />;
      case 'reports':
        return <ReportsCenterPage />;
      case 'orders_shifts':
        return <OrdersAndShiftsPage />;
      case 'products':
        return <ProductsPage />;
      case 'categories':
        return <CategoriesPage />;
      case 'suppliers':
        return <SuppliersPage />;
      case 'inventory':
        return <InventoryPage />;
      case 'members':
        return <MembersPage />;
      case 'promotions':
        return <PromotionsPage />;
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
            <Empty description={currentMenu.label} />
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
            {alertDigest && alertDigest.totalAttentionCount > 0 && (
              <Badge count={alertDigest.totalAttentionCount} size="small">
                <Button
                  size="small"
                  danger
                  icon={<BellOutlined />}
                  onClick={() => setAlertModalOpen(true)}
                >
                  库存/临期预警
                </Button>
              </Badge>
            )}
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
          {lanStatus?.mode === 'client' && !lanStatus.hostAllowClientAdmin && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message="当前收银机处于【局域网副机模式】：全店商品、库存、会员与促销主数据统一在收银主机维护（也可在主机「局域网多机协同」中开启“允许副机管理后台”）。"
            />
          )}
          {renderContent()}
        </Content>
      </Layout>

      <Modal
        open={alertModalOpen}
        title="门店库存与保质期预警速览"
        onCancel={() => setAlertModalOpen(false)}
        footer={
          <Space>
            <Button onClick={() => setAlertModalOpen(false)}>稍后处理</Button>
            {visibleMenus.some((m) => m.key === 'inventory') && (
              <Button
                type="primary"
                onClick={() => {
                  setAlertModalOpen(false);
                  setActiveKey('inventory');
                }}
              >
                前往库存中心处理
              </Button>
            )}
          </Space>
        }
      >
        {alertDigest && (
          <>
            <Space wrap style={{ marginBottom: 12 }}>
              <Tag color="error">已过期：{alertDigest.expiredCount} 种</Tag>
              <Tag color="warning">保质期临期：{alertDigest.nearExpiryCount} 种</Tag>
              <Tag color="volcano">低于库存下限：{alertDigest.lowStockCount} 种</Tag>
              <Tag color="gold">超出库存上限：{alertDigest.highStockCount} 种</Tag>
            </Space>
            <Table
              rowKey="skuId"
              size="small"
              pagination={false}
              dataSource={alertDigest.topItems}
              columns={[
                { title: '条码', dataIndex: 'barcode', width: 135 },
                { title: '商品名称', dataIndex: 'productName' },
                { title: '预警详情', dataIndex: 'detailText' },
              ]}
            />
          </>
        )}
      </Modal>
    </Layout>
  );
};
