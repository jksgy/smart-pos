/**
 * 商品 Excel 批量导入向导弹窗（见需求第 5.2 节）
 * 支持：下载标准模板、一键生成 1000 条测试商品 Excel、选择文件逐行预检、展示错误报告、支持“仅导入正确行”
 */

import React, { useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Divider,
  Modal,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  DownloadOutlined,
  FolderOpenOutlined,
  CheckCircleOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { fenToYuanString, milliToQtyString } from '@shared/money';
import type { ProductImportPreviewResult } from '@shared/types/product';
import { invokeIpc, showAppError } from '../../../api/ipc-client';

interface ProductImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}

export const ProductImportModal: React.FC<ProductImportModalProps> = ({
  open,
  onClose,
  onImported,
}) => {
  const [preview, setPreview] = useState<ProductImportPreviewResult | null>(null);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [generatingSample, setGeneratingSample] = useState(false);

  const handleDownloadTemplate = async (): Promise<void> => {
    const res = await invokeIpc('product:downloadTemplate');
    if (!res.ok) return showAppError(res.error);
    if (res.data.saved) {
      message.success(`标准模板已保存至：${res.data.filePath}`);
    }
  };

  /** 生成 1000 条测试商品 Excel 并直接预检载入，方便一键完成第 2 阶段验收 */
  const handleGenerateAndPreview1000 = async (): Promise<void> => {
    setGeneratingSample(true);
    const genRes = await invokeIpc('product:generateSampleExcel', { count: 1000 });
    setGeneratingSample(false);
    if (!genRes.ok) return showAppError(genRes.error);
    if (!genRes.data.saved) return;

    message.success(`已生成 ${genRes.data.count} 条测试商品文件，正在自动执行逐行预检...`);
    setParsing(true);
    const prevRes = await invokeIpc('product:previewImport', { filePath: genRes.data.filePath });
    setParsing(false);
    if (!prevRes.ok) return showAppError(prevRes.error);
    setPreview(prevRes.data);
  };

  const handleChooseFile = async (): Promise<void> => {
    setParsing(true);
    const res = await invokeIpc('product:previewImport', {});
    setParsing(false);
    if (!res.ok) return showAppError(res.error);
    if (res.data) {
      setPreview(res.data);
    }
  };

  const handleCommit = async (): Promise<void> => {
    if (!preview || preview.validCount === 0) return;
    setCommitting(true);
    const res = await invokeIpc('product:commitImport', {
      previewToken: preview.previewToken,
    });
    setCommitting(false);
    if (!res.ok) return showAppError(res.error);

    message.success(
      `成功导入 ${res.data.importedCount} 个商品（耗时 ${res.data.elapsedMs} ms）！内存扫码索引已同步刷新。`,
    );
    setPreview(null);
    onImported();
    onClose();
  };

  const handleCancel = (): void => {
    setPreview(null);
    onClose();
  };

  return (
    <Modal
      open={open}
      title="商品 Excel 批量导入向导"
      width={880}
      onCancel={handleCancel}
      footer={
        <Space>
          <Button onClick={handleCancel}>关闭</Button>
          {preview && preview.validCount > 0 && (
            <Button
              type="primary"
              icon={<CheckCircleOutlined />}
              loading={committing}
              onClick={handleCommit}
              style={{ background: '#16a34a' }}
            >
              {preview.errorCount > 0
                ? `仅导入正确行（共 ${preview.validCount} 条）`
                : `确认导入全部 ${preview.validCount} 条商品`}
            </Button>
          )}
        </Space>
      }
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <Space>
          <Button icon={<DownloadOutlined />} onClick={handleDownloadTemplate}>
            1. 下载标准导入模板 (.xlsx)
          </Button>
          <Button
            type="primary"
            icon={<FolderOpenOutlined />}
            loading={parsing}
            onClick={handleChooseFile}
          >
            2. 选择 Excel 文件并预检
          </Button>
        </Space>

        <Button
          icon={<ThunderboltOutlined />}
          loading={generatingSample}
          onClick={handleGenerateAndPreview1000}
        >
          一键生成并预检 1000 个测试商品
        </Button>
      </div>

      {!preview ? (
        <Alert
          type="info"
          showIcon
          message="导入说明"
          description="系统会对上传的 Excel 进行逐行严格校验（条码为空、表内或系统内条码重复、价格格式错误等）。若存在少量错误行，您可查看详细错误报告并选择「仅导入正确行」，所有不存在的分类、品牌、单位与供应商将自动建档。"
        />
      ) : (
        <>
          <Descriptions bordered size="small" column={4} style={{ marginBottom: 14 }}>
            <Descriptions.Item label="数据总行数">{preview.totalRows}</Descriptions.Item>
            <Descriptions.Item label="校验通过">
              <Tag color="success">{preview.validCount} 行</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="校验错误">
              <Tag color={preview.errorCount > 0 ? 'error' : 'default'}>
                {preview.errorCount} 行
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="文件">{preview.filePath.split(/[\\/]/).pop()}</Descriptions.Item>
          </Descriptions>

          {preview.errors.length > 0 && (
            <>
              <Divider orientation="left" style={{ margin: '10px 0' }}>
                <Typography.Text type="danger" strong>
                  错误行报告（前 {preview.errors.length} 条，这些行将被跳过）
                </Typography.Text>
              </Divider>
              <Table
                rowKey="rowNumber"
                size="small"
                pagination={{ pageSize: 5 }}
                dataSource={preview.errors}
                columns={[
                  { title: 'Excel 行号', dataIndex: 'rowNumber', width: 95, render: (v: number) => `第 ${v} 行` },
                  { title: '原始条码', dataIndex: 'barcode', width: 160, render: (v: string) => v || '-' },
                  { title: '商品名称', dataIndex: 'name', width: 180, render: (v: string) => v || '-' },
                  {
                    title: '错误原因',
                    dataIndex: 'reason',
                    render: (v: string) => <Typography.Text type="danger">{v}</Typography.Text>,
                  },
                ]}
                style={{ marginBottom: 14 }}
              />
            </>
          )}

          {preview.sampleValidRows.length > 0 && (
            <>
              <Divider orientation="left" style={{ margin: '10px 0' }}>
                校验通过数据预览（展示前 {preview.sampleValidRows.length} 条）
              </Divider>
              <Table
                rowKey="rowNumber"
                size="small"
                pagination={false}
                scroll={{ y: 220 }}
                dataSource={preview.sampleValidRows}
                columns={[
                  { title: '行号', dataIndex: 'rowNumber', width: 70 },
                  { title: '条码', dataIndex: 'barcode', width: 155 },
                  { title: '商品名称', dataIndex: 'name' },
                  { title: '分类', dataIndex: 'categoryName', width: 110 },
                  { title: '规格/单位', width: 100, render: (_, r) => `${r.specText || '-'} / ${r.unitName}` },
                  {
                    title: '零售价',
                    dataIndex: 'retailPriceFen',
                    width: 90,
                    align: 'right',
                    render: (v: number) => fenToYuanString(v, true),
                  },
                  {
                    title: '期初库存',
                    width: 90,
                    align: 'right',
                    render: (_, r) => milliToQtyString(r.initStockMilli, r.isWeighted),
                  },
                ]}
              />
            </>
          )}
        </>
      )}
    </Modal>
  );
};
