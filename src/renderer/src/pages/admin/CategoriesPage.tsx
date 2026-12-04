/**
 * 商品分类树（最多 3 级）、品牌字典与计量单位管理页面
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tabs,
  Tag,
  TreeSelect,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, EditOutlined, DeleteOutlined, ReloadOutlined } from '@ant-design/icons';
import type { BrandDTO, CategoryNodeDTO, UnitDTO } from '@shared/types/product';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';

interface TreeSelectOption {
  value: number;
  title: string;
  disabled?: boolean;
  children?: TreeSelectOption[];
}

function buildParentTreeOptions(
  nodes: CategoryNodeDTO[],
  excludeId?: number,
): TreeSelectOption[] {
  return nodes
    .filter((n) => n.id !== excludeId)
    .map((n) => ({
      value: n.id,
      title: `${n.name} (${n.level}级)`,
      // 3 级分类不可再作为父分类
      disabled: n.level >= 3,
      children: n.children ? buildParentTreeOptions(n.children, excludeId) : undefined,
    }));
}

export const CategoriesPage: React.FC = () => {
  const canManage = useHasPermission('product.category.manage');

  const [categories, setCategories] = useState<CategoryNodeDTO[]>([]);
  const [brands, setBrands] = useState<BrandDTO[]>([]);
  const [units, setUnits] = useState<UnitDTO[]>([]);
  const [loading, setLoading] = useState(true);

  // 分类弹窗
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<CategoryNodeDTO | null>(null);
  const [catForm] = Form.useForm<{
    parentId: number | null;
    name: string;
    code: string;
    sort: number;
  }>();

  // 品牌弹窗
  const [brandModalOpen, setBrandModalOpen] = useState(false);
  const [editingBrand, setEditingBrand] = useState<BrandDTO | null>(null);
  const [brandName, setBrandName] = useState('');

  // 单位弹窗
  const [unitModalOpen, setUnitModalOpen] = useState(false);
  const [editingUnit, setEditingUnit] = useState<UnitDTO | null>(null);
  const [unitName, setUnitName] = useState('');

  const reloadAll = async (): Promise<void> => {
    setLoading(true);
    const [catRes, brandRes, unitRes] = await Promise.all([
      invokeIpc('category:tree'),
      invokeIpc('brand:list'),
      invokeIpc('unit:list'),
    ]);
    setLoading(false);
    if (catRes.ok) setCategories(catRes.data);
    else showAppError(catRes.error);
    if (brandRes.ok) setBrands(brandRes.data);
    if (unitRes.ok) setUnits(unitRes.data);
  };

  useEffect(() => {
    let active = true;
    Promise.all([
      invokeIpc('category:tree'),
      invokeIpc('brand:list'),
      invokeIpc('unit:list'),
    ]).then(([catRes, brandRes, unitRes]) => {
      if (!active) return;
      setLoading(false);
      if (catRes.ok) setCategories(catRes.data);
      if (brandRes.ok) setBrands(brandRes.data);
      if (unitRes.ok) setUnits(unitRes.data);
    });
    return () => {
      active = false;
    };
  }, []);

  const parentOptions = useMemo(
    () => buildParentTreeOptions(categories, editingCat?.id),
    [categories, editingCat?.id],
  );

  const openCreateCategory = (parentId: number | null = null): void => {
    setEditingCat(null);
    catForm.resetFields();
    catForm.setFieldsValue({ parentId, sort: 10, code: '' });
    setCatModalOpen(true);
  };

  const openEditCategory = (node: CategoryNodeDTO): void => {
    setEditingCat(node);
    catForm.setFieldsValue({
      parentId: node.parentId,
      name: node.name,
      code: node.code ?? '',
      sort: node.sort,
    });
    setCatModalOpen(true);
  };

  const handleSaveCategory = async (): Promise<void> => {
    try {
      const vals = await catForm.validateFields();
      const res = await invokeIpc('category:save', {
        id: editingCat?.id,
        parentId: vals.parentId ?? null,
        name: vals.name,
        code: vals.code || null,
        sort: vals.sort ?? 0,
      });
      if (!res.ok) return showAppError(res.error);
      setCategories(res.data);
      setCatModalOpen(false);
      message.success(editingCat ? '分类已更新' : '分类已创建');
    } catch {
      // 校验未通过
    }
  };

  const handleDeleteCategory = async (id: number): Promise<void> => {
    const res = await invokeIpc('category:delete', { id });
    if (!res.ok) return showAppError(res.error);
    setCategories(res.data);
    message.success('分类已删除');
  };

  const handleSaveBrand = async (): Promise<void> => {
    if (!brandName.trim()) {
      message.warning('请输入品牌名称');
      return;
    }
    const res = await invokeIpc('brand:save', {
      id: editingBrand?.id,
      name: brandName.trim(),
    });
    if (!res.ok) return showAppError(res.error);
    setBrandModalOpen(false);
    setBrandName('');
    message.success('品牌已保存');
    void reloadAll();
  };

  const handleDeleteBrand = async (id: number): Promise<void> => {
    const res = await invokeIpc('brand:delete', { id });
    if (!res.ok) return showAppError(res.error);
    message.success('品牌已删除');
    void reloadAll();
  };

  const handleSaveUnit = async (): Promise<void> => {
    if (!unitName.trim()) {
      message.warning('请输入计量单位名称');
      return;
    }
    const res = await invokeIpc('unit:save', {
      id: editingUnit?.id,
      name: unitName.trim(),
    });
    if (!res.ok) return showAppError(res.error);
    setUnitModalOpen(false);
    setUnitName('');
    message.success('单位已保存');
    void reloadAll();
  };

  const handleDeleteUnit = async (id: number): Promise<void> => {
    const res = await invokeIpc('unit:delete', { id });
    if (!res.ok) return showAppError(res.error);
    message.success('单位已删除');
    void reloadAll();
  };

  const categoryColumns: ColumnsType<CategoryNodeDTO> = [
    {
      title: '分类名称',
      dataIndex: 'name',
      render: (v: string) => <strong>{v}</strong>,
    },
    {
      title: '层级',
      dataIndex: 'level',
      width: 100,
      render: (lv: number) => (
        <Tag color={lv === 1 ? 'blue' : lv === 2 ? 'cyan' : 'purple'}>{lv} 级分类</Tag>
      ),
    },
    {
      title: '分类编码',
      dataIndex: 'code',
      width: 130,
      render: (v: string | null) => v || '-',
    },
    {
      title: '直属商品数',
      dataIndex: 'productCount',
      width: 120,
      render: (cnt: number) => <Tag>{cnt} 个</Tag>,
    },
    { title: '排序权重', dataIndex: 'sort', width: 100 },
    {
      title: '操作',
      key: 'actions',
      width: 260,
      render: (_, row) =>
        canManage ? (
          <Space size={6}>
            {row.level < 3 && (
              <Button
                size="small"
                type="link"
                icon={<PlusOutlined />}
                onClick={() => openCreateCategory(row.id)}
              >
                子分类
              </Button>
            )}
            <Button size="small" icon={<EditOutlined />} onClick={() => openEditCategory(row)}>
              编辑
            </Button>
            <Popconfirm title="确定删除该分类吗？" onConfirm={() => handleDeleteCategory(row.id)}>
              <Button size="small" danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        ) : null,
    },
  ];

  const brandColumns: ColumnsType<BrandDTO> = [
    { title: 'ID', dataIndex: 'id', width: 80 },
    { title: '品牌名称', dataIndex: 'name', render: (v: string) => <strong>{v}</strong> },
    {
      title: '关联商品数',
      dataIndex: 'productCount',
      width: 140,
      render: (cnt: number) => <Tag color="blue">{cnt} 个商品</Tag>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 180,
      render: (_, row) =>
        canManage ? (
          <Space>
            <Button
              size="small"
              icon={<EditOutlined />}
              onClick={() => {
                setEditingBrand(row);
                setBrandName(row.name);
                setBrandModalOpen(true);
              }}
            >
              改名
            </Button>
            <Popconfirm title="确认删除该品牌？" onConfirm={() => handleDeleteBrand(row.id)}>
              <Button size="small" danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        ) : null,
    },
  ];

  const unitColumns: ColumnsType<UnitDTO> = [
    { title: 'ID', dataIndex: 'id', width: 80 },
    { title: '单位名称', dataIndex: 'name', render: (v: string) => <Tag color="geekblue">{v}</Tag> },
    {
      title: '操作',
      key: 'actions',
      width: 180,
      render: (_, row) =>
        canManage ? (
          <Space>
            <Button
              size="small"
              icon={<EditOutlined />}
              onClick={() => {
                setEditingUnit(row);
                setUnitName(row.name);
                setUnitModalOpen(true);
              }}
            >
              改名
            </Button>
            <Popconfirm title="确认删除该计量单位？" onConfirm={() => handleDeleteUnit(row.id)}>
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
      <Tabs
        items={[
          {
            key: 'category',
            label: '商品分类树（支持 3 级）',
            children: (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
                  <Typography.Text type="secondary">
                    支持建立最多 3 级商品分类；点击父分类筛选商品时会自动包含其下所有子分类商品。
                  </Typography.Text>
                  <Space>
                    <Button icon={<ReloadOutlined />} onClick={reloadAll}>
                      刷新
                    </Button>
                    {canManage && (
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        onClick={() => openCreateCategory(null)}
                      >
                        新增一级分类
                      </Button>
                    )}
                  </Space>
                </div>
                <Table
                  rowKey="id"
                  loading={loading}
                  columns={categoryColumns}
                  dataSource={categories}
                  pagination={false}
                  expandable={{ defaultExpandAllRows: true }}
                  size="middle"
                />
              </>
            ),
          },
          {
            key: 'brand',
            label: `商品品牌（${brands.length}）`,
            children: (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
                  <Typography.Text type="secondary">维护门店常见品牌字典，可用于促销范围与分类统计。</Typography.Text>
                  {canManage && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        setEditingBrand(null);
                        setBrandName('');
                        setBrandModalOpen(true);
                      }}
                    >
                      新增品牌
                    </Button>
                  )}
                </div>
                <Table
                  rowKey="id"
                  loading={loading}
                  columns={brandColumns}
                  dataSource={brands}
                  pagination={{ pageSize: 12 }}
                  size="small"
                />
              </>
            ),
          },
          {
            key: 'unit',
            label: `计量单位（${units.length}）`,
            children: (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
                  <Typography.Text type="secondary">维护瓶、听、袋、盒、箱、千克等标准销售单位。</Typography.Text>
                  {canManage && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        setEditingUnit(null);
                        setUnitName('');
                        setUnitModalOpen(true);
                      }}
                    >
                      新增单位
                    </Button>
                  )}
                </div>
                <Table
                  rowKey="id"
                  loading={loading}
                  columns={unitColumns}
                  dataSource={units}
                  pagination={{ pageSize: 15 }}
                  size="small"
                />
              </>
            ),
          },
        ]}
      />

      {/* 分类编辑弹窗 */}
      <Modal
        open={catModalOpen}
        title={editingCat ? `编辑分类 — ${editingCat.name}` : '新增商品分类'}
        okText="保存"
        onOk={handleSaveCategory}
        onCancel={() => setCatModalOpen(false)}
        destroyOnClose
      >
        <Form form={catForm} layout="vertical">
          <Form.Item name="parentId" label="上级分类（留空则为 1 级顶级分类）">
            <TreeSelect
              allowClear
              placeholder="顶级分类（无上级）"
              treeData={parentOptions}
              treeDefaultExpandAll
            />
          </Form.Item>
          <Form.Item
            name="name"
            label="分类名称"
            rules={[{ required: true, message: '请输入分类名称' }]}
          >
            <Input placeholder="例如：进口零食" />
          </Form.Item>
          <Form.Item name="code" label="分类编码（选填）">
            <Input placeholder="例如：C0101" />
          </Form.Item>
          <Form.Item name="sort" label="同级显示排序（数字越小越靠前）">
            <InputNumber min={0} max={99999} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>

      {/* 品牌弹窗 */}
      <Modal
        open={brandModalOpen}
        title={editingBrand ? '修改品牌名称' : '新增品牌'}
        okText="保存"
        onOk={handleSaveBrand}
        onCancel={() => setBrandModalOpen(false)}
      >
        <Input
          size="large"
          value={brandName}
          onChange={(e) => setBrandName(e.target.value)}
          placeholder="请输入品牌名称（如：农夫山泉）"
          onPressEnter={handleSaveBrand}
        />
      </Modal>

      {/* 计量单位弹窗 */}
      <Modal
        open={unitModalOpen}
        title={editingUnit ? '修改计量单位' : '新增计量单位'}
        okText="保存"
        onOk={handleSaveUnit}
        onCancel={() => setUnitModalOpen(false)}
      >
        <Input
          size="large"
          value={unitName}
          onChange={(e) => setUnitName(e.target.value)}
          placeholder="例如：提 / 打 / 罐"
          onPressEnter={handleSaveUnit}
        />
      </Modal>
    </Card>
  );
};
