/**
 * 供应商档案、应付款往来台账与货款结算管理页面（见需求第 5.2 & 5.3 节）
 */

import React, { useEffect, useState } from 'react';
import {
  Button,
  Card,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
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
import {
  AccountBookOutlined,
  DeleteOutlined,
  DollarOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { fenToYuanString, yuanToFen } from '@shared/money';
import type { SupplierLedgerItemDTO, SupplierPaymentDTO } from '@shared/types/inventory';
import type { SupplierDTO } from '@shared/types/product';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';

const SUPPLIER_BIZ_LABELS: Record<SupplierLedgerItemDTO['bizType'], { color: string; text: string }> = {
  purchase_in: { color: 'volcano', text: '采购入库挂账' },
  purchase_return: { color: 'cyan', text: '采购退货冲减' },
  payment: { color: 'green', text: '货款结算付款' },
  adjust: { color: 'default', text: '往来手工调账' },
};

export const SuppliersPage: React.FC = () => {
  const canManage = useHasPermission('product.supplier.manage');
  const canPay = useHasPermission('stock.supplier_payment');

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

  // 供应商往来账与付款结算抽屉状态
  const [ledgerSupplier, setLedgerSupplier] = useState<SupplierDTO | null>(null);
  const [ledgerItems, setLedgerItems] = useState<SupplierLedgerItemDTO[]>([]);
  const [paymentItems, setPaymentItems] = useState<SupplierPaymentDTO[]>([]);
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [payAmountYuan, setPayAmountYuan] = useState<number>(0);
  const [payMethod, setPayMethod] = useState<string>('bankcard');
  const [payRemark, setPayRemark] = useState<string>('');
  const [paying, setPaying] = useState(false);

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

  const openLedgerDrawer = async (sup: SupplierDTO): Promise<void> => {
    setLedgerSupplier(sup);
    const [lgRes, pmRes] = await Promise.all([
      invokeIpc('supplierLedger:queryLedger', { page: 1, pageSize: 50, supplierId: sup.id }),
      invokeIpc('supplierLedger:queryPayments', { page: 1, pageSize: 50, supplierId: sup.id }),
    ]);
    if (lgRes.ok) setLedgerItems(lgRes.data.items);
    if (pmRes.ok) setPaymentItems(pmRes.data.items);
  };

  const handleSubmitPayment = async (): Promise<void> => {
    if (!ledgerSupplier) return;
    let amountFen = 0;
    try {
      amountFen = yuanToFen(payAmountYuan);
    } catch {
      message.warning('请输入合法的付款金额');
      return;
    }
    if (amountFen <= 0) {
      message.warning('付款金额必须大于 0');
      return;
    }
    setPaying(true);
    const res = await invokeIpc('supplierLedger:createPayment', {
      supplierId: ledgerSupplier.id,
      amountFen,
      payMethod,
      remark: payRemark.trim(),
    });
    setPaying(false);
    if (!res.ok) return showAppError(res.error);

    message.success(`付款结算单 ${res.data.paymentNo} 已登记！`);
    setPayModalOpen(false);
    setPayRemark('');
    const listRes = await invokeIpc('supplier:list', { keyword, includeDisabled: true });
    if (listRes.ok) {
      setSuppliers(listRes.data);
      const refreshed = listRes.data.find((s) => s.id === ledgerSupplier.id) ?? ledgerSupplier;
      await openLedgerDrawer(refreshed);
    }
  };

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
    { title: '供应商编码', dataIndex: 'code', width: 115, render: (v: string) => <code>{v}</code> },
    {
      title: '供应商名称',
      dataIndex: 'name',
      width: 210,
      render: (v: string) => <strong>{v}</strong>,
    },
    { title: '联系人', dataIndex: 'contact', width: 100, render: (v: string) => v || '-' },
    { title: '联系电话', dataIndex: 'phone', width: 135, render: (v: string) => v || '-' },
    {
      title: '当前应付款余额',
      dataIndex: 'payableAmount',
      width: 145,
      align: 'right',
      render: (fen: number) => (
        <span style={{ color: fen > 0 ? '#dc2626' : '#16a34a', fontWeight: 700 }}>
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
      width: 245,
      render: (_, row) => (
        <Space size={6}>
          <Button
            size="small"
            icon={<AccountBookOutlined />}
            onClick={() => void openLedgerDrawer(row)}
          >
            往来账/付款
          </Button>
          {canManage && (
            <>
              <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
                编辑
              </Button>
              <Popconfirm title="确定删除该供应商档案吗？" onConfirm={() => handleDelete(row.id)}>
                <Button size="small" danger icon={<DeleteOutlined />} />
              </Popconfirm>
            </>
          )}
        </Space>
      ),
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

      {/* 新增/编辑供应商抽屉 */}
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
            当前应付余额：{fenToYuanString(editing.payableAmount, true)}
          </Typography.Text>
        )}
      </Drawer>

      {/* 供应商往来台账与货款结算抽屉 */}
      <Drawer
        open={Boolean(ledgerSupplier)}
        title={`供应商应付往来账 — ${ledgerSupplier?.name ?? ''}`}
        width={760}
        onClose={() => setLedgerSupplier(null)}
        extra={
          canPay &&
          ledgerSupplier && (
            <Button
              type="primary"
              icon={<DollarOutlined />}
              onClick={() => {
                setPayAmountYuan(
                  ledgerSupplier.payableAmount > 0
                    ? Number(fenToYuanString(ledgerSupplier.payableAmount))
                    : 100,
                );
                setPayModalOpen(true);
              }}
            >
              登记结算付款
            </Button>
          )
        }
      >
        {ledgerSupplier && (
          <>
            <Descriptions bordered size="small" column={3} style={{ marginBottom: 14 }}>
              <Descriptions.Item label="供应商编码">{ledgerSupplier.code}</Descriptions.Item>
              <Descriptions.Item label="联系人">{ledgerSupplier.contact || '-'}</Descriptions.Item>
              <Descriptions.Item label="当前应付款余额">
                <strong
                  style={{
                    fontSize: 16,
                    color: ledgerSupplier.payableAmount > 0 ? '#dc2626' : '#16a34a',
                  }}
                >
                  {fenToYuanString(ledgerSupplier.payableAmount, true)}
                </strong>
              </Descriptions.Item>
            </Descriptions>

            <Tabs
              items={[
                {
                  key: 'ledger',
                  label: `应付款变动流水 (${ledgerItems.length})`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      dataSource={ledgerItems}
                      pagination={{ pageSize: 10 }}
                      columns={[
                        {
                          title: '业务类型',
                          dataIndex: 'bizType',
                          width: 125,
                          render: (t: SupplierLedgerItemDTO['bizType']) => (
                            <Tag color={SUPPLIER_BIZ_LABELS[t].color}>
                              {SUPPLIER_BIZ_LABELS[t].text}
                            </Tag>
                          ),
                        },
                        { title: '关联单号', dataIndex: 'bizNo', width: 145 },
                        {
                          title: '应付变动额',
                          dataIndex: 'amountChangeFen',
                          align: 'right',
                          render: (v: number) => (
                            <strong style={{ color: v > 0 ? '#dc2626' : '#16a34a' }}>
                              {v > 0 ? `+${fenToYuanString(v, true)}` : fenToYuanString(v, true)}
                            </strong>
                          ),
                        },
                        {
                          title: '变动后应付余额',
                          dataIndex: 'balanceAfterFen',
                          align: 'right',
                          render: (v: number) => fenToYuanString(v, true),
                        },
                        { title: '经办人', dataIndex: 'operatorName', width: 90 },
                        {
                          title: '时间',
                          dataIndex: 'createdAt',
                          width: 160,
                          render: (v: number) => formatDateTime(v),
                        },
                      ]}
                    />
                  ),
                },
                {
                  key: 'payments',
                  label: `付款结算记录 (${paymentItems.length})`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      dataSource={paymentItems}
                      pagination={{ pageSize: 10 }}
                      columns={[
                        { title: '付款单号', dataIndex: 'paymentNo', width: 150 },
                        {
                          title: '实付金额',
                          dataIndex: 'amountFen',
                          align: 'right',
                          render: (v: number) => (
                            <strong style={{ color: '#16a34a' }}>{fenToYuanString(v, true)}</strong>
                          ),
                        },
                        { title: '付款方式', dataIndex: 'payMethodName', width: 110 },
                        { title: '备注', dataIndex: 'remark', ellipsis: true },
                        { title: '经办人', dataIndex: 'operatorName', width: 90 },
                        {
                          title: '时间',
                          dataIndex: 'createdAt',
                          width: 160,
                          render: (v: number) => formatDateTime(v),
                        },
                      ]}
                    />
                  ),
                },
              ]}
            />
          </>
        )}
      </Drawer>

      <Modal
        open={payModalOpen}
        title={`向供应商付款结算 — ${ledgerSupplier?.name ?? ''}`}
        okText="确认登记付款"
        confirmLoading={paying}
        onOk={() => void handleSubmitPayment()}
        onCancel={() => setPayModalOpen(false)}
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <div>
            当前待付余额：{' '}
            <strong style={{ color: '#dc2626' }}>
              {fenToYuanString(ledgerSupplier?.payableAmount ?? 0, true)}
            </strong>
          </div>
          <InputNumber
            size="large"
            min={0.01}
            precision={2}
            addonBefore="本次付款金额 ¥"
            value={payAmountYuan}
            onChange={(v) => setPayAmountYuan(v ?? 0)}
            style={{ width: '100%' }}
          />
          <Select
            size="large"
            style={{ width: '100%' }}
            value={payMethod}
            onChange={setPayMethod}
            options={[
              { value: 'bankcard', label: '银行转账 / 对公打款' },
              { value: 'wechat', label: '微信转账' },
              { value: 'alipay', label: '支付宝转账' },
              { value: 'cash', label: '现金结付' },
            ]}
          />
          <Input
            placeholder="付款备注（如：结清本月酒水进货款，回单号xxxx）"
            value={payRemark}
            onChange={(e) => setPayRemark(e.target.value)}
          />
        </Space>
      </Modal>
    </Card>
  );
};
