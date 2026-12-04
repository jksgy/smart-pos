/**
 * 系统设置页面（见需求第 5.8 节 & 第 9 节：关键配置修改支持保存确认并写入操作日志）
 * 包含：店铺与终端、全局业务参数、小票打印机与联机测试、收银快捷键自定义、数据管理与关于
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  SaveOutlined,
  PrinterOutlined,
  DeleteOutlined,
  CheckCircleOutlined,
} from '@ant-design/icons';
import {
  BusinessSettings,
  DEFAULT_HOTKEY_SETTINGS,
  HotkeyAction,
  HotkeySettings,
  PrinterConfig,
} from '@shared/types/domain';
import type { UpdateStoreInput, UpdateTerminalInput } from '@shared/validation/schemas';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';
import { useAppStore } from '../../stores/app-store';

const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  help: '打开快捷键帮助',
  member: '会员查询 / 绑定',
  search: '商品搜索弹窗',
  suspend: '挂单',
  resume: '取单',
  orderDiscount: '整单折扣',
  refund: '退货退款',
  reprint: '重打小票',
  openDrawer: '手动开钱箱',
  shift: '交接班',
  priceQuery: '价格查询',
  checkout: '收款结账',
  lockScreen: '锁屏保护',
};

export const SettingsPage: React.FC = () => {
  const store = useAppStore((s) => s.store);
  const terminal = useAppStore((s) => s.terminal);
  const businessSettings = useAppStore((s) => s.businessSettings);
  const printerConfig = useAppStore((s) => s.printerConfig);
  const hotkeys = useAppStore((s) => s.hotkeys);
  const appVersion = useAppStore((s) => s.appVersion);
  const dbPath = useAppStore((s) => s.dbPath);
  const logPath = useAppStore((s) => s.logPath);
  const integrityOk = useAppStore((s) => s.integrityOk);
  const hasDemoData = useAppStore((s) => s.hasDemoData);

  const updateStoreState = useAppStore((s) => s.updateStoreState);
  const updateTerminalState = useAppStore((s) => s.updateTerminalState);
  const updateBusinessState = useAppStore((s) => s.updateBusinessState);
  const updatePrinterState = useAppStore((s) => s.updatePrinterState);
  const updateHotkeysState = useAppStore((s) => s.updateHotkeysState);
  const setHasDemoData = useAppStore((s) => s.setHasDemoData);

  const canStore = useHasPermission('setting.store.manage');
  const canTerminal = useHasPermission('setting.terminal.manage');
  const canBusiness = useHasPermission('setting.business.manage');
  const canHardware = useHasPermission('setting.hardware.manage');
  const canHotkey = useHasPermission('setting.hotkey.manage');
  const canClearDemo = useHasPermission('system.demo.clear');

  const [storeForm] = Form.useForm<UpdateStoreInput>();
  const [termForm] = Form.useForm<UpdateTerminalInput>();
  const [bizForm] = Form.useForm<BusinessSettings>();
  const [printerForm] = Form.useForm<PrinterConfig & { drawerPulseText: string }>();
  const [hotkeyForm] = Form.useForm<HotkeySettings>();

  const [systemPrinters, setSystemPrinters] = useState<string[]>([]);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [clearDemoModal, setClearDemoModal] = useState(false);
  const [confirmClearText, setConfirmClearText] = useState('');

  useEffect(() => {
    if (store) {
      storeForm.setFieldsValue({
        name: store.name,
        shortName: store.shortName,
        address: store.address,
        phone: store.phone,
        logoPath: store.logoPath,
        receiptFooter: store.receiptFooter,
        payQrPath: store.payQrPath,
      });
    }
    if (terminal) {
      termForm.setFieldsValue({
        code: terminal.code,
        name: terminal.name,
        mode: terminal.mode,
      });
    }
    bizForm.setFieldsValue(businessSettings);
    printerForm.setFieldsValue({
      ...printerConfig,
      drawerPulseText: printerConfig.drawerPulseCommand.join(','),
    });
    hotkeyForm.setFieldsValue(hotkeys);
  }, [store, terminal, businessSettings, printerConfig, hotkeys, storeForm, termForm, bizForm, printerForm, hotkeyForm]);

  useEffect(() => {
    invokeIpc('system:listPrinters').then((res) => {
      if (res.ok) setSystemPrinters(res.data);
    });
  }, []);

  const handleSaveStore = async (): Promise<void> => {
    const vals = await storeForm.validateFields();
    const res = await invokeIpc('setting:updateStore', vals);
    if (!res.ok) return showAppError(res.error);
    updateStoreState(res.data);
    message.success('店铺信息已保存');
  };

  const handleSaveTerminal = async (): Promise<void> => {
    const vals = await termForm.validateFields();
    Modal.confirm({
      title: '确认修改收银机编号/设置？',
      content: '修改收银机编号将影响后续新生成的销售订单号前缀，历史订单不受影响。',
      okText: '确认修改',
      cancelText: '取消',
      onOk: async () => {
        const res = await invokeIpc('setting:updateTerminal', vals);
        if (!res.ok) return showAppError(res.error);
        updateTerminalState(res.data);
        message.success('收银机设置已更新');
      },
    });
  };

  const handleSaveBusiness = async (): Promise<void> => {
    const vals = await bizForm.validateFields();
    const res = await invokeIpc('setting:updateBusiness', vals);
    if (!res.ok) return showAppError(res.error);
    updateBusinessState(res.data);
    message.success('全局业务参数已生效');
  };

  const handleSavePrinter = async (): Promise<void> => {
    const vals = await printerForm.validateFields();
    const pulseArr = vals.drawerPulseText
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 255);

    if (pulseArr.length < 2) {
      message.error('钱箱脉冲指令至少包含 2 个字节（0~255 逗号分隔）');
      return;
    }

    const { drawerPulseText: _ignore, ...rest } = vals;
    const res = await invokeIpc('setting:updatePrinter', {
      ...rest,
      drawerPulseCommand: pulseArr,
    });
    if (!res.ok) return showAppError(res.error);
    updatePrinterState(res.data);
    message.success('打印机与钱箱配置已保存');
  };

  const handleTestPrint = async (): Promise<void> => {
    const res = await invokeIpc('hardware:testPrint');
    if (!res.ok) return showAppError(res.error);
    setPreviewText(res.data.previewText);
  };

  const handleSaveHotkeys = async (): Promise<void> => {
    const vals = await hotkeyForm.validateFields();
    const res = await invokeIpc('setting:updateHotkeys', vals);
    if (!res.ok) return showAppError(res.error);
    updateHotkeysState(res.data);
    message.success('收银台快捷键已更新');
  };

  const handleClearDemo = async (): Promise<void> => {
    if (confirmClearText !== '确认清除演示数据') {
      message.warning('请准确输入：确认清除演示数据');
      return;
    }
    const res = await invokeIpc('system:clearDemoData', {
      confirmText: '确认清除演示数据',
    });
    if (!res.ok) return showAppError(res.error);
    setClearDemoModal(false);
    setConfirmClearText('');
    setHasDemoData(false);
    message.success(
      `演示数据已清除（共下架清理 ${res.data.removedProducts} 个演示商品、${res.data.removedMembers} 位演示会员）`,
    );
  };

  return (
    <Card styles={{ body: { padding: '16px 24px' } }}>
      <Tabs
        items={[
          {
            key: 'store',
            label: '店铺与收银机',
            children: (
              <Row gutter={32}>
                <Col span={13}>
                  <Typography.Title level={5}>店铺基本信息</Typography.Title>
                  <Form form={storeForm} layout="vertical" disabled={!canStore}>
                    <Row gutter={16}>
                      <Col span={14}>
                        <Form.Item name="name" label="店铺全称" rules={[{ required: true }]}>
                          <Input />
                        </Form.Item>
                      </Col>
                      <Col span={10}>
                        <Form.Item name="shortName" label="店铺简称">
                          <Input />
                        </Form.Item>
                      </Col>
                    </Row>
                    <Form.Item name="phone" label="联系电话">
                      <Input />
                    </Form.Item>
                    <Form.Item name="address" label="门店地址">
                      <Input />
                    </Form.Item>
                    <Form.Item name="receiptFooter" label="小票底部广告语 / 退换货说明">
                      <Input.TextArea rows={2} />
                    </Form.Item>
                    {canStore && (
                      <Button type="primary" icon={<SaveOutlined />} onClick={handleSaveStore}>
                        保存店铺信息
                      </Button>
                    )}
                  </Form>
                </Col>

                <Col span={11}>
                  <Typography.Title level={5}>本台收银机设置</Typography.Title>
                  <Form form={termForm} layout="vertical" disabled={!canTerminal}>
                    <Form.Item
                      name="code"
                      label="收银机编号（2位字符，用于拼装唯一订单号）"
                      rules={[
                        { required: true },
                        { pattern: /^[A-Za-z0-9]{2}$/, message: '必须为 2 位字母或数字' },
                      ]}
                    >
                      <Input maxLength={2} style={{ width: 120 }} />
                    </Form.Item>
                    <Form.Item name="name" label="收银机名称" rules={[{ required: true }]}>
                      <Input />
                    </Form.Item>
                    <Form.Item name="mode" label="运行模式">
                      <Select
                        options={[
                          { value: 'standalone', label: '纯单机独立运行模式' },
                          { value: 'host', label: '局域网多机 - 主机模式（第 10 阶段启用）' },
                          { value: 'client', label: '局域网多机 - 副机模式（第 10 阶段启用）' },
                        ]}
                      />
                    </Form.Item>
                    {canTerminal && (
                      <Button type="primary" icon={<SaveOutlined />} onClick={handleSaveTerminal}>
                        保存收银机设置
                      </Button>
                    )}
                  </Form>
                </Col>
              </Row>
            ),
          },
          {
            key: 'business',
            label: '全局业务参数',
            children: (
              <Form
                form={bizForm}
                layout="vertical"
                disabled={!canBusiness}
                style={{ maxWidth: 760 }}
              >
                <Row gutter={24}>
                  <Col span={12}>
                    <Form.Item name="roundingMode" label="整单结账抹零规则">
                      <Select
                        options={[
                          { value: 'none', label: '不抹零（精确到分）' },
                          { value: 'drop_fen', label: '抹分（如 12.38 -> 12.30）' },
                          { value: 'drop_jiao', label: '抹角（如 12.88 -> 12.00）' },
                          { value: 'round_jiao', label: '四舍五入到角（如 12.35 -> 12.40）' },
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col span={12}>
                    <Form.Item
                      name="bizDayCutoff"
                      label="营业日跨天切换时间（如夜宵便利店设 02:00）"
                      rules={[{ pattern: /^([01]\d|2[0-3]):([0-5]\d)$/, message: '格式 HH:mm' }]}
                    >
                      <Input placeholder="00:00" />
                    </Form.Item>
                  </Col>
                </Row>

                <Row gutter={24}>
                  <Col span={8}>
                    <Form.Item name="pointsPerFen" label="消费多少分得 1 积分 (100=1元)">
                      <InputNumber min={1} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="pointsRedeemRate" label="多少积分抵扣 1 元">
                      <InputNumber min={1} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="refundMaxDays" label="允许按原单退货期限（天）">
                      <InputNumber min={0} max={365} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                </Row>

                <Row gutter={24}>
                  <Col span={8}>
                    <Form.Item name="autoLockMinutes" label="无操作自动锁屏分钟数（0=不自动锁）">
                      <InputNumber min={0} max={240} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="suspendWarnMinutes" label="挂单未结超时提醒（分钟）">
                      <InputNumber min={5} max={1440} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="posTheme" label="收银台默认主题配色">
                      <Radio.Group optionType="button" buttonStyle="solid">
                        <Radio.Button value="light">高对比浅色</Radio.Button>
                        <Radio.Button value="dark">护眼深色</Radio.Button>
                      </Radio.Group>
                    </Form.Item>
                  </Col>
                </Row>

                <Row gutter={24}>
                  <Col span={6}>
                    <Form.Item name="allowNegativeStock" label="允许负库存销售" valuePropName="checked">
                      <Switch checkedChildren="允许" unCheckedChildren="禁止" />
                    </Form.Item>
                  </Col>
                  <Col span={6}>
                    <Form.Item name="mergeDuplicateScan" label="重复扫码合并行" valuePropName="checked">
                      <Switch checkedChildren="数量+1" unCheckedChildren="新增行" />
                    </Form.Item>
                  </Col>
                  <Col span={6}>
                    <Form.Item name="requireAuthOnDeleteLine" label="删行需店长授权" valuePropName="checked">
                      <Switch checkedChildren="需授权" unCheckedChildren="免授权" />
                    </Form.Item>
                  </Col>
                  <Col span={6}>
                    <Form.Item name="enableSound" label="扫码与警告提示音" valuePropName="checked">
                      <Switch checkedChildren="开启" unCheckedChildren="静音" />
                    </Form.Item>
                  </Col>
                </Row>

                {canBusiness && (
                  <Button type="primary" icon={<SaveOutlined />} onClick={handleSaveBusiness}>
                    保存业务参数
                  </Button>
                )}
              </Form>
            ),
          },
          {
            key: 'printer',
            label: '打印机与钱箱硬件',
            children: (
              <Form
                form={printerForm}
                layout="vertical"
                disabled={!canHardware}
                style={{ maxWidth: 680 }}
              >
                <Row gutter={16}>
                  <Col span={14}>
                    <Form.Item name="connectionType" label="小票打印机驱动模式">
                      <Select
                        options={[
                          { value: 'simulator', label: '硬件模拟模式（输出预览窗口与文本文件）' },
                          { value: 'windows_raw', label: 'Windows 打印队列 RAW 模式 (USB 热敏推荐)' },
                          { value: 'windows_driver', label: 'Windows 驱动图形打印兜底' },
                          { value: 'network', label: '以太网口直连 (TCP 9100)' },
                          { value: 'serial', label: 'RS232 串口连接' },
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col span={10}>
                    <Form.Item name="paperWidth" label="小票纸张宽度">
                      <Radio.Group optionType="button" buttonStyle="solid">
                        <Radio.Button value={80}>80mm (48列)</Radio.Button>
                        <Radio.Button value={58}>58mm (32列)</Radio.Button>
                      </Radio.Group>
                    </Form.Item>
                  </Col>
                </Row>

                <Form.Item name="target" label="目标打印机名称 / 网口 IP / 串口号">
                  <Select
                    mode="tags"
                    maxCount={1}
                    placeholder="可选择本机打印机或直接输入 IP"
                    options={systemPrinters.map((p) => ({ value: p, label: p }))}
                    onChange={(arr) => printerForm.setFieldValue('target', arr[0] ?? '')}
                  />
                </Form.Item>

                <Row gutter={16}>
                  <Col span={8}>
                    <Form.Item name="port" label="网口端口">
                      <InputNumber min={1} max={65535} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="baudRate" label="串口波特率">
                      <Select
                        options={[9600, 19200, 38400, 115200].map((b) => ({
                          value: b,
                          label: String(b),
                        }))}
                      />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="copies" label="结账打印份数">
                      <InputNumber min={0} max={5} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                </Row>

                <Row gutter={16}>
                  <Col span={8}>
                    <Form.Item name="autoPrint" label="结账自动打印" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="openDrawerOnCash" label="现金支付自动弹钱箱" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                  </Col>
                  <Col span={8}>
                    <Form.Item name="drawerPulseText" label="钱箱脉冲指令 (ESC p)">
                      <Input placeholder="27,112,0,25,250" />
                    </Form.Item>
                  </Col>
                </Row>

                <Space>
                  {canHardware && (
                    <Button type="primary" icon={<SaveOutlined />} onClick={handleSavePrinter}>
                      保存硬件设置
                    </Button>
                  )}
                  <Button icon={<PrinterOutlined />} disabled={false} onClick={handleTestPrint}>
                    打印测试小票
                  </Button>
                </Space>
              </Form>
            ),
          },
          {
            key: 'hotkeys',
            label: '快捷键自定义',
            children: (
              <Form form={hotkeyForm} layout="vertical" disabled={!canHotkey} style={{ maxWidth: 760 }}>
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message="支持自定义 F1~F12 或 Ctrl+字母 组合键，保存后收银前台立即生效。"
                />
                <Row gutter={16}>
                  {(Object.keys(HOTKEY_LABELS) as HotkeyAction[]).map((actionKey) => (
                    <Col span={8} key={actionKey}>
                      <Form.Item
                        name={actionKey}
                        label={HOTKEY_LABELS[actionKey]}
                        rules={[{ required: true, message: '不能为空' }]}
                      >
                        <Input />
                      </Form.Item>
                    </Col>
                  ))}
                </Row>
                {canHotkey && (
                  <Space>
                    <Button type="primary" icon={<SaveOutlined />} onClick={handleSaveHotkeys}>
                      保存快捷键配置
                    </Button>
                    <Button onClick={() => hotkeyForm.setFieldsValue(DEFAULT_HOTKEY_SETTINGS)}>
                      恢复默认快捷键
                    </Button>
                  </Space>
                )}
              </Form>
            ),
          },
          {
            key: 'about',
            label: '数据管理与关于',
            children: (
              <div style={{ maxWidth: 760 }}>
                <Descriptions title="系统运行环境诊断" bordered column={1} size="middle">
                  <Descriptions.Item label="软件版本">智慧收银 本地单机版 v{appVersion}</Descriptions.Item>
                  <Descriptions.Item label="SQLite 数据库文件">
                    <span className="selectable-text">{dbPath}</span>
                  </Descriptions.Item>
                  <Descriptions.Item label="运行日志文件路径">
                    <span className="selectable-text">{logPath}</span>
                  </Descriptions.Item>
                  <Descriptions.Item label="数据库完整性自检 (PRAGMA integrity_check)">
                    {integrityOk ? (
                      <Tag icon={<CheckCircleOutlined />} color="success">
                        自检通过 (WAL 事务保护已开启)
                      </Tag>
                    ) : (
                      <Tag color="error">发现异常，请尽快执行备份恢复</Tag>
                    )}
                  </Descriptions.Item>
                </Descriptions>

                {hasDemoData && canClearDemo && (
                  <Card
                    size="small"
                    title="清理开箱演示数据"
                    style={{ marginTop: 20, borderColor: '#fca5a5' }}
                  >
                    <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
                      当前系统中包含首次向导生成的 50 个演示商品与 10 位演示会员。正式营业前可点击下方按钮一键清除。
                    </Typography.Paragraph>
                    <Button
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => setClearDemoModal(true)}
                    >
                      一键清除演示数据
                    </Button>
                  </Card>
                )}
              </div>
            ),
          },
        ]}
      />

      <Modal
        open={Boolean(previewText)}
        title="联机测试小票输出"
        onCancel={() => setPreviewText(null)}
        footer={<Button type="primary" onClick={() => setPreviewText(null)}>关闭</Button>}
      >
        <pre className="receipt-preview-box">{previewText}</pre>
      </Modal>

      <Modal
        open={clearDemoModal}
        title="二次确认：一键清除演示数据"
        okText="确认清除"
        okButtonProps={{ danger: true }}
        onOk={handleClearDemo}
        onCancel={() => setClearDemoModal(false)}
      >
        <Alert
          type="warning"
          showIcon
          message="该操作将下架并清理初始化时生成的演示商品、分类、供应商与演示会员。请在下方输入框输入「确认清除演示数据」以继续："
          style={{ marginBottom: 12 }}
        />
        <Input
          size="large"
          value={confirmClearText}
          onChange={(e) => setConfirmClearText(e.target.value)}
          placeholder="请输入：确认清除演示数据"
        />
      </Modal>
    </Card>
  );
};
