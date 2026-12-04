/**
 * 商品档案管理主页面（见需求第 5.2 节）
 * 集成：左侧3级分类筛选树、多条件查询、SPU/SKU 增删改、批量改价/改分类/启停、Excel 导入导出、价签批量打印、调价记录抽屉
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Col,
  Drawer,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Tree,
  TreeSelect,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { DataNode } from 'antd/es/tree';
import {
  PlusOutlined,
  UploadOutlined,
  DownloadOutlined,
  BarcodeOutlined,
  HistoryOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { fenToYuanString, milliToQtyString, yuanToFen } from '@shared/money';
import type {
  BrandDTO,
  CategoryNodeDTO,
  PriceHistoryDTO,
  ProductListItemDTO,
  ProductType,
  SupplierDTO,
  UnitDTO,
} from '@shared/types/product';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';
import { PriceLabelPrintModal } from './products/PriceLabelPrintModal';
import { ProductFormDrawer } from './products/ProductFormDrawer';
import { ProductImportModal } from './products/ProductImportModal';

function buildAntdTree(nodes: CategoryNodeDTO[]): DataNode[] {
  return nodes.map((n) => ({
    key: n.id,
    title: `${n.name} (${n.productCount})`,
    children: n.children ? buildAntdTree(n.children) : undefined,
  }));
}

interface TreeSelectNode {
  value: number;
  title: string;
  children?: TreeSelectNode[];
}

function buildCategoryTreeSelect(nodes: CategoryNodeDTO[]): TreeSelectNode[] {
  return nodes.map((n) => ({
    value: n.id,
    title: n.name,
    children: n.children ? buildCategoryTreeSelect(n.children) : undefined,
  }));
}

const PRODUCT_TYPE_TAGS: Record<ProductType, { text: string; color: string }> = {
  normal: { text: '普通', color: 'blue' },
  weighted: { text: '称重', color: 'green' },
  combo: { text: '组合', color: 'purple' },
  service: { text: '服务', color: 'cyan' },
};

export const ProductsPage: React.FC = () => {
  const canCreate = useHasPermission('product.create');
  const canUpdate = useHasPermission('product.update');
  const canDelete = useHasPermission('product.delete');
  const canChangePrice = useHasPermission('product.change_price');
  const canViewCost = useHasPermission('product.cost_view');
  const canImportExport = useHasPermission('product.import_export');
  const canPrintLabel = useHasPermission('product.print_label');

  // 字典状态
  const [categories, setCategories] = useState<CategoryNodeDTO[]>([]);
  const [brands, setBrands] = useState<BrandDTO[]>([]);
  const [units, setUnits] = useState<UnitDTO[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierDTO[]>([]);

  // 查询条件与分页数据
  const [keyword, setKeyword] = useState('');
  const [selectedCatId, setSelectedCatId] = useState<number | null>(null);
  const [supplierFilter, setSupplierFilter] = useState<number | null>(null);
  const [typeFilter, setTypeFilter] = useState<'all' | ProductType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | '1' | '0'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [items, setItems] = useState<ProductListItemDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  // 多选行
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);

  // 抽屉与弹窗开关
  const [formOpen, setFormOpen] = useState(false);
  const [editingProductId, setEditingProductId] = useState<number | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [labelOpen, setLabelOpen] = useState(false);

  // 批量调价弹窗
  const [batchPriceOpen, setBatchPriceOpen] = useState(false);
  const [bpField, setBpField] = useState<'retail' | 'member'>('retail');
  const [bpMode, setBpMode] = useState<'fixed' | 'add_fen' | 'percent'>('percent');
  const [bpValueInput, setBpValueInput] = useState<number>(95);
  const [bpReason, setBpReason] = useState('促销/批次统一调价');

  // 批量改分类弹窗
  const [batchCatOpen, setBatchCatOpen] = useState(false);
  const [targetCatId, setTargetCatId] = useState<number | null>(null);

  // 调价历史抽屉
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historySkuId, setHistorySkuId] = useState<number | undefined>(undefined);
  const [historyItems, setHistoryItems] = useState<PriceHistoryDTO[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);

  // 加载分类、品牌、单位、供应商字典
  useEffect(() => {
    let active = true;
    Promise.all([
      invokeIpc('category:tree'),
      invokeIpc('brand:list'),
      invokeIpc('unit:list'),
      invokeIpc('supplier:list', { keyword: '', includeDisabled: false }),
    ]).then(([cRes, bRes, uRes, sRes]) => {
      if (!active) return;
      if (cRes.ok) setCategories(cRes.data);
      if (bRes.ok) setBrands(bRes.data);
      if (uRes.ok) setUnits(uRes.data);
      if (sRes.ok) setSuppliers(sRes.data);
    });
    return () => {
      active = false;
    };
  }, [refreshTick]);

  // 加载分页商品列表
  useEffect(() => {
    let active = true;
    invokeIpc('product:query', {
      page,
      pageSize,
      keyword,
      categoryId: selectedCatId,
      supplierId: supplierFilter,
      productType: typeFilter,
      status: statusFilter,
    }).then((res) => {
      if (!active) return;
      setLoading(false);
      if (!res.ok) {
        showAppError(res.error);
        return;
      }
      setItems(res.data.items);
      setTotal(res.data.total);
    });
    return () => {
      active = false;
    };
  }, [page, pageSize, keyword, selectedCatId, supplierFilter, typeFilter, statusFilter, refreshTick]);

  const triggerReload = (): void => {
    setLoading(true);
    setRefreshTick((t) => t + 1);
  };

  const selectedItems = useMemo(() => {
    const keySet = new Set(selectedRowKeys.map(Number));
    return items.filter((i) => keySet.has(i.skuId));
  }, [items, selectedRowKeys]);

  const treeNodes = useMemo<DataNode[]>(
    () => [{ key: 0, title: '全部分类', children: buildAntdTree(categories) }],
    [categories],
  );
  const catSelectData = useMemo(() => buildCategoryTreeSelect(categories), [categories]);

  const handleDeleteProduct = async (productId: number): Promise<void> => {
    const res = await invokeIpc('product:delete', { productId });
    if (!res.ok) return showAppError(res.error);
    message.success('商品已下架删除');
    setSelectedRowKeys([]);
    triggerReload();
  };

  const handleBatchPriceSubmit = async (): Promise<void> => {
    const skuIds = selectedRowKeys.map(Number);
    if (skuIds.length === 0) return;

    let intVal = 0;
    try {
      if (bpMode === 'percent') {
        intVal = Math.round(bpValueInput);
      } else {
        intVal = yuanToFen(bpValueInput);
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : '金额格式错误');
      return;
    }

    const res = await invokeIpc('product:batchPrice', {
      skuIds,
      targetField: bpField,
      adjustMode: bpMode,
      value: intVal,
      reason: bpReason || '批量改价',
    });
    if (!res.ok) return showAppError(res.error);
    message.success(`已批量更新 ${res.data.updatedCount} 个规格的价格并记录调价历史`);
    setBatchPriceOpen(false);
    setSelectedRowKeys([]);
    triggerReload();
  };

  const handleBatchCategorySubmit = async (): Promise<void> => {
    if (!targetCatId) {
      message.warning('请选择目标商品分类');
      return;
    }
    const prodIds = Array.from(new Set(selectedItems.map((i) => i.productId)));
    const res = await invokeIpc('product:batchCategory', {
      productIds: prodIds,
      categoryId: targetCatId,
    });
    if (!res.ok) return showAppError(res.error);
    message.success(`已修改 ${res.data.updatedCount} 个商品的所属分类`);
    setBatchCatOpen(false);
    setSelectedRowKeys([]);
    triggerReload();
  };

  const handleBatchStatus = async (status: 0 | 1): Promise<void> => {
    const skuIds = selectedRowKeys.map(Number);
    const res = await invokeIpc('product:batchStatus', { skuIds, status });
    if (!res.ok) return showAppError(res.error);
    message.success(status === 1 ? '已批量恢复在售' : '已批量停售');
    setSelectedRowKeys([]);
    triggerReload();
  };

  const handleExportExcel = async (): Promise<void> => {
    const res = await invokeIpc('product:exportExcel', {
      page: 1,
      pageSize: 50000,
      keyword,
      categoryId: selectedCatId,
      supplierId: supplierFilter,
      productType: typeFilter,
      status: statusFilter,
    });
    if (!res.ok) return showAppError(res.error);
    if (res.data.saved) {
      message.success(`已成功导出 ${res.data.exportedCount} 条商品数据至：${res.data.filePath}`);
    }
  };

  const openPriceHistory = async (skuId?: number, p = 1): Promise<void> => {
    setHistorySkuId(skuId);
    setHistoryOpen(true);
    const res = await invokeIpc('product:priceHistory', {
      page: p,
      pageSize: 15,
      skuId,
      keyword: '',
    });
    if (res.ok) {
      setHistoryItems(res.data.items);
      setHistoryTotal(res.data.total);
      setHistoryPage(res.data.page);
    }
  };

  const columns: ColumnsType<ProductListItemDTO> = [
    {
      title: '条码 / 编码',
      key: 'barcode',
      width: 165,
      render: (_, r) => (
        <div>
          <div style={{ fontWeight: 600, fontFamily: 'Consolas, monospace' }}>
            {r.primaryBarcode || '-'}
            {r.allBarcodes.length > 1 && (
              <Tag color="geekblue" style={{ marginLeft: 4, fontSize: 11 }}>
                +{r.allBarcodes.length - 1}码
              </Tag>
            )}
          </div>
          <div style={{ fontSize: 12, color: '#6b7280' }}>
            编码:{r.productCode} · 拼音:{r.pinyin}
          </div>
        </div>
      ),
    },
    {
      title: '商品名称 / 规格',
      key: 'name',
      width: 230,
      render: (_, r) => (
        <div>
          <strong>{r.name}</strong>
          <div style={{ fontSize: 12, color: '#6b7280' }}>
            {r.specText ? `规格: ${r.specText}` : '标准规格'}
            {r.unitName ? ` · ${r.unitName}` : ''}
            {r.stockRatio > 1 ? ` · 整包(1=${r.stockRatio})` : ''}
          </div>
        </div>
      ),
    },
    { title: '分类', dataIndex: 'categoryName', width: 115 },
    {
      title: '类型',
      dataIndex: 'productType',
      width: 75,
      render: (t: ProductType) => {
        const cfg = PRODUCT_TYPE_TAGS[t];
        return <Tag color={cfg.color}>{cfg.text}</Tag>;
      },
    },
    {
      title: '零售价',
      dataIndex: 'retailPrice',
      width: 95,
      align: 'right',
      render: (fen: number) => (
        <span style={{ color: '#dc2626', fontWeight: 700 }}>{fenToYuanString(fen, true)}</span>
      ),
    },
    {
      title: '会员价',
      dataIndex: 'memberPrice',
      width: 95,
      align: 'right',
      render: (fen: number | null) =>
        fen !== null ? (
          <span style={{ color: '#2563eb', fontWeight: 600 }}>{fenToYuanString(fen, true)}</span>
        ) : (
          '-'
        ),
    },
    ...(canViewCost
      ? [
          {
            title: '参考进价',
            dataIndex: 'refPurchasePrice',
            width: 95,
            align: 'right' as const,
            render: (fen: number | null) => (fen !== null ? fenToYuanString(fen, true) : '-'),
          },
        ]
      : []),
    {
      title: '当前库存',
      key: 'stock',
      width: 95,
      align: 'right',
      render: (_, r) => {
        if (r.productType === 'service' || r.productType === 'combo') return '-';
        const low = r.minStock !== null && r.currentStockQty < r.minStock;
        return (
          <span style={{ color: low ? '#d97706' : undefined, fontWeight: low ? 700 : 400 }}>
            {milliToQtyString(r.currentStockQty, r.productType === 'weighted')}
          </span>
        );
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 75,
      render: (s: number) =>
        s === 1 ? <Tag color="success">在售</Tag> : <Tag color="default">停售</Tag>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 195,
      fixed: 'right',
      render: (_, r) => (
        <Space size={4}>
          {canUpdate && (
            <Button
              size="small"
              icon={<EditOutlined />}
              onClick={() => {
                setEditingProductId(r.productId);
                setFormOpen(true);
              }}
            >
              编辑
            </Button>
          )}
          <Button
            size="small"
            title="查看调价记录"
            icon={<HistoryOutlined />}
            onClick={() => void openPriceHistory(r.skuId, 1)}
          />
          {canDelete && (
            <Popconfirm
              title="确定下架并删除该商品吗？"
              onConfirm={() => handleDeleteProduct(r.productId)}
            >
              <Button size="small" danger icon={<DeleteOutlined />} />
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  return (
    <Row gutter={14}>
      {/* 左侧分类导航树 */}
      <Col span={5}>
        <Card
          size="small"
          title="按分类筛选"
          styles={{ body: { padding: '8px 6px', maxHeight: 'calc(100vh - 155px)', overflowY: 'auto' } }}
        >
          <Tree
            defaultExpandAll
            selectedKeys={[selectedCatId ?? 0]}
            treeData={treeNodes}
            onSelect={(keys) => {
              const k = Number(keys[0] ?? 0);
              setSelectedCatId(k === 0 ? null : k);
              setPage(1);
              setLoading(true);
            }}
          />
        </Card>
      </Col>

      {/* 右侧商品主表与批量工具栏 */}
      <Col span={19}>
        <Card styles={{ body: { padding: '14px 18px' } }}>
          {/* 顶部检索与导入导出栏 */}
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
            <Space wrap>
              <Input.Search
                allowClear
                placeholder="扫条码 / 输拼音(kkkl) / 商品名 / 编码"
                style={{ width: 265 }}
                onSearch={(v) => {
                  setKeyword(v);
                  setPage(1);
                  setLoading(true);
                }}
              />
              <Select
                style={{ width: 115 }}
                value={typeFilter}
                onChange={(v) => {
                  setTypeFilter(v);
                  setPage(1);
                  setLoading(true);
                }}
                options={[
                  { value: 'all', label: '全部类型' },
                  { value: 'normal', label: '普通计件' },
                  { value: 'weighted', label: '散装称重' },
                  { value: 'combo', label: '组合套餐' },
                  { value: 'service', label: '服务商品' },
                ]}
              />
              <Select
                style={{ width: 105 }}
                value={statusFilter}
                onChange={(v) => {
                  setStatusFilter(v);
                  setPage(1);
                  setLoading(true);
                }}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: '1', label: '在售中' },
                  { value: '0', label: '已停售' },
                ]}
              />
              <Select
                allowClear
                placeholder="筛选供应商"
                style={{ width: 155 }}
                value={supplierFilter}
                onChange={(v) => {
                  setSupplierFilter(v ?? null);
                  setPage(1);
                  setLoading(true);
                }}
                options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
              />
              <Button icon={<ReloadOutlined />} onClick={triggerReload} />
            </Space>

            <Space wrap>
              <Button icon={<HistoryOutlined />} onClick={() => void openPriceHistory(undefined, 1)}>
                调价历史
              </Button>
              {canImportExport && (
                <>
                  <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>
                    Excel 导入
                  </Button>
                  <Button icon={<DownloadOutlined />} onClick={handleExportExcel}>
                    Excel 导出
                  </Button>
                </>
              )}
              {canCreate && (
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => {
                    setEditingProductId(null);
                    setFormOpen(true);
                  }}
                >
                  新建商品
                </Button>
              )}
            </Space>
          </div>

          {/* 勾选行后的批量操作横幅 */}
          {selectedRowKeys.length > 0 && (
            <div
              style={{
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                borderRadius: 6,
                padding: '8px 14px',
                marginBottom: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <Typography.Text strong>
                已选中 {selectedRowKeys.length} 个商品规格
              </Typography.Text>
              <Space>
                {canChangePrice && (
                  <Button size="small" type="primary" ghost onClick={() => setBatchPriceOpen(true)}>
                    批量改价
                  </Button>
                )}
                {canUpdate && (
                  <>
                    <Button size="small" onClick={() => setBatchCatOpen(true)}>
                      批量改分类
                    </Button>
                    <Button size="small" onClick={() => void handleBatchStatus(1)}>
                      批量启售
                    </Button>
                    <Button size="small" danger onClick={() => void handleBatchStatus(0)}>
                      批量停售
                    </Button>
                  </>
                )}
                {canPrintLabel && (
                  <Button
                    size="small"
                    icon={<BarcodeOutlined />}
                    onClick={() => setLabelOpen(true)}
                  >
                    打印价签 ({selectedRowKeys.length})
                  </Button>
                )}
                <Button size="small" type="link" onClick={() => setSelectedRowKeys([])}>
                  取消选择
                </Button>
              </Space>
            </div>
          )}

          <Table
            rowKey="skuId"
            loading={loading}
            columns={columns}
            dataSource={items}
            size="small"
            scroll={{ x: 1120 }}
            rowSelection={{
              selectedRowKeys,
              onChange: setSelectedRowKeys,
            }}
            pagination={{
              current: page,
              pageSize,
              total,
              showSizeChanger: true,
              pageSizeOptions: ['20', '50', '100'],
              showTotal: (t) => `共 ${t} 个商品规格`,
              onChange: (p, ps) => {
                setLoading(true);
                setPage(p);
                setPageSize(ps);
              },
            }}
          />
        </Card>
      </Col>

      {/* 新建 / 编辑商品抽屉 */}
      <ProductFormDrawer
        open={formOpen}
        editingProductId={editingProductId}
        categories={categories}
        brands={brands}
        units={units}
        suppliers={suppliers}
        onClose={() => setFormOpen(false)}
        onSaved={triggerReload}
      />

      {/* Excel 导入弹窗 */}
      <ProductImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={triggerReload}
      />

      {/* 价签批量打印弹窗 */}
      <PriceLabelPrintModal
        open={labelOpen}
        items={selectedItems}
        onClose={() => setLabelOpen(false)}
      />

      {/* 批量调价弹窗 */}
      <Modal
        open={batchPriceOpen}
        title={`批量调价（共选 ${selectedRowKeys.length} 个商品规格）`}
        okText="确认批量调价"
        onOk={handleBatchPriceSubmit}
        onCancel={() => setBatchPriceOpen(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <Typography.Text strong>调整目标价格：</Typography.Text>
            <div style={{ marginTop: 6 }}>
              <Radio.Group value={bpField} onChange={(e) => setBpField(e.target.value)}>
                <Radio.Button value="retail">零售价</Radio.Button>
                <Radio.Button value="member">会员价</Radio.Button>
              </Radio.Group>
            </div>
          </div>

          <div>
            <Typography.Text strong>调价计算方式：</Typography.Text>
            <div style={{ marginTop: 6 }}>
              <Radio.Group
                value={bpMode}
                onChange={(e) => {
                  const m = e.target.value as 'fixed' | 'add_fen' | 'percent';
                  setBpMode(m);
                  setBpValueInput(m === 'percent' ? 95 : 1);
                }}
              >
                <Radio.Button value="percent">按原价百分比 (%)</Radio.Button>
                <Radio.Button value="add_fen">统一加减金额 (元)</Radio.Button>
                <Radio.Button value="fixed">直接设为统一价 (元)</Radio.Button>
              </Radio.Group>
            </div>
          </div>

          <div>
            <Typography.Text strong>
              {bpMode === 'percent'
                ? '百分比数值（例如 95 表示下调为 95%，110 表示上浮 10%）：'
                : bpMode === 'add_fen'
                  ? '增减金额（元，正数涨价，负数降价）：'
                  : '目标统一价格（元）：'}
            </Typography.Text>
            <InputNumber
              style={{ width: '100%', marginTop: 6 }}
              precision={bpMode === 'percent' ? 0 : 2}
              value={bpValueInput}
              onChange={(v) => setBpValueInput(v ?? 0)}
            />
          </div>

          <div>
            <Typography.Text strong>调价原因备注（写入调价记录）：</Typography.Text>
            <Input
              style={{ marginTop: 6 }}
              value={bpReason}
              onChange={(e) => setBpReason(e.target.value)}
            />
          </div>
        </div>
      </Modal>

      {/* 批量修改分类弹窗 */}
      <Modal
        open={batchCatOpen}
        title="批量修改商品分类"
        okText="确认转移分类"
        onOk={handleBatchCategorySubmit}
        onCancel={() => setBatchCatOpen(false)}
      >
        <TreeSelect
          style={{ width: '100%' }}
          placeholder="请选择目标商品分类"
          treeData={catSelectData}
          treeDefaultExpandAll
          value={targetCatId}
          onChange={(v) => setTargetCatId(v)}
        />
      </Modal>

      {/* 调价历史抽屉 */}
      <Drawer
        open={historyOpen}
        title="商品历史调价记录"
        width={680}
        onClose={() => setHistoryOpen(false)}
      >
        <Table
          rowKey="id"
          size="small"
          dataSource={historyItems}
          pagination={{
            current: historyPage,
            pageSize: 15,
            total: historyTotal,
            onChange: (p) => void openPriceHistory(historySkuId, p),
          }}
          columns={[
            { title: '调价时间', dataIndex: 'createdAt', width: 165, render: (v: number) => formatDateTime(v) },
            { title: '商品名称', dataIndex: 'productName' },
            {
              title: '价格类型',
              dataIndex: 'priceType',
              width: 85,
              render: (t: string) =>
                t === 'retail' ? <Tag color="red">零售价</Tag> : t === 'member' ? <Tag color="blue">会员价</Tag> : <Tag>进价</Tag>,
            },
            {
              title: '原价 -> 新价',
              width: 150,
              render: (_, r) => (
                <span>
                  {r.oldPrice !== null ? fenToYuanString(r.oldPrice, true) : '新建'} →{' '}
                  <strong>{fenToYuanString(r.newPrice, true)}</strong>
                </span>
              ),
            },
            { title: '操作人', dataIndex: 'operatorName', width: 90, render: (v: string | null) => v ?? '-' },
            { title: '原因', dataIndex: 'reason', width: 120, ellipsis: true },
          ]}
        />
      </Drawer>
    </Row>
  );
};
