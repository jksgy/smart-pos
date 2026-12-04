/**
 * 后台员工管理与员工登录/授权记录页面（见需求第 5.7 节）
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, EditOutlined, KeyOutlined, ReloadOutlined } from '@ant-design/icons';
import { bpToFoldString, foldToBp } from '@shared/money';
import type { EmployeeDTO, EmployeeLoginLogDTO, RoleDTO } from '@shared/types/domain';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';

const ACTION_TAG_MAP: Record<EmployeeLoginLogDTO['action'], { label: string; color: string }> = {
  login: { label: '登录成功', color: 'green' },
  logout: { label: '退出登录', color: 'default' },
  lock: { label: '锁屏保护', color: 'orange' },
  unlock: { label: '屏幕解锁', color: 'cyan' },
  fail: { label: '登录失败', color: 'red' },
  authorize: { label: '现场授权', color: 'gold' },
};

export const EmployeesPage: React.FC = () => {
  const canManage = useHasPermission('employee.manage');
  const canResetPwd = useHasPermission('employee.reset_password');

  const [employees, setEmployees] = useState<EmployeeDTO[]>([]);
  const [roles, setRoles] = useState<RoleDTO[]>([]);
  const [loading, setLoading] = useState(true);

  // 新增/编辑员工抽屉
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState<EmployeeDTO | null>(null);
  const [saving, setSaving] = useState(false);
  const [empForm] = Form.useForm<{
    code: string;
    name: string;
    password?: string;
    roleId: number;
    cardCode: string;
    customDiscount: boolean;
    discountFold: number;
    phone: string;
    enabled: boolean;
  }>();

  // 重置密码弹窗
  const [resetTarget, setResetTarget] = useState<EmployeeDTO | null>(null);
  const [newPassword, setNewPassword] = useState('');

  // 登录日志分页
  const [logs, setLogs] = useState<EmployeeLoginLogDTO[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logPage, setLogPage] = useState(1);
  const [logKeyword, setLogKeyword] = useState('');
  const [logLoading, setLogLoading] = useState(true);

  const fetchData = useCallback(async () => {
    const [empRes, roleRes] = await Promise.all([
      invokeIpc('employee:list', { includeDisabled: true }),
      invokeIpc('role:list'),
    ]);
    setLoading(false);
    if (empRes.ok) setEmployees(empRes.data);
    else showAppError(empRes.error);
    if (roleRes.ok) setRoles(roleRes.data);
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    await fetchData();
  }, [fetchData]);

  const fetchLoginLogs = useCallback(async (page = 1, keyword = '') => {
    const res = await invokeIpc('employee:loginLogs', {
      page,
      pageSize: 15,
      keyword,
    });
    setLogLoading(false);
    if (res.ok) {
      setLogs(res.data.items);
      setLogTotal(res.data.total);
      setLogPage(res.data.page);
    }
  }, []);

  const loadLoginLogs = useCallback(
    async (page = 1, keyword = '') => {
      setLogLoading(true);
      await fetchLoginLogs(page, keyword);
    },
    [fetchLoginLogs],
  );

  useEffect(() => {
    let active = true;
    Promise.all([
      invokeIpc('employee:list', { includeDisabled: true }),
      invokeIpc('role:list'),
      invokeIpc('employee:loginLogs', { page: 1, pageSize: 15, keyword: '' }),
    ]).then(([empRes, roleRes, logRes]) => {
      if (!active) return;
      setLoading(false);
      setLogLoading(false);
      if (empRes.ok) setEmployees(empRes.data);
      else showAppError(empRes.error);
      if (roleRes.ok) setRoles(roleRes.data);
      if (logRes.ok) {
        setLogs(logRes.data.items);
        setLogTotal(logRes.data.total);
        setLogPage(logRes.data.page);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const openCreateDrawer = (): void => {
    setEditingEmp(null);
    empForm.resetFields();
    const defaultRole = roles.find((r) => r.code === 'cashier') ?? roles[0];
    empForm.setFieldsValue({
      roleId: defaultRole?.id,
      customDiscount: false,
      discountFold: 9.5,
      enabled: true,
    });
    setDrawerOpen(true);
  };

  const openEditDrawer = (emp: EmployeeDTO): void => {
    setEditingEmp(emp);
    const hasCustom = emp.maxDiscountBp !== null;
    empForm.setFieldsValue({
      code: emp.code,
      name: emp.name,
      roleId: emp.roleId,
      cardCode: emp.cardCode ?? '',
      customDiscount: hasCustom,
      discountFold: hasCustom ? emp.maxDiscountBp! / 1000 : emp.effectiveMaxDiscountBp / 1000,
      phone: emp.phone,
      enabled: emp.status === 1,
    });
    setDrawerOpen(true);
  };

  const handleSaveEmployee = async (): Promise<void> => {
    try {
      const vals = await empForm.validateFields();
      setSaving(true);
      const maxDiscountBp = vals.customDiscount ? foldToBp(vals.discountFold) : null;

      const res = editingEmp
        ? await invokeIpc('employee:update', {
            id: editingEmp.id,
            name: vals.name,
            roleId: vals.roleId,
            cardCode: vals.cardCode?.trim() || null,
            maxDiscountBp,
            phone: vals.phone ?? '',
            status: vals.enabled ? 1 : 0,
          })
        : await invokeIpc('employee:create', {
            code: vals.code,
            name: vals.name,
            password: vals.password ?? '123456',
            roleId: vals.roleId,
            cardCode: vals.cardCode?.trim() || null,
            maxDiscountBp,
            phone: vals.phone ?? '',
            status: vals.enabled ? 1 : 0,
          });

      setSaving(false);
      if (!res.ok) {
        showAppError(res.error);
        return;
      }

      message.success(editingEmp ? '员工信息已更新' : '新员工已创建');
      setDrawerOpen(false);
      loadData();
    } catch {
      setSaving(false);
    }
  };

  const handleResetPwd = async (): Promise<void> => {
    if (!resetTarget) return;
    if (newPassword.length < 4) {
      message.warning('新密码长度至少 4 位');
      return;
    }
    const res = await invokeIpc('employee:resetPassword', {
      employeeId: resetTarget.id,
      newPassword,
    });
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    message.success(`已重置员工「${resetTarget.name}」的密码`);
    setResetTarget(null);
    setNewPassword('');
  };

  const customDiscountChecked = Form.useWatch('customDiscount', empForm);

  const columns: ColumnsType<EmployeeDTO> = [
    { title: '工号', dataIndex: 'code', width: 100, render: (v: string) => <strong>{v}</strong> },
    { title: '姓名', dataIndex: 'name', width: 130 },
    {
      title: '所属角色',
      dataIndex: 'roleName',
      width: 160,
      render: (v: string, row) => (
        <Tag color={row.roleCode === 'owner' ? 'gold' : row.roleCode === 'manager' ? 'blue' : 'cyan'}>
          {v}
        </Tag>
      ),
    },
    {
      title: '最大折扣权限',
      key: 'discount',
      width: 170,
      render: (_, row) => (
        <Space size={4}>
          <span>{bpToFoldString(row.effectiveMaxDiscountBp)}</span>
          {row.maxDiscountBp !== null && <Tag color="purple">个人定制</Tag>}
        </Space>
      ),
    },
    {
      title: '员工卡号',
      dataIndex: 'cardCode',
      width: 140,
      render: (v: string | null) => v || <Typography.Text type="secondary">未绑定</Typography.Text>,
    },
    { title: '手机号', dataIndex: 'phone', width: 130, render: (v: string) => v || '-' },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v: number) =>
        v === 1 ? <Tag color="success">启用</Tag> : <Tag color="error">已停用</Tag>,
    },
    {
      title: '最近登录',
      dataIndex: 'lastLoginAt',
      width: 175,
      render: (v: number | null) => (v ? formatDateTime(v) : '从未登录'),
    },
    {
      title: '操作',
      key: 'actions',
      width: 190,
      render: (_, row) => (
        <Space>
          {canManage && (
            <Button size="small" icon={<EditOutlined />} onClick={() => openEditDrawer(row)}>
              编辑
            </Button>
          )}
          {canResetPwd && (
            <Button
              size="small"
              icon={<KeyOutlined />}
              onClick={() => {
                setResetTarget(row);
                setNewPassword('');
              }}
            >
              重置密码
            </Button>
          )}
        </Space>
      ),
    },
  ];

  const logColumns: ColumnsType<EmployeeLoginLogDTO> = [
    { title: '时间', dataIndex: 'createdAt', width: 180, render: (v: number) => formatDateTime(v) },
    {
      title: '事件类型',
      dataIndex: 'action',
      width: 120,
      render: (a: EmployeeLoginLogDTO['action']) => {
        const cfg = ACTION_TAG_MAP[a] ?? { label: a, color: 'default' };
        return <Tag color={cfg.color}>{cfg.label}</Tag>;
      },
    },
    { title: '输入工号/卡号', dataIndex: 'loginCode', width: 150 },
    { title: '员工姓名', dataIndex: 'employeeName', render: (v: string | null) => v ?? '-' },
    { title: '收银终端', dataIndex: 'terminalCode', width: 120, render: (v: string | null) => v ?? '-' },
  ];

  return (
    <Card styles={{ body: { padding: '16px 20px' } }}>
      <Tabs
        items={[
          {
            key: 'list',
            label: '员工档案管理',
            children: (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
                  <Typography.Text type="secondary">
                    管理店内收银员、店长、库管账号，支持单独配置员工卡与最大允许折扣率。
                  </Typography.Text>
                  <Space>
                    <Button icon={<ReloadOutlined />} onClick={loadData}>
                      刷新
                    </Button>
                    {canManage && (
                      <Button type="primary" icon={<PlusOutlined />} onClick={openCreateDrawer}>
                        新增员工
                      </Button>
                    )}
                  </Space>
                </div>
                <Table
                  rowKey="id"
                  loading={loading}
                  columns={columns}
                  dataSource={employees}
                  pagination={{ pageSize: 10 }}
                  size="middle"
                />
              </>
            ),
          },
          {
            key: 'logs',
            label: '登录与现场授权记录',
            children: (
              <>
                <Space style={{ marginBottom: 14 }}>
                  <Input.Search
                    allowClear
                    placeholder="按工号或员工姓名搜索"
                    value={logKeyword}
                    onChange={(e) => setLogKeyword(e.target.value)}
                    onSearch={(kw) => loadLoginLogs(1, kw)}
                    style={{ width: 260 }}
                  />
                  <Button icon={<ReloadOutlined />} onClick={() => loadLoginLogs(logPage, logKeyword)}>
                    刷新
                  </Button>
                </Space>
                <Table
                  rowKey="id"
                  loading={logLoading}
                  columns={logColumns}
                  dataSource={logs}
                  size="small"
                  pagination={{
                    current: logPage,
                    pageSize: 15,
                    total: logTotal,
                    onChange: (p) => loadLoginLogs(p, logKeyword),
                  }}
                />
              </>
            ),
          },
        ]}
      />

      {/* 新增/编辑员工抽屉 */}
      <Drawer
        open={drawerOpen}
        title={editingEmp ? `编辑员工 — ${editingEmp.name} (${editingEmp.code})` : '新增门店员工'}
        width={460}
        onClose={() => setDrawerOpen(false)}
        extra={
          <Space>
            <Button onClick={() => setDrawerOpen(false)}>取消</Button>
            <Button type="primary" loading={saving} onClick={handleSaveEmployee}>
              保存
            </Button>
          </Space>
        }
      >
        <Form form={empForm} layout="vertical">
          {!editingEmp && (
            <Form.Item
              name="code"
              label="员工工号（唯一，创建后不可修改）"
              rules={[
                { required: true, message: '请输入工号' },
                { min: 2, message: '至少 2 位字符' },
              ]}
            >
              <Input placeholder="例如：1005" />
            </Form.Item>
          )}
          <Form.Item
            name="name"
            label="员工姓名"
            rules={[{ required: true, message: '请输入员工姓名' }]}
          >
            <Input placeholder="请输入真实姓名" />
          </Form.Item>

          {!editingEmp && (
            <Form.Item
              name="password"
              label="初始登录密码"
              rules={[
                { required: true, message: '请设置初始密码' },
                { min: 4, message: '至少 4 位' },
              ]}
            >
              <Input.Password placeholder="至少 4 位字符" />
            </Form.Item>
          )}

          <Form.Item
            name="roleId"
            label="所属角色"
            rules={[{ required: true, message: '请选择角色' }]}
          >
            <Select
              options={roles.map((r) => ({
                value: r.id,
                label: `${r.name}（默认折扣上限：${bpToFoldString(r.maxDiscountBp)}）`,
              }))}
            />
          </Form.Item>

          <Form.Item name="cardCode" label="员工工牌卡号（选填，用于扫码登录或店长刷卡授权）">
            <Input placeholder="可聚焦此处直接用扫码枪扫员工卡" />
          </Form.Item>

          <Form.Item name="phone" label="联系电话">
            <Input placeholder="选填" />
          </Form.Item>

          <Form.Item name="customDiscount" label="单独设置该员工最大折扣率" valuePropName="checked">
            <Switch checkedChildren="自定义" unCheckedChildren="跟随角色" />
          </Form.Item>

          {customDiscountChecked && (
            <Form.Item
              name="discountFold"
              label="最低可打几折（0 = 可免单，9.5 = 最低打 9.5 折，10 = 禁止打折）"
            >
              <InputNumber min={0} max={10} step={0.5} precision={1} style={{ width: '100%' }} />
            </Form.Item>
          )}

          <Form.Item name="enabled" label="账号状态" valuePropName="checked">
            <Switch checkedChildren="正常启用" unCheckedChildren="停用冻结" />
          </Form.Item>
        </Form>
      </Drawer>

      {/* 重置密码弹窗 */}
      <Modal
        open={Boolean(resetTarget)}
        title={`重置密码 — ${resetTarget?.name ?? ''}`}
        okText="确认重置"
        onOk={handleResetPwd}
        onCancel={() => setResetTarget(null)}
      >
        <Typography.Paragraph type="secondary">
          重置后该员工需使用新密码登录系统。
        </Typography.Paragraph>
        <Input.Password
          size="large"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="请输入至少 4 位的新密码"
        />
      </Modal>
    </Card>
  );
};
