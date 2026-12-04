/**
 * 供应商档案管理页面（见需求第 5.2 & 5.3 节）
 */

import React, { useEffect, useState } from 'react';
import {
  Button,
  Card,
  Drawer,
  Form,
  Input,
  Popconfirm,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, EditOutlined, DeleteOutlined, ReloadOutlined } from '@ant-design/icons';
import { fenToYuanString } from '@shared/money';
import type { SupplierDTO } from '@shared/types/product';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';

export const SuppliersPage: React.FC = () => {
  const canManage = useHasPermission('product.supplier.manage');

  const [suppliers, setSuppliers] = useState<SupplierDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<SupplierDTO | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{
    code: string;
    name: string;
    contact: string;
    phone: string;
    address: string;
    bankInfo: string;
    enabled: boolean;
    remark: string;
  }>();

  const reload = async (kw = keyword): Promise<void> => {
    setLoading(true);
    const res = await invokeIpc('supplier:list', { keyword: kw, includeDisabled: true });
    setLoading(false);
    if (res.ok) setSuppliers(res.data);
    else showAppError(res.error);
  };

  useEffect(() => {
    let active = true;
    invokeIpc('supplier:list', { keyword: '', includeDisabled: true }).then((res) => {
      if (!active) return;
      setLoading(false);
      if (res.ok) setSuppliers(res.data);
    });
    return () => {
      active = false;
    };
  }, []);

  const openCreate = (): void => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ enabled: true, code: '' });
    setDrawerOpen(true);
  };

  const openEdit = (row: SupplierDTO): void => {
    setEditing(row);
    form.setFieldsValue({
      code: row.code,
      name: row.name,
      contact: row.contact,
      phone: row.phone,
      address: row.address,
      bankInfo: row.bankInfo,
      enabled: row.status === 1,
      remark: row.remark,
    });
    setDrawerOpen(true);
  };

  const handleSave = async (): Promise<void> => {
    try {
      const vals = await form.validateFields();
      setSaving(true);
      const res = await invokeIpc('supplier:save', {
        id: editing?.id,
        code: vals.code ?? '',
        name: vals.name,
        contact: vals.contact ?? '',
        phone: vals.phone ?? '',
        address: vals.address ?? '',
        bankInfo: vals.bankInfo ?? '',
        status: vals.enabled ? 1 : 0,
        remark: vals.remark ?? '',
      });
      setSaving(false);
      if (!res.ok) return showAppError(res.error);
      message.success(editing ? '供应商资料已更新' : '新供应商已添加');
      setDrawerOpen(false);
      void reload();
    } catch {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number): Promise<void> => {
    const res = await invokeIpc('supplier:delete', { id });
    if (!res.ok) return showAppError(res.error);
    message.success('供应商已删除');
    void reload();
  };

  const columns: ColumnsType<SupplierDTO> = [
    { title: '供应商编码', dataIndex: 'code', width: 120, render: (v: string) => <code>{v}</code> },
    { title: '供应商名称', dataIndex: 'name', width: 220, render: (v: string) => <strong>{v}</strong> },
    { title: '联系人', dataIndex: 'contact', width: 110, render: (v: string) => v || '-' },
    { title: '联系电话', dataIndex: 'phone', width: 140, render: (v: string) => v || '-' },
    {
      title: '当前应付款余额',
      dataIndex: 'payableAmount',
      width: 140,
      align: 'right',
      render: (fen: number) => (
        <span style={{ color: fen > 0 ? '#dc2626' : '#16a34a', fontWeight: 600 }}>
          {fenToYuanString(fen, true)}
        </span>
      ),
    },
    { title: '地址', dataIndex: 'address', ellipsis: true, render: (v: string) => v || '-' },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (s: number) => (s === 1 ? <Tag color="success">合作中</Tag> : <Tag>已停用</Tag>),
    },
    {
      title: '操作',
      key: 'actions',
      width: 160,
      render: (_, row) =>
        canManage ? (
          <Space>
            <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
              编辑
            </Button>
            <Popconfirm title="确定删除该供应商档案吗？" onConfirm={() => handleDelete(row.id)}>
              <Button size="small" danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        ) : null,
    },
  ];

  return (
    <Card styles={{ body: { padding: '16px 20px' } }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
        <Space>
          <Input.Search
            allowClear
            placeholder="搜索供应商名称 / 编码 / 联系人 / 电话"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onSearch={(v) => void reload(v)}
            style={{ width: 320 }}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void reload()}>
            刷新
          </Button>
        </Space>
        {canManage && (
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新增供应商
          </Button>
        )}
      </div>

      <Table
        rowKey="id"
        loading={loading}
        columns={columns}
        dataSource={suppliers}
        pagination={{ pageSize: 12 }}
        size="middle"
      />

      <Drawer
        open={drawerOpen}
        title={editing ? `编辑供应商 — ${editing.name}` : '新增供应商档案'}
        width={460}
        onClose={() => setDrawerOpen(false)}
        extra={
          <Space>
            <Button onClick={() => setDrawerOpen(false)}>取消</Button>
            <Button type="primary" loading={saving} onClick={handleSave}>
              保存
            </Button>
          </Space>
        }
      >
        <Form form={form} layout="vertical">
          <Form.Item name="code" label="供应商编码（选填，留空自动生成如 SUP0010）">
            <Input placeholder="留空自动生成" />
          </Form.Item>
          <Form.Item
            name="name"
            label="供应商全称"
            rules={[{ required: true, message: '请输入供应商名称' }]}
          >
            <Input placeholder="例如：城北食品饮料商行" />
          </Form.Item>
          <Form.Item name="contact" label="业务联系人">
            <Input placeholder="例如：刘经理" />
          </Form.Item>
          <Form.Item name="phone" label="联系电话">
            <Input placeholder="手机号或座机" />
          </Form.Item>
          <Form.Item name="address" label="仓库 / 办公地址">
            <Input />
          </Form.Item>
          <Form.Item name="bankInfo" label="开户行及收款账号（选填）">
            <Input.TextArea rows={2} placeholder="用于采购结算打款核对" />
          </Form.Item>
          <Form.Item name="remark" label="备注说明">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item name="enabled" label="合作状态" valuePropName="checked">
            <Switch checkedChildren="正常合作" unCheckedChildren="暂停合作" />
          </Form.Item>
        </Form>
        {editing && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            当前应付余额：{fenToYuanString(editing.payableAmount, true)}（第 5 阶段采购入库与付款单自动联动）
          </Typography.Text>
        )}
      </Drawer>
    </Card>
  );
};
