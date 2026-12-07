/**
 * 第 9 阶段：系统设置 — 双屏 LCD 客显 / 串口 VFD 客显、串口电子秤（大华/顶尖/托利多协议）、TSPL 条码标签打印机管理子面板
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  message,
} from 'antd';
import {
  BarcodeOutlined,
  DashboardOutlined,
  DesktopOutlined,
  SaveOutlined,
} from '@ant-design/icons';
import { milliToQtyString, qtyToMilli } from '@shared/money';
import {
  CustomerDisplayConfig,
  DEFAULT_CUSTOMER_DISPLAY_CONFIG,
  DEFAULT_LABEL_PRINTER_CONFIG,
  DEFAULT_SCALE_CONFIG,
  DisplayScreenInfoDTO,
  LabelPrinterConfig,
  SCALE_PROTOCOL_LABELS,
  ScaleConfig,
  ScaleReadingDTO,
} from '@shared/types/backup-hardware';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useHasPermission } from '../../../components/PermissionGuard';
import { useAppStore } from '../../../stores/app-store';

interface CustomerDisplayFormValues extends Omit<CustomerDisplayConfig, 'promoBanners'> {
  promoBannersText: string;
}

interface ScaleFormValues extends Omit<ScaleConfig, 'simulatedWeightMilli'> {
  simulatedWeightKg: number;
}

export const PeripheralsTab: React.FC = () => {
  const storeName = useAppStore((s) => s.store?.shortName || s.store?.name || '智慧便利店');
  const canHardware = useHasPermission('setting.hardware.manage');

  const [cdForm] = Form.useForm<CustomerDisplayFormValues>();
  const [scaleForm] = Form.useForm<ScaleFormValues>();
  const [labelForm] = Form.useForm<LabelPrinterConfig>();

  const [displays, setDisplays] = useState<DisplayScreenInfoDTO[]>([]);
  const [scaleReading, setScaleReading] = useState<ScaleReadingDTO | null>(null);
  const [readingScale, setReadingScale] = useState(false);
  const [tsplPreview, setTsplPreview] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      invokeIpc('hardware:listDisplays'),
      invokeIpc('hardware:getCustomerDisplayConfig'),
      invokeIpc('hardware:getScaleConfig'),
      invokeIpc('hardware:getLabelPrinterConfig'),
    ]).then(([dispRes, cdRes, scRes, lbRes]) => {
      if (!active) return;
      if (dispRes.ok) setDisplays(dispRes.data);

      const cd = cdRes.ok ? cdRes.data : DEFAULT_CUSTOMER_DISPLAY_CONFIG;
      cdForm.setFieldsValue({
        ...cd,
        promoBannersText: cd.promoBanners.join('\n'),
      });

      const sc = scRes.ok ? scRes.data : DEFAULT_SCALE_CONFIG;
      scaleForm.setFieldsValue({
        ...sc,
        simulatedWeightKg: Number(milliToQtyString(sc.simulatedWeightMilli, true)),
      });

      const lb = lbRes.ok ? lbRes.data : DEFAULT_LABEL_PRINTER_CONFIG;
      labelForm.setFieldsValue(lb);
    });
    return () => {
      active = false;
    };
  }, [cdForm, scaleForm, labelForm]);

  const handleSaveCustomerDisplay = async (): Promise<void> => {
    const vals = await cdForm.validateFields();
    const banners = vals.promoBannersText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const { promoBannersText: _ignore, ...rest } = vals;
    const res = await invokeIpc('hardware:updateCustomerDisplayConfig', {
      ...rest,
      promoBanners: banners,
    });
    if (!res.ok) return showAppError(res.error);
    message.success('双屏 LCD 客显与串口 VFD 顾显设置已保存');
  };

  const handleOpenCustomerDisplay = async (): Promise<void> => {
    const res = await invokeIpc('hardware:openCustomerDisplayWindow');
    if (!res.ok) return showAppError(res.error);
    message.success(
      res.data.fullscreenOnSecondary
        ? '已在扩展副屏全屏打开顾客显示屏'
        : '已打开独立副屏客显预览窗口（接入双屏显示器时将自动全屏投射至副屏）',
    );
  };

  const handleSaveScale = async (): Promise<void> => {
    const vals = await scaleForm.validateFields();
    const { simulatedWeightKg, ...rest } = vals;
    const res = await invokeIpc('hardware:updateScaleConfig', {
      ...rest,
      simulatedWeightMilli: qtyToMilli(simulatedWeightKg ?? 1.25, true),
    });
    if (!res.ok) return showAppError(res.error);
    message.success('电子秤通信协议与参数已保存');
  };

  const handleTestReadScale = async (): Promise<void> => {
    setReadingScale(true);
    const res = await invokeIpc('hardware:readScaleWeight');
    setReadingScale(false);
    if (!res.ok) return showAppError(res.error);
    setScaleReading(res.data);
    message.success(`成功读取电子秤净重：${milliToQtyString(res.data.weightMilli, true)} kg`);
  };

  const handleSaveLabelPrinter = async (): Promise<void> => {
    const vals = await labelForm.validateFields();
    const res = await invokeIpc('hardware:updateLabelPrinterConfig', vals);
    if (!res.ok) return showAppError(res.error);
    message.success('TSPL 条码标签打印机配置已保存');
  };

  const handleTestTsplLabel = async (): Promise<void> => {
    const res = await invokeIpc('hardware:printTsplLabels', {
      size: '40x30',
      storeName,
      showStoreName: true,
      showSpec: true,
      showUnit: true,
      showOrigin: false,
      showMemberPrice: true,
      showBarcode: true,
      items: [
        {
          name: 'TSPL联机测试样张·特仑苏纯牛奶',
          specText: '250ml',
          unitName: '盒',
          origin: '',
          barcode: '6923644221158',
          retailPriceFen: 650,
          memberPriceFen: 580,
          copies: 1,
        },
      ],
    });
    if (!res.ok) return showAppError(res.error);
    setTsplPreview(res.data.previewTsplText);
    message.success('已生成并输出 TSPL2 标准标签打印指令');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 1. 双屏 LCD 客显与串口 VFD 客显 */}
      <Card
        size="small"
        title={
          <Space>
            <DesktopOutlined style={{ color: '#2563eb' }} />
            <span>双屏 LCD 顾客显示屏 & 串口 VFD 数码顾显</span>
          </Space>
        }
        extra={
          <Button
            type="primary"
            ghost
            icon={<DesktopOutlined />}
            onClick={() => void handleOpenCustomerDisplay()}
          >
            立即打开副屏客显窗口预览
          </Button>
        }
      >
        <Form form={cdForm} layout="vertical" disabled={!canHardware}>
          <Row gutter={16}>
            <Col span={6}>
              <Form.Item name="lcdEnabled" label="启用独立副屏 LCD 客显" valuePropName="checked">
                <Switch checkedChildren="开启自动打开" unCheckedChildren="手动按需打开" />
              </Form.Item>
            </Col>
            <Col span={9}>
              <Form.Item name="targetDisplayIndex" label="目标投射显示器">
                <Select
                  options={[
                    { value: -1, label: '自动优先扩展副屏（单屏电脑以独立窗口预览）' },
                    ...displays.map((d) => ({
                      value: d.index,
                      label: `#${d.index + 1} ${d.label}`,
                    })),
                  ]}
                />
              </Form.Item>
            </Col>
            <Col span={9}>
              <Form.Item
                name="welcomeHeadline"
                label="空闲待机欢迎语标题"
                rules={[{ required: true }]}
              >
                <Input />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="promoBannersText"
            label="副屏右侧轮播促销海报文案（每行一条，每 5 秒自动轮播切换）"
          >
            <Input.TextArea rows={3} />
          </Form.Item>

          <Row gutter={16} align="bottom">
            <Col span={5}>
              <Form.Item name="vfdEnabled" label="串口 VFD / LED 顾显" valuePropName="checked">
                <Switch checkedChildren="启用" unCheckedChildren="关闭" />
              </Form.Item>
            </Col>
            <Col span={7}>
              <Form.Item name="vfdConnection" label="VFD 连接模式">
                <Select
                  options={[
                    { value: 'simulator', label: '内置数码管模拟回显（在副屏右下角同步显示）' },
                    { value: 'serial', label: 'RS232 物理串口 (ESC/POS 8位客显指令)' },
                  ]}
                />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="vfdPort" label="VFD 串口号">
                <Input placeholder="COM2" />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="vfdBaudRate" label="VFD 波特率">
                <Select options={[2400, 9600, 19200].map((b) => ({ value: b, label: String(b) }))} />
              </Form.Item>
            </Col>
            <Col span={4} style={{ paddingBottom: 24 }}>
              {canHardware && (
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  block
                  onClick={() => void handleSaveCustomerDisplay()}
                >
                  保存客显配置
                </Button>
              )}
            </Col>
          </Row>
        </Form>
      </Card>

      {/* 2. 串口电子秤（大华 / 顶尖 / 托利多） */}
      <Card
        size="small"
        title={
          <Space>
            <DashboardOutlined style={{ color: '#0891b2' }} />
            <span>串口通讯电子秤（支持大华 / 顶尖 / 梅特勒-托利多 3 大主流协议 + 称重模拟器）</span>
          </Space>
        }
        extra={
          <Button
            icon={<DashboardOutlined />}
            loading={readingScale}
            onClick={() => void handleTestReadScale()}
          >
            联机测试读取重量
          </Button>
        }
      >
        <Form form={scaleForm} layout="vertical" disabled={!canHardware}>
          <Row gutter={16}>
            <Col span={4}>
              <Form.Item name="enabled" label="启用收银台读重" valuePropName="checked">
                <Switch checkedChildren="开启" unCheckedChildren="停用" />
              </Form.Item>
            </Col>
            <Col span={7}>
              <Form.Item name="connectionType" label="连接驱动方式">
                <Select
                  options={[
                    { value: 'simulator', label: '硬件模拟器（无物理秤即可全流程测试）' },
                    { value: 'serial', label: 'RS232 / USB转串口实机连接' },
                  ]}
                />
              </Form.Item>
            </Col>
            <Col span={7}>
              <Form.Item name="protocol" label="电子秤通讯协议（可插件化扩展）">
                <Select
                  options={Object.entries(SCALE_PROTOCOL_LABELS).map(([k, v]) => ({
                    value: k,
                    label: v,
                  }))}
                />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="port" label="串口号">
                <Input placeholder="COM3" />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="baudRate" label="波特率">
                <Select options={[2400, 4800, 9600, 19200].map((b) => ({ value: b, label: String(b) }))} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16} align="bottom">
            <Col span={7}>
              <Form.Item name="simulatedWeightKg" label="模拟器当前放置商品净重 (kg，精确到克)">
                <InputNumber
                  min={0.001}
                  max={150}
                  step={0.125}
                  precision={3}
                  addonAfter="kg"
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item name="simulatedStable" label="模拟器称盘稳定状态" valuePropName="checked">
                <Switch checkedChildren="稳定 (ST)" unCheckedChildren="波动中 (US)" />
              </Form.Item>
            </Col>
            <Col span={8} style={{ paddingBottom: 24 }}>
              {scaleReading && (
                <Alert
                  type={scaleReading.stable ? 'success' : 'warning'}
                  showIcon
                  message={
                    <Space>
                      <span>
                        实测净重：<strong>{milliToQtyString(scaleReading.weightMilli, true)} kg</strong>
                      </span>
                      <Tag color={scaleReading.stable ? 'green' : 'gold'}>
                        {scaleReading.stable ? '稳定' : '未稳定'}
                      </Tag>
                      <span style={{ fontSize: 12, fontFamily: 'Consolas, monospace' }}>
                        帧: {scaleReading.rawFramePreview}
                      </span>
                    </Space>
                  }
                />
              )}
            </Col>
            <Col span={4} style={{ paddingBottom: 24 }}>
              {canHardware && (
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  block
                  onClick={() => void handleSaveScale()}
                >
                  保存电子秤配置
                </Button>
              )}
            </Col>
          </Row>
        </Form>
      </Card>

      {/* 3. TSPL / TSPL2 热敏条码标签打印机 */}
      <Card
        size="small"
        title={
          <Space>
            <BarcodeOutlined style={{ color: '#7c3aed' }} />
            <span>TSPL / TSPL2 热敏条码标签打印机（商品货架价签 / 条码贴纸）</span>
          </Space>
        }
        extra={
          <Button icon={<BarcodeOutlined />} onClick={() => void handleTestTsplLabel()}>
            发送 TSPL 测试标签并预览指令
          </Button>
        }
      >
        <Form form={labelForm} layout="vertical" disabled={!canHardware}>
          <Row gutter={16} align="bottom">
            <Col span={6}>
              <Form.Item name="connectionType" label="标签机连接方式">
                <Select
                  options={[
                    { value: 'simulator', label: '指令模拟模式（输出 TSPL 预览与文件）' },
                    { value: 'network', label: '以太网口直连 (TCP 9100)' },
                    { value: 'windows_driver', label: 'Windows 标签打印机驱动模式' },
                  ]}
                />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="target" label="标签机 IP 地址 / 设备名称">
                <Input placeholder="如 192.168.1.201" />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="port" label="端口">
                <InputNumber min={1} max={65535} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={2}>
              <Form.Item name="density" label="浓度(1-15)">
                <InputNumber min={1} max={15} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={2}>
              <Form.Item name="speed" label="速度(1-6)">
                <InputNumber min={1} max={6} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={2}>
              <Form.Item name="gapMm" label="间隙(mm)">
                <InputNumber min={0} max={10} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={3} style={{ paddingBottom: 24 }}>
              {canHardware && (
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  block
                  onClick={() => void handleSaveLabelPrinter()}
                >
                  保存配置
                </Button>
              )}
            </Col>
          </Row>
        </Form>
      </Card>

      <Modal
        open={Boolean(tsplPreview)}
        title="TSPL2 标签机测试指令输出预览"
        onCancel={() => setTsplPreview(null)}
        footer={
          <Button type="primary" onClick={() => setTsplPreview(null)}>
            关闭
          </Button>
        }
      >
        {tsplPreview && <pre className="receipt-preview-box">{tsplPreview}</pre>}
      </Modal>
    </div>
  );
};
