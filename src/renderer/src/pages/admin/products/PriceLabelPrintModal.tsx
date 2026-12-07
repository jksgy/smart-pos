/**
 * 商品价签 / 条码标签批量打印与模板配置弹窗（见需求第 5.2 节）
 */

import React, { useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  Col,
  InputNumber,
  Modal,
  Radio,
  Row,
  Space,
  Typography,
  message,
} from 'antd';
import { BarcodeOutlined, PrinterOutlined, SaveOutlined } from '@ant-design/icons';
import { buildBarcodeSvg } from '@shared/barcode/svg';
import { fenToYuanString } from '@shared/money';
import {
  DEFAULT_PRICE_LABEL_TEMPLATE,
  PriceLabelTemplate,
  ProductListItemDTO,
} from '@shared/types/product';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useAppStore } from '../../../stores/app-store';

interface PriceLabelPrintModalProps {
  open: boolean;
  items: ProductListItemDTO[];
  onClose: () => void;
}

const SIZE_DIMENSIONS: Record<PriceLabelTemplate['size'], { widthPx: number; heightPx: number }> = {
  '40x30': { widthPx: 210, heightPx: 155 },
  '50x30': { widthPx: 255, heightPx: 155 },
  '60x40': { widthPx: 300, heightPx: 195 },
};

