/**
 * 商品档案新增 / 编辑大抽屉组件
 * 完整支持：单规格、多规格（颜色×尺码笛卡尔积矩阵）、一品多码、店内码自动生成、整箱拆零换算、组合套餐子项、进价权限保护
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Col,
  Divider,
  Drawer,
  Form,
  Input,
  InputNumber,
  Radio,
  Row,
  Select,
  Space,
  Switch,
  Table,
  TreeSelect,
  Typography,
  message,
} from 'antd';
import {
  PlusOutlined,
  DeleteOutlined,
  BarcodeOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { fenToYuanString, milliToQtyString, qtyToMilli, yuanToFen } from '@shared/money';
import type {
  BrandDTO,
  CategoryNodeDTO,
  PosSkuHitDTO,
  ProductDetailDTO,
  ProductType,
  SpecDimension,
  SpecMode,
  SupplierDTO,
  UnitDTO,
} from '@shared/types/product';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useHasPermission } from '../../../components/PermissionGuard';

interface SkuRowState {
  key: string;
  id?: number;
  skuCode: string;
  specText: string;
  specValues: Record<string, string> | null;
  barcodes: string[];
  retailYuan: number;
  memberYuan: number | null;
  wholesaleYuan: number | null;
  purchaseYuan: number | null;
  stockBaseSkuId: number | null;
  stockBaseLabel?: string;
  stockRatio: number;
  minStockQty: number | null;
  maxStockQty: number | null;
  initStockQty: number;
  status: 0 | 1;
}

interface ComboRowState {
  childSkuId: number;
  childBarcode: string;
  childName: string;
  childSpec: string;
  qtyDisplay: number;
  priceWeightYuan: number;
}

interface ProductFormDrawerProps {
  open: boolean;
  editingProductId: number | null;
  categories: CategoryNodeDTO[];
  brands: BrandDTO[];
  units: UnitDTO[];
  suppliers: SupplierDTO[];
  onClose: () => void;
  onSaved: () => void;
}

interface TreeOption {
  value: number;
  title: string;
  children?: TreeOption[];
}

function mapCategoryTree(nodes: CategoryNodeDTO[]): TreeOption[] {
  return nodes.map((n) => ({
    value: n.id,
    title: n.name,
    children: n.children ? mapCategoryTree(n.children) : undefined,
  }));
}

/** 计算多规格维度的笛卡尔积 */
function cartesianSpecs(dims: SpecDimension[]): Array<Record<string, string>> {
  const valid = dims.filter((d) => d.name.trim() && d.values.length > 0);
  if (valid.length === 0) return [];
  let acc: Array<Record<string, string>> = [{}];
  for (const dim of valid) {
    const next: Array<Record<string, string>> = [];
    for (const prefix of acc) {
      for (const val of dim.values) {
        next.push({ ...prefix, [dim.name]: val });
      }
    }
    acc = next;
  }
  return acc;
}

function createInitialSingleSku(): SkuRowState {
  return {
    key: 'new-0',
    skuCode: '',
    specText: '',
    specValues: null,
    barcodes: [],
    retailYuan: 0,
    memberYuan: null,
    wholesaleYuan: null,
    purchaseYuan: null,
    stockBaseSkuId: null,
    stockRatio: 1,
    minStockQty: 10,
    maxStockQty: null,
    initStockQty: 0,
    status: 1,
  };
}