export const PriceLabelPrintModal: React.FC<PriceLabelPrintModalProps> = ({
  open,
  items,
  onClose,
}) => {
  const storeName = useAppStore((s) => s.store?.shortName || s.store?.name || '智慧便利店');
  const [tpl, setTpl] = useState<PriceLabelTemplate>(DEFAULT_PRICE_LABEL_TEMPLATE);
  const [tsplLoading, setTsplLoading] = useState(false);
  const [tsplPreview, setTsplPreview] = useState<{
    script: string;
    filePath: string;
    count: number;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    invokeIpc('product:getLabelTemplate').then((res) => {
      if (active && res.ok) setTpl(res.data);
    });
    return () => {
      active = false;
    };
  }, [open]);

  const handleSaveTemplate = async (): Promise<void> => {
    const res = await invokeIpc('product:saveLabelTemplate', tpl);
    if (!res.ok) return showAppError(res.error);
    message.success('价签模板配置已保存');
  };

  /** 打开纯净打印窗口执行标签驱动打印 */
  const handleBrowserPrint = (): void => {
    const el = document.getElementById('price-label-print-sheet');
    if (!el) return;
    const printWin = window.open('', '_blank', 'width=800,height=600');
    if (!printWin) {
      window.print();
      return;
    }
    printWin.document.write(`
      <html>
        <head>
          <title>商品价签打印</title>
          <style>
            body { margin: 0; padding: 8px; font-family: "Microsoft YaHei", sans-serif; }
            .label-grid { display: flex; flex-wrap: wrap; gap: 8px; }
            .label-card { border: 1px solid #111; border-radius: 4px; padding: 6px 8px; box-sizing: border-box; page-break-inside: avoid; display: flex; flex-direction: column; justify-content: space-between; }
          </style>
        </head>
        <body>${el.innerHTML}</body>
      </html>
    `);
    printWin.document.close();
    printWin.focus();
    printWin.print();
    printWin.close();
  };

  /** 发送 TSPL2 原生热敏条码机指令集并支持指令预览 */
  const handlePrintTspl = async (): Promise<void> => {
    if (items.length === 0) return;
    setTsplLoading(true);
    const res = await invokeIpc('hardware:printTsplLabels', {
      size: tpl.size,
      storeName,
      showStoreName: tpl.showStoreName,
      showSpec: tpl.showSpec,
      showUnit: tpl.showUnit,
      showOrigin: tpl.showOrigin,
      showMemberPrice: tpl.showMemberPrice,
      showBarcode: tpl.showBarcode,
      items: items.map((item) => ({
        name: item.name,
        specText: item.specText ?? '',
        unitName: item.unitName ?? '',
        origin: item.origin ?? '',
        barcode: item.primaryBarcode ?? '',
        retailPriceFen: item.retailPrice,
        memberPriceFen: item.memberPrice,
        copies: tpl.copiesPerItem,
      })),
    });
    setTsplLoading(false);
    if (!res.ok) return showAppError(res.error);
    message.success(`已生成并发送 ${res.data.printedLabelsCount} 张 TSPL 标签打印指令`);
    setTsplPreview({
      script: res.data.previewTsplText,
      filePath: res.data.savedPreviewFilePath,
      count: res.data.printedLabelsCount,
    });
  };

  const dim = SIZE_DIMENSIONS[tpl.size];

  const expandedCards: ProductListItemDTO[] = [];
  for (const item of items) {
    for (let c = 0; c < tpl.copiesPerItem; c++) {
      expandedCards.push(item);
    }
  }

  return (
    <Modal
      open={open}
      title={`批量打印商品价签 / 条码签（共选 ${items.length} 种商品，合计 ${expandedCards.length} 张）`}
      width={920}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          <Button icon={<SaveOutlined />} onClick={handleSaveTemplate}>
            保存为默认模板
          </Button>
          <Button
            icon={<BarcodeOutlined />}
            loading={tsplLoading}
            onClick={() => void handlePrintTspl()}
          >
            TSPL 标签机指令打印 / 预览
          </Button>
          <Button type="primary" icon={<PrinterOutlined />} onClick={handleBrowserPrint}>
            Windows 驱动打印价签
          </Button>
        </Space>
      }
    >
      <Row gutter={18}>
        <Col span={7}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <Typography.Text strong>标签纸尺寸：</Typography.Text>
              <Radio.Group
                style={{ marginTop: 6 }}
                value={tpl.size}
                onChange={(e) => setTpl((p) => ({ ...p, size: e.target.value as PriceLabelTemplate['size'] }))}
              >
                <Radio.Button value="40x30">40×30mm</Radio.Button>
                <Radio.Button value="50x30">50×30mm</Radio.Button>
                <Radio.Button value="60x40">60×40mm</Radio.Button>
              </Radio.Group>
            </div>

            <div>
              <Typography.Text strong>每种商品打印张数：</Typography.Text>
              <InputNumber
                min={1}
                max={20}
                value={tpl.copiesPerItem}
                onChange={(v) => setTpl((p) => ({ ...p, copiesPerItem: v ?? 1 }))}
                style={{ width: '100%', marginTop: 6 }}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Typography.Text strong>显示要素勾选：</Typography.Text>
              <Checkbox
                checked={tpl.showStoreName}
                onChange={(e) => setTpl((p) => ({ ...p, showStoreName: e.target.checked }))}
              >
                显示店铺简称
              </Checkbox>
              <Checkbox
                checked={tpl.showSpec}
                onChange={(e) => setTpl((p) => ({ ...p, showSpec: e.target.checked }))}
              >
                显示商品规格
              </Checkbox>
              <Checkbox
                checked={tpl.showUnit}
                onChange={(e) => setTpl((p) => ({ ...p, showUnit: e.target.checked }))}
              >
                显示计价单位
              </Checkbox>
              <Checkbox
                checked={tpl.showOrigin}
                onChange={(e) => setTpl((p) => ({ ...p, showOrigin: e.target.checked }))}
              >
                显示产地
              </Checkbox>
              <Checkbox
                checked={tpl.showMemberPrice}
                onChange={(e) => setTpl((p) => ({ ...p, showMemberPrice: e.target.checked }))}
              >
                显示会员价
              </Checkbox>
              <Checkbox
                checked={tpl.showBarcode}
                onChange={(e) => setTpl((p) => ({ ...p, showBarcode: e.target.checked }))}
              >
                打印一维条码
              </Checkbox>
            </div>
          </div>
        </Col>

        <Col span={17}>
          <div
            id="price-label-print-sheet"
            style={{
              maxHeight: 460,
              overflowY: 'auto',
              background: '#f3f4f6',
              padding: 14,
              borderRadius: 8,
            }}
          >
            <div className="label-grid" style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {expandedCards.map((item, idx) => {
                let svgHtml = '';
                if (tpl.showBarcode && item.primaryBarcode) {
                  try {
                    svgHtml = buildBarcodeSvg(item.primaryBarcode, {
                      barHeight: tpl.size === '60x40' ? 32 : 24,
                      moduleWidth: 1.2,
                      showText: true,
                    });
                  } catch {
                    svgHtml = '';
                  }
                }

                return (
                  <div
                    key={`${item.skuId}-${idx}`}
                    className="label-card"
                    style={{
                      width: dim.widthPx,
                      minHeight: dim.heightPx,
                      background: '#ffffff',
                      border: '1.5px solid #111827',
                      borderRadius: 4,
                      padding: '6px 10px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                    }}
                  >
                    <div>
                      {tpl.showStoreName && (
                        <div style={{ fontSize: 10, color: '#4b5563', borderBottom: '1px solid #e5e7eb', paddingBottom: 2 }}>
                          {storeName} · 零售价签
                        </div>
                      )}
                      <div style={{ fontSize: 14, fontWeight: 700, marginTop: 3, lineHeight: 1.25 }}>
                        {item.name}
                      </div>
                      <div style={{ fontSize: 11, color: '#374151', marginTop: 2 }}>
                        {tpl.showSpec && item.specText ? `规格:${item.specText}  ` : ''}
                        {tpl.showUnit && item.unitName ? `单位:${item.unitName}  ` : ''}
                        {tpl.showOrigin && item.origin ? `产地:${item.origin}` : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 4 }}>
                      <div>
                        <span style={{ fontSize: 12, fontWeight: 700, color: '#dc2626' }}>¥</span>
                        <span style={{ fontSize: 24, fontWeight: 800, color: '#dc2626', lineHeight: 1 }}>
                          {fenToYuanString(item.retailPrice)}
                        </span>
                      </div>
                      {tpl.showMemberPrice && item.memberPrice !== null && (
                        <div style={{ fontSize: 11, fontWeight: 600, color: '#1d4ed8' }}>
                          会员价 ¥{fenToYuanString(item.memberPrice)}
                        </div>
                      )}
                    </div>

                    {svgHtml && (
                      <div
                        style={{ textAlign: 'center', marginTop: 2, overflow: 'hidden' }}
                        dangerouslySetInnerHTML={{ __html: svgHtml }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </Col>
      </Row>

      <Modal
        open={Boolean(tsplPreview)}
        title={`TSPL / TSPL2 标签机打印指令回显（共 ${tsplPreview?.count ?? 0} 张）`}
        width={640}
        onCancel={() => setTsplPreview(null)}
        footer={
          <Button type="primary" onClick={() => setTsplPreview(null)}>
            关闭
          </Button>
        }
      >
        {tsplPreview && (
          <>
            <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
              指令快照已保存至：{tsplPreview.filePath}
            </Typography.Paragraph>
            <pre className="receipt-preview-box" style={{ maxHeight: 360 }}>
              {tsplPreview.script}
            </pre>
          </>
        )}
      </Modal>
    </Modal>
  );
};