const ProductFormDrawerInner: React.FC<ProductFormDrawerProps> = ({
  open,
  editingProductId,
  categories,
  brands,
  units,
  suppliers,
  onClose,
  onSaved,
}) => {
  const canViewCost = useHasPermission('product.cost_view');

  const [form] = Form.useForm<{
    code: string;
    name: string;
    shortName: string;
    pinyin: string;
    categoryId: number | null;
    brandId: number | null;
    unitId: number | null;
    supplierId: number | null;
    productType: ProductType;
    specMode: SpecMode;
    allowDiscount: boolean;
    earnPoints: boolean;
    shelfLifeDays: number | null;
    origin: string;
    enabled: boolean;
    remark: string;
    priceChangeReason: string;
  }>();

  const [saving, setSaving] = useState(false);
  const [skus, setSkus] = useState<SkuRowState[]>(() =>
    editingProductId ? [] : [createInitialSingleSku()],
  );
  const [specDims, setSpecDims] = useState<SpecDimension[]>([
    { name: '颜色', values: ['黑色', '白色'] },
    { name: '尺码', values: ['M', 'L'] },
  ]);
  const [comboRows, setComboRows] = useState<ComboRowState[]>([]);
  const [searchCandidates, setSearchCandidates] = useState<PosSkuHitDTO[]>([]);

  const productType = Form.useWatch('productType', form) ?? 'normal';
  const specMode = Form.useWatch('specMode', form) ?? 'single';
  const isWeighted = productType === 'weighted';

  const treeData = useMemo(() => mapCategoryTree(categories), [categories]);

  // 编辑已有商品时异步加载详情
  useEffect(() => {
    if (!editingProductId) return;
    let active = true;

    invokeIpc('product:detail', { productId: editingProductId }).then((res) => {
      if (!active) return;
      if (!res.ok) {
        showAppError(res.error);
        return;
      }
      const d: ProductDetailDTO = res.data;
      form.setFieldsValue({
        code: d.code,
        name: d.name,
        shortName: d.shortName,
        pinyin: d.pinyin,
        categoryId: d.categoryId,
        brandId: d.brandId,
        unitId: d.unitId,
        supplierId: d.supplierId,
        productType: d.productType,
        specMode: d.specMode,
        allowDiscount: d.allowDiscount,
        earnPoints: d.earnPoints,
        shelfLifeDays: d.shelfLifeDays,
        origin: d.origin,
        enabled: d.status === 1,
        remark: d.remark,
        priceChangeReason: '',
      });
      if (d.specDef.length > 0) {
        setSpecDims(d.specDef);
      }
      const weighted = d.productType === 'weighted';
      setSkus(
        d.skus.map((s, idx) => ({
          key: String(s.id ?? idx),
          id: s.id,
          skuCode: s.skuCode,
          specText: s.specText,
          specValues: s.specValues,
          barcodes: s.barcodes,
          retailYuan: Number(fenToYuanString(s.retailPrice)),
          memberYuan: s.memberPrice !== null ? Number(fenToYuanString(s.memberPrice)) : null,
          wholesaleYuan:
            s.wholesalePrice !== null ? Number(fenToYuanString(s.wholesalePrice)) : null,
          purchaseYuan:
            s.refPurchasePrice !== null ? Number(fenToYuanString(s.refPurchasePrice)) : null,
          stockBaseSkuId: s.stockBaseSkuId,
          stockBaseLabel: s.stockBaseSkuName,
          stockRatio: s.stockRatio,
          minStockQty:
            s.minStock !== null ? Number(milliToQtyString(s.minStock, weighted)) : null,
          maxStockQty:
            s.maxStock !== null ? Number(milliToQtyString(s.maxStock, weighted)) : null,
          initStockQty: 0,
          status: s.status === 1 ? 1 : 0,
        })),
      );
      setComboRows(
        d.comboItems.map((c) => ({
          childSkuId: c.childSkuId,
          childBarcode: c.childBarcode,
          childName: c.childName,
          childSpec: c.childSpec,
          qtyDisplay: Number(milliToQtyString(c.qty, false)),
          priceWeightYuan: Number(fenToYuanString(c.priceWeight)),
        })),
      );
    });

    return () => {
      active = false;
    };
  }, [editingProductId, form]);

  const handleAutoFillPinyin = async (nameVal: string): Promise<void> => {
    if (!nameVal.trim()) return;
    const res = await invokeIpc('product:pinyin', { name: nameVal });
    if (res.ok) {
      form.setFieldValue('pinyin', res.data.pinyin);
      if (!form.getFieldValue('shortName')) {
        form.setFieldValue('shortName', nameVal.trim().slice(0, 14));
      }
    }
  };

  const handleGenerateCode = async (): Promise<void> => {
    const res = await invokeIpc('product:generateCode');
    if (res.ok) form.setFieldValue('code', res.data.code);
  };

  const handleGenerateBarcodeForSku = async (skuIndex: number): Promise<void> => {
    const res = await invokeIpc('product:generateBarcode');
    if (!res.ok) return showAppError(res.error);
    setSkus((prev) =>
      prev.map((row, idx) =>
        idx === skuIndex ? { ...row, barcodes: [...row.barcodes, res.data.barcode] } : row,
      ),
    );
  };

  const updateSkuRow = (index: number, patch: Partial<SkuRowState>): void => {
    setSkus((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  /** 根据多规格维度一键生成 SKU 笛卡尔积矩阵 */
  const handleGenerateMultiSkuMatrix = async (): Promise<void> => {
    const combos = cartesianSpecs(specDims);
    if (combos.length === 0) {
      message.warning('请先填写至少 1 个规格维度及规格值');
      return;
    }
    const baseSku = skus[0];
    const nextRows: SkuRowState[] = [];

    for (let i = 0; i < combos.length; i++) {
      const specObj = combos[i]!;
      const specText = Object.values(specObj).join('/');
      const existing = skus.find((s) => s.specText === specText);
      if (existing) {
        nextRows.push({ ...existing, specValues: specObj });
      } else {
        const bcRes = await invokeIpc('product:generateBarcode');
        nextRows.push({
          key: `matrix-${i}-${Date.now()}`,
          skuCode: '',
          specText,
          specValues: specObj,
          barcodes: bcRes.ok ? [bcRes.data.barcode] : [],
          retailYuan: baseSku?.retailYuan ?? 0,
          memberYuan: baseSku?.memberYuan ?? null,
          wholesaleYuan: null,
          purchaseYuan: baseSku?.purchaseYuan ?? null,
          stockBaseSkuId: null,
          stockRatio: 1,
          minStockQty: 5,
          maxStockQty: null,
          initStockQty: 0,
          status: 1,
        });
      }
    }
    setSkus(nextRows);
    message.success(`已生成 ${nextRows.length} 个规格 SKU 矩阵`);
  };

  const handleSearchCandidateSku = async (kw: string): Promise<void> => {
    const res = await invokeIpc('product:fastSearch', { keyword: kw, limit: 20 });
    if (res.ok) setSearchCandidates(res.data.items);
  };

  const handleAddComboChild = (hit: PosSkuHitDTO): void => {
    if (comboRows.some((c) => c.childSkuId === hit.skuId)) {
      message.info('该子商品已在组合清单中');
      return;
    }
    setComboRows((prev) => [
      ...prev,
      {
        childSkuId: hit.skuId,
        childBarcode: hit.primaryBarcode,
        childName: hit.name,
        childSpec: hit.specText,
        qtyDisplay: 1,
        priceWeightYuan: Number(fenToYuanString(hit.retailPrice)),
      },
    ]);
  };

  const handleSubmit = async (): Promise<void> => {
    try {
      const vals = await form.validateFields();
      if (skus.length === 0) {
        message.error('至少需要保留 1 个商品规格');
        return;
      }
      for (const s of skus) {
        if (s.barcodes.length === 0) {
          message.error(`规格「${s.specText || '默认规格'}」尚未填写条码，请输入或点击生成店内码`);
          return;
        }
      }
      if (vals.productType === 'combo' && comboRows.length === 0) {
        message.error('组合套餐商品请至少添加 1 个子商品');
        return;
      }

      setSaving(true);
      const weighted = vals.productType === 'weighted';

      const payloadSkus = skus.map((s, idx) => ({
        id: s.id,
        skuCode: s.skuCode,
        specText: s.specText,
        specValues: s.specValues,
        barcodes: s.barcodes,
        retailPrice: yuanToFen(s.retailYuan ?? 0),
        memberPrice: s.memberYuan !== null && s.memberYuan !== undefined ? yuanToFen(s.memberYuan) : null,
        wholesalePrice:
          s.wholesaleYuan !== null && s.wholesaleYuan !== undefined ? yuanToFen(s.wholesaleYuan) : null,
        refPurchasePrice:
          s.purchaseYuan !== null && s.purchaseYuan !== undefined ? yuanToFen(s.purchaseYuan) : null,
        stockBaseSkuId: s.stockBaseSkuId,
        stockRatio: s.stockRatio || 1,
        minStock: s.minStockQty !== null && s.minStockQty !== undefined ? qtyToMilli(s.minStockQty, weighted) : null,
        maxStock: s.maxStockQty !== null && s.maxStockQty !== undefined ? qtyToMilli(s.maxStockQty, weighted) : null,
        initStockQty: !s.id && s.initStockQty ? qtyToMilli(s.initStockQty, weighted) : 0,
        isDefault: idx === 0,
        status: s.status,
      }));

      const payloadCombo =
        vals.productType === 'combo'
          ? comboRows.map((c) => ({
              childSkuId: c.childSkuId,
              qty: qtyToMilli(Math.max(1, Math.round(c.qtyDisplay)), false),
              priceWeight: yuanToFen(c.priceWeightYuan ?? 0),
            }))
          : [];

      const res = await invokeIpc('product:save', {
        id: editingProductId ?? undefined,
        code: vals.code ?? '',
        name: vals.name,
        shortName: vals.shortName ?? '',
        pinyin: vals.pinyin ?? '',
        categoryId: vals.categoryId ?? null,
        brandId: vals.brandId ?? null,
        unitId: vals.unitId ?? null,
        supplierId: vals.supplierId ?? null,
        productType: vals.productType,
        specMode: vals.specMode,
        specDef: vals.specMode === 'multi' ? specDims : [],
        allowDiscount: vals.allowDiscount,
        earnPoints: vals.earnPoints,
        shelfLifeDays: vals.shelfLifeDays ?? null,
        origin: vals.origin ?? '',
        imagePath: '',
        status: vals.enabled ? 1 : 0,
        remark: vals.remark ?? '',
        priceChangeReason: vals.priceChangeReason ?? '',
        skus: payloadSkus,
        comboItems: payloadCombo,
      });

      setSaving(false);
      if (!res.ok) return showAppError(res.error);

      message.success(editingProductId ? '商品资料已保存更新' : '新商品建档成功');
      onSaved();
      onClose();
    } catch (e) {
      setSaving(false);
      if (e instanceof Error && e.message && !('errorFields' in e)) {
        message.error(e.message);
      }
    }
  };

  const singleSku = skus[0];

  return (
    <Drawer
      open={open}
      title={editingProductId ? '编辑商品档案' : '新建商品档案'}
      width={860}
      onClose={onClose}
      destroyOnClose
      extra={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={saving} onClick={handleSubmit}>
            保存商品档案
          </Button>
        </Space>
      }
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          code: '',
          productType: 'normal',
          specMode: 'single',
          allowDiscount: true,
          earnPoints: true,
          enabled: true,
          unitId: units[0]?.id ?? null,
        }}
      >
        <Row gutter={16}>
          <Col span={10}>
            <Form.Item
              name="name"
              label="商品全称"
              rules={[{ required: true, message: '请输入商品名称' }]}
            >
              <Input
                placeholder="例如：农夫山泉 饮用天然水 550ml"
                onBlur={(e) => void handleAutoFillPinyin(e.target.value)}
              />
            </Form.Item>
          </Col>
          <Col span={7}>
            <Form.Item name="shortName" label="小票打印简称">
              <Input placeholder="最多14字，留空自动截取" />
            </Form.Item>
          </Col>
          <Col span={7}>
            <Form.Item name="pinyin" label="拼音助记码（自动生成可改）">
              <Input placeholder="如 nfsq" />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={8}>
            <Form.Item name="code" label="商品编码（称重商品填 5 位生鲜 PLU 码）">
              <Space.Compact style={{ width: '100%' }}>
                <Input placeholder="留空自动生成" />
                <Button onClick={handleGenerateCode}>生成</Button>
              </Space.Compact>
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="categoryId" label="商品分类（支持3级）">
              <TreeSelect
                allowClear
                placeholder="选择分类"
                treeData={treeData}
                treeDefaultExpandAll
              />
            </Form.Item>
          </Col>
          <Col span={4}>
            <Form.Item name="unitId" label="基本单位">
              <Select
                allowClear
                options={units.map((u) => ({ value: u.id, label: u.name }))}
              />
            </Form.Item>
          </Col>
          <Col span={4}>
            <Form.Item name="brandId" label="品牌">
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                options={brands.map((b) => ({ value: b.id, label: b.name }))}
              />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={10}>
            <Form.Item name="productType" label="商品经营类型">
              <Radio.Group optionType="button" buttonStyle="solid">
                <Radio.Button value="normal">普通计件</Radio.Button>
                <Radio.Button value="weighted">散装称重</Radio.Button>
                <Radio.Button value="combo">组合套餐</Radio.Button>
                <Radio.Button value="service">服务/无库存</Radio.Button>
              </Radio.Group>
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item name="specMode" label="规格模式">
              <Radio.Group
                optionType="button"
                buttonStyle="solid"
                disabled={productType === 'combo'}
              >
                <Radio.Button value="single">单规格</Radio.Button>
                <Radio.Button value="multi">多规格矩阵</Radio.Button>
              </Radio.Group>
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="supplierId" label="默认主供应商">
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
              />
            </Form.Item>
          </Col>
        </Row>

        <Divider style={{ margin: '8px 0 16px' }} orientation="left">
          条码、价格与库存设置
        </Divider>

        {/* 单规格表单面板 */}
        {specMode === 'single' && singleSku && (
          <Card size="small" style={{ marginBottom: 16, background: '#fafafa' }}>
            <Row gutter={16}>
              <Col span={16}>
                <Typography.Text strong>
                  商品条码 *（支持一品多码，输入条码按回车添加；第 1 个为主条码）
                </Typography.Text>
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <Select
                    mode="tags"
                    style={{ flex: 1 }}
                    placeholder="扫描或输入条码后按回车（可绑定多个条码）"
                    value={singleSku.barcodes}
                    onChange={(vals) => updateSkuRow(0, { barcodes: vals })}
                    tokenSeparators={[',', '，', ' ']}
                  />
                  <Button
                    icon={<BarcodeOutlined />}
                    onClick={() => void handleGenerateBarcodeForSku(0)}
                  >
                    生成店内码
                  </Button>
                </div>
              </Col>
              <Col span={8}>
                <Typography.Text strong>规格描述</Typography.Text>
                <Input
                  style={{ marginTop: 6 }}
                  value={singleSku.specText}
                  onChange={(e) => updateSkuRow(0, { specText: e.target.value })}
                  placeholder="例如：500ml / 袋装120g"
                />
              </Col>
            </Row>

            <Row gutter={16} style={{ marginTop: 14 }}>
              <Col span={6}>
                <Typography.Text strong>
                  {isWeighted ? '零售价 (元/千克) *' : '零售价 (元) *'}
                </Typography.Text>
                <InputNumber
                  min={0}
                  precision={2}
                  style={{ width: '100%', marginTop: 6 }}
                  value={singleSku.retailYuan}
                  onChange={(v) => updateSkuRow(0, { retailYuan: v ?? 0 })}
                />
              </Col>
              <Col span={6}>
                <Typography.Text strong>会员特惠价 (元)</Typography.Text>
                <InputNumber
                  min={0}
                  precision={2}
                  style={{ width: '100%', marginTop: 6 }}
                  placeholder="选填"
                  value={singleSku.memberYuan}
                  onChange={(v) => updateSkuRow(0, { memberYuan: v })}
                />
              </Col>
              {canViewCost && (
                <Col span={6}>
                  <Typography.Text strong>参考进价 (元)</Typography.Text>
                  <InputNumber
                    min={0}
                    precision={2}
                    style={{ width: '100%', marginTop: 6 }}
                    placeholder="选填"
                    value={singleSku.purchaseYuan}
                    onChange={(v) => updateSkuRow(0, { purchaseYuan: v })}
                  />
                </Col>
              )}
              <Col span={6}>
                <Typography.Text strong>批发价 (元)</Typography.Text>
                <InputNumber
                  min={0}
                  precision={2}
                  style={{ width: '100%', marginTop: 6 }}
                  placeholder="选填"
                  value={singleSku.wholesaleYuan}
                  onChange={(v) => updateSkuRow(0, { wholesaleYuan: v })}
                />
              </Col>
            </Row>

            <Row gutter={16} style={{ marginTop: 14 }}>
              {!editingProductId && productType !== 'combo' && productType !== 'service' && (
                <Col span={6}>
                  <Typography.Text strong>建档期初库存</Typography.Text>
                  <InputNumber
                    min={0}
                    precision={isWeighted ? 3 : 0}
                    style={{ width: '100%', marginTop: 6 }}
                    value={singleSku.initStockQty}
                    onChange={(v) => updateSkuRow(0, { initStockQty: v ?? 0 })}
                  />
                </Col>
              )}
              <Col span={6}>
                <Typography.Text strong>库存预警下限</Typography.Text>
                <InputNumber
                  min={0}
                  precision={isWeighted ? 3 : 0}
                  style={{ width: '100%', marginTop: 6 }}
                  value={singleSku.minStockQty}
                  onChange={(v) => updateSkuRow(0, { minStockQty: v })}
                />
              </Col>
              <Col span={6}>
                <Typography.Text strong>库存上限</Typography.Text>
                <InputNumber
                  min={0}
                  precision={isWeighted ? 3 : 0}
                  style={{ width: '100%', marginTop: 6 }}
                  value={singleSku.maxStockQty}
                  onChange={(v) => updateSkuRow(0, { maxStockQty: v })}
                />
              </Col>
            </Row>

            {/* 整箱拆零换算配置 */}
            {productType === 'normal' && (
              <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px dashed #e5e7eb' }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  整箱/大包装拆零换算（选填：若本商品为“整箱24瓶”，可绑定单瓶商品作为扣减库存基准，换算系数填 24）
                </Typography.Text>
                <Row gutter={12} style={{ marginTop: 6 }}>
                  <Col span={14}>
                    <AutoComplete
                      style={{ width: '100%' }}
                      placeholder="输入单品条码或拼音搜索基础库存商品（不填则独立核算库存）"
                      defaultValue={singleSku.stockBaseLabel ?? ''}
                      onSearch={(kw) => void handleSearchCandidateSku(kw)}
                      options={searchCandidates.map((h) => ({
                        value: `${h.name} (${h.primaryBarcode})`,
                        label: `${h.name} ${h.specText} [${h.primaryBarcode}]`,
                        skuId: h.skuId,
                      }))}
                      onSelect={(_, option) => {
                        updateSkuRow(0, {
                          stockBaseSkuId: (option as { skuId: number }).skuId,
                          stockBaseLabel: option.value,
                        });
                      }}
                      allowClear
                      onClear={() => updateSkuRow(0, { stockBaseSkuId: null, stockBaseLabel: '' })}
                    />
                  </Col>
                  <Col span={10}>
                    <InputNumber
                      addonBefore="1 件本品 ="
                      addonAfter="个基础单品"
                      min={1}
                      max={1000}
                      precision={0}
                      value={singleSku.stockRatio}
                      onChange={(v) => updateSkuRow(0, { stockRatio: v ?? 1 })}
                    />
                  </Col>
                </Row>
              </div>
            )}
          </Card>
        )}

        {/* 多规格（颜色×尺码）矩阵面板 */}
        {specMode === 'multi' && (
          <Card size="small" style={{ marginBottom: 16 }}>
            <div style={{ marginBottom: 12 }}>
              <Space style={{ marginBottom: 8 }}>
                <Typography.Text strong>规格维度设置（如 颜色 × 尺码）：</Typography.Text>
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() =>
                    setSpecDims((prev) => [...prev, { name: `规格${prev.length + 1}`, values: [] }])
                  }
                >
                  添加维度
                </Button>
                <Button
                  size="small"
                  type="primary"
                  icon={<ThunderboltOutlined />}
                  onClick={() => void handleGenerateMultiSkuMatrix()}
                >
                  生成笛卡尔积 SKU 矩阵
                </Button>
              </Space>

              {specDims.map((dim, dIdx) => (
                <Row gutter={8} key={dIdx} style={{ marginBottom: 6 }}>
                  <Col span={6}>
                    <Input
                      value={dim.name}
                      placeholder="维度名(如颜色)"
                      onChange={(e) =>
                        setSpecDims((prev) =>
                          prev.map((d, i) => (i === dIdx ? { ...d, name: e.target.value } : d)),
                        )
                      }
                    />
                  </Col>
                  <Col span={16}>
                    <Select
                      mode="tags"
                      style={{ width: '100%' }}
                      placeholder="输入规格值回车（如 红、黑、白）"
                      value={dim.values}
                      onChange={(vals) =>
                        setSpecDims((prev) =>
                          prev.map((d, i) => (i === dIdx ? { ...d, values: vals } : d)),
                        )
                      }
                    />
                  </Col>
                  <Col span={2}>
                    <Button
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => setSpecDims((prev) => prev.filter((_, i) => i !== dIdx))}
                    />
                  </Col>
                </Row>
              ))}
            </div>

            <Table
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={skus}
              columns={[
                {
                  title: '规格组合',
                  dataIndex: 'specText',
                  width: 120,
                  render: (v: string, _, idx) => (
                    <Input
                      size="small"
                      value={v}
                      onChange={(e) => updateSkuRow(idx, { specText: e.target.value })}
                    />
                  ),
                },
                {
                  title: '独立条码 (可多码)',
                  dataIndex: 'barcodes',
                  render: (bcs: string[], _, idx) => (
                    <Space.Compact style={{ width: '100%' }}>
                      <Select
                        size="small"
                        mode="tags"
                        style={{ flex: 1 }}
                        value={bcs}
                        onChange={(vals) => updateSkuRow(idx, { barcodes: vals })}
                      />
                      <Button
                        size="small"
                        onClick={() => void handleGenerateBarcodeForSku(idx)}
                      >
                        生码
                      </Button>
                    </Space.Compact>
                  ),
                },
                {
                  title: '零售价(元)',
                  dataIndex: 'retailYuan',
                  width: 105,
                  render: (v: number, _, idx) => (
                    <InputNumber
                      size="small"
                      min={0}
                      precision={2}
                      value={v}
                      onChange={(nv) => updateSkuRow(idx, { retailYuan: nv ?? 0 })}
                    />
                  ),
                },
                {
                  title: '会员价',
                  dataIndex: 'memberYuan',
                  width: 95,
                  render: (v: number | null, _, idx) => (
                    <InputNumber
                      size="small"
                      min={0}
                      precision={2}
                      value={v}
                      onChange={(nv) => updateSkuRow(idx, { memberYuan: nv })}
                    />
                  ),
                },
                ...(canViewCost
                  ? [
                      {
                        title: '参考进价',
                        dataIndex: 'purchaseYuan',
                        width: 95,
                        render: (v: number | null, _: SkuRowState, idx: number) => (
                          <InputNumber
                            size="small"
                            min={0}
                            precision={2}
                            value={v}
                            onChange={(nv) => updateSkuRow(idx, { purchaseYuan: nv })}
                          />
                        ),
                      },
                    ]
                  : []),
                {
                  title: '操作',
                  width: 60,
                  render: (_, __, idx) => (
                    <Button
                      size="small"
                      danger
                      disabled={skus.length <= 1}
                      icon={<DeleteOutlined />}
                      onClick={() => setSkus((prev) => prev.filter((___, i) => i !== idx))}
                    />
                  ),
                },
              ]}
            />
          </Card>
        )}

        {/* 组合商品/套餐明细 */}
        {productType === 'combo' && (
          <Card size="small" title="组合套餐子商品清单（销售时自动按比例扣减子商品库存）" style={{ marginBottom: 16 }}>
            <AutoComplete
              style={{ width: '100%', marginBottom: 10 }}
              placeholder="输入条码 / 拼音码 / 商品名搜索并添加子商品..."
              onSearch={(kw) => void handleSearchCandidateSku(kw)}
              options={searchCandidates
                .filter((c) => c.productType !== 'combo')
                .map((c) => ({
                  value: String(c.skuId),
                  label: `${c.name} ${c.specText} [条码:${c.primaryBarcode}] 零售价:${fenToYuanString(c.retailPrice, true)}`,
                  hit: c,
                }))}
              onSelect={(_, option) => handleAddComboChild((option as { hit: PosSkuHitDTO }).hit)}
            />

            <Table
              rowKey="childSkuId"
              size="small"
              pagination={false}
              dataSource={comboRows}
              columns={[
                { title: '子商品条码', dataIndex: 'childBarcode', width: 140 },
                { title: '子商品名称', dataIndex: 'childName' },
                { title: '包含件数', dataIndex: 'qtyDisplay', width: 110, render: (v: number, _, idx) => (
                  <InputNumber
                    size="small"
                    min={1}
                    precision={0}
                    value={v}
                    onChange={(nv) =>
                      setComboRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, qtyDisplay: nv ?? 1 } : r)),
                      )
                    }
                  />
                )},
                { title: '金额分摊权重(元)', dataIndex: 'priceWeightYuan', width: 130, render: (v: number, _, idx) => (
                  <InputNumber
                    size="small"
                    min={0}
                    precision={2}
                    value={v}
                    onChange={(nv) =>
                      setComboRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, priceWeightYuan: nv ?? 0 } : r)),
                      )
                    }
                  />
                )},
                { title: '移除', width: 65, render: (_, __, idx) => (
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => setComboRows((prev) => prev.filter((___, i) => i !== idx))}
                  />
                )},
              ]}
            />
          </Card>
        )}

        <Row gutter={16}>
          <Col span={6}>
            <Form.Item name="origin" label="产地">
              <Input placeholder="例如：浙江杭州" />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item name="shelfLifeDays" label="保质期（天）">
              <InputNumber min={1} max={36500} style={{ width: '100%' }} placeholder="选填" />
            </Form.Item>
          </Col>
          <Col span={4}>
            <Form.Item name="allowDiscount" label="允许打折" valuePropName="checked">
              <Switch checkedChildren="允许" unCheckedChildren="禁止" />
            </Form.Item>
          </Col>
          <Col span={4}>
            <Form.Item name="earnPoints" label="参与积分" valuePropName="checked">
              <Switch checkedChildren="是" unCheckedChildren="否" />
            </Form.Item>
          </Col>
          <Col span={4}>
            <Form.Item name="enabled" label="销售状态" valuePropName="checked">
              <Switch checkedChildren="在售" unCheckedChildren="停售" />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={editingProductId ? 12 : 24}>
            <Form.Item name="remark" label="商品备注">
              <Input placeholder="选填" />
            </Form.Item>
          </Col>
          {editingProductId && (
            <Col span={12}>
              <Form.Item name="priceChangeReason" label="本次调价原因（若修改了价格将记入调价历史）">
                <Input placeholder="例如：供应商进价调整 / 节日调价" />
              </Form.Item>
            </Col>
          )}
        </Row>

        {!canViewCost && (
          <Alert
            type="info"
            showIcon
            message="您当前角色不含「查看商品进价与成本」权限，进价字段已自动隐藏保护。"
          />
        )}
      </Form>
    </Drawer>
  );
};

export const ProductFormDrawer: React.FC<ProductFormDrawerProps> = (props) => {
  if (!props.open) return null;
  return <ProductFormDrawerInner {...props} />;
};
