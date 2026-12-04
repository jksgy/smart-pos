/**
 * 首次运行初始化向导页面（见需求第 4 节）
 * 步骤：1. 店铺与终端信息 -> 2. 超级管理员账号 -> 3. 小票打印机与演示数据
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Form,
  Input,
  Radio,
  Row,
  Select,
  Space,
  Steps,
  Typography,
  message,
} from 'antd';
import { ShopOutlined, UserAddOutlined, PrinterOutlined, RocketOutlined } from '@ant-design/icons';
import type { SetupInitInput } from '@shared/validation/schemas';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useAppStore } from '../../stores/app-store';

export const SetupWizardPage: React.FC = () => {
  const applySession = useAppStore((s) => s.applySession);
  const loadBootstrap = useAppStore((s) => s.loadBootstrap);

  const [step, setStep] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [systemPrinters, setSystemPrinters] = useState<string[]>([]);
  const [form] = Form.useForm<SetupInitInput & { confirmPassword: string }>();

  useEffect(() => {
    invokeIpc('system:listPrinters').then((res) => {
      if (res.ok) setSystemPrinters(res.data);
    });
  }, []);

  const stepFieldGroups: Array<Array<keyof (SetupInitInput & { confirmPassword: string })>> = [
    ['storeName', 'storeShortName', 'storePhone', 'storeAddress', 'terminalCode', 'terminalName'],
    ['adminCode', 'adminName', 'adminPhone', 'adminPassword', 'confirmPassword'],
    ['printerConnectionType', 'printerPaperWidth', 'printerTarget', 'receiptFooter', 'generateDemoData'],
  ];

  const handleNext = async (): Promise<void> => {
    try {
      await form.validateFields(stepFieldGroups[step]);
      setStep((s) => s + 1);
    } catch {
      // 校验未通过停留当前步骤
    }
  };

  const handleFinish = async (): Promise<void> => {
    try {
      const values = await form.validateFields();
      setSubmitting(true);
      const { confirmPassword: _ignore, ...payload } = values;
      const res = await invokeIpc('setup:initialize', payload);
      setSubmitting(false);

      if (!res.ok) {
        showAppError(res.error);
        return;
      }

      message.success('初始化完成，欢迎使用智慧收银系统！');
      applySession(res.data);
      await loadBootstrap();
    } catch {
      setSubmitting(false);
    }
  };

  const connectionType = Form.useWatch('printerConnectionType', form);

  return (
    <div
      style={{
        height: '100vh',
        background: 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        overflowY: 'auto',
      }}
    >
      <Card
        style={{ width: 760, maxWidth: '100%', borderRadius: 12, boxShadow: '0 20px 50px rgba(0,0,0,0.35)' }}
        styles={{ body: { padding: '28px 36px' } }}
      >
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            智慧收银 · 首次运行初始化向导
          </Typography.Title>
          <Typography.Text type="secondary">
            100% 本地离线运行 · 数据存储在本机安全数据库 · 1 分钟快速开店
          </Typography.Text>
        </div>

        <Steps
          current={step}
          style={{ marginBottom: 28 }}
          items={[
            { title: '店铺与收银机', icon: <ShopOutlined /> },
            { title: '超级管理员', icon: <UserAddOutlined /> },
            { title: '打印机与数据', icon: <PrinterOutlined /> },
          ]}
        />

        <Form
          form={form}
          layout="vertical"
          initialValues={{
            storeName: '好邻居便利店（总店）',
            storeShortName: '好邻居便利店',
            storePhone: '010-88886666',
            storeAddress: '幸福路 88 号一层',
            terminalCode: '01',
            terminalName: '1号收银台',
            adminCode: '1001',
            adminName: '张店主',
            adminPhone: '',
            printerConnectionType: 'simulator',
            printerPaperWidth: 80,
            printerTarget: '模拟热敏打印机 (80mm)',
            receiptFooter: '谢谢惠顾！请当面点清商品与找零，凭小票7日内退换。',
            generateDemoData: true,
          }}
        >
          {/* 第 1 步 */}
          <div style={{ display: step === 0 ? 'block' : 'none' }}>
            <Row gutter={16}>
              <Col span={14}>
                <Form.Item
                  name="storeName"
                  label="店铺全称（打印在小票抬头）"
                  rules={[{ required: true, message: '请输入店铺名称' }]}
                >
                  <Input size="large" placeholder="例如：好邻居便利店" />
                </Form.Item>
              </Col>
              <Col span={10}>
                <Form.Item name="storeShortName" label="店铺简称">
                  <Input size="large" placeholder="选填" />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={16}>
              <Col span={10}>
                <Form.Item name="storePhone" label="门店联系电话">
                  <Input size="large" placeholder="印在小票底部方便顾客联系" />
                </Form.Item>
              </Col>
              <Col span={14}>
                <Form.Item name="storeAddress" label="门店地址">
                  <Input size="large" placeholder="门店详细经营地址" />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={16}>
              <Col span={10}>
                <Form.Item
                  name="terminalCode"
                  label="本台收银机编号（2位字符，作为订单号前缀）"
                  rules={[
                    { required: true, message: '请输入 2 位编号' },
                    { pattern: /^[A-Za-z0-9]{2}$/, message: '必须为 2 位数字或字母，如 01' },
                  ]}
                >
                  <Input size="large" maxLength={2} placeholder="01" />
                </Form.Item>
              </Col>
              <Col span={14}>
                <Form.Item
                  name="terminalName"
                  label="收银机名称"
                  rules={[{ required: true, message: '请输入收银机名称' }]}
                >
                  <Input size="large" placeholder="例如：1号主收银机" />
                </Form.Item>
              </Col>
            </Row>
          </div>

          {/* 第 2 步 */}
          <div style={{ display: step === 1 ? 'block' : 'none' }}>
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 18 }}
              message="超级管理员（店主）拥有最高权限，请妥善牢记工号与登录密码。"
            />
            <Row gutter={16}>
              <Col span={8}>
                <Form.Item
                  name="adminCode"
                  label="店主登录工号"
                  rules={[
                    { required: true, message: '请输入工号' },
                    { min: 2, message: '工号至少 2 位' },
                  ]}
                >
                  <Input size="large" placeholder="1001" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item
                  name="adminName"
                  label="店主姓名"
                  rules={[{ required: true, message: '请输入姓名' }]}
                >
                  <Input size="large" placeholder="张店主" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="adminPhone" label="店主手机号（选填）">
                  <Input size="large" placeholder="选填" />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={16}>
              <Col span={12}>
                <Form.Item
                  name="adminPassword"
                  label="设置登录密码（至少 4 位）"
                  rules={[
                    { required: true, message: '请设置密码' },
                    { min: 4, message: '密码至少 4 位' },
                  ]}
                >
                  <Input.Password size="large" placeholder="请输入登录密码" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="confirmPassword"
                  label="确认登录密码"
                  dependencies={['adminPassword']}
                  rules={[
                    { required: true, message: '请再次输入密码' },
                    ({ getFieldValue }) => ({
                      validator(_, value) {
                        if (!value || getFieldValue('adminPassword') === value) {
                          return Promise.resolve();
                        }
                        return Promise.reject(new Error('两次输入的密码不一致'));
                      },
                    }),
                  ]}
                >
                  <Input.Password size="large" placeholder="再次输入登录密码" />
                </Form.Item>
              </Col>
            </Row>
          </div>

          {/* 第 3 步 */}
          <div style={{ display: step === 2 ? 'block' : 'none' }}>
            <Row gutter={16}>
              <Col span={14}>
                <Form.Item name="printerConnectionType" label="小票打印机连接方式">
                  <Select
                    size="large"
                    options={[
                      { value: 'simulator', label: '硬件模拟模式（无打印机电脑推荐，生成预览小票）' },
                      { value: 'windows_raw', label: 'USB / Windows 驱动队列 RAW 直打 (ESC/POS)' },
                      { value: 'windows_driver', label: 'Windows 通用图形驱动打印' },
                      { value: 'network', label: '网口打印机（TCP 9100 端口）' },
                      { value: 'serial', label: '串口打印机（COM 口）' },
                    ]}
                  />
                </Form.Item>
              </Col>
              <Col span={10}>
                <Form.Item name="printerPaperWidth" label="热敏小票纸宽">
                  <Radio.Group size="large" optionType="button" buttonStyle="solid">
                    <Radio.Button value={80}>80mm（48字符）</Radio.Button>
                    <Radio.Button value={58}>58mm（32字符）</Radio.Button>
                  </Radio.Group>
                </Form.Item>
              </Col>
            </Row>

            {connectionType === 'windows_raw' || connectionType === 'windows_driver' ? (
              <Form.Item name="printerTarget" label="选择已安装的 Windows 打印机">
                <Select
                  size="large"
                  showSearch
                  placeholder="请选择打印机（若暂未连接可稍后在设置中配置）"
                  options={systemPrinters.map((p) => ({ value: p, label: p }))}
                />
              </Form.Item>
            ) : (
              <Form.Item name="printerTarget" label="打印机标识 / IP 地址 / 串口号">
                <Input size="large" placeholder="模拟模式保持默认即可；网口填如 192.168.1.200" />
              </Form.Item>
            )}

            <Form.Item name="receiptFooter" label="小票底部说明文字">
              <Input size="large" />
            </Form.Item>

            <Form.Item name="generateDemoData" valuePropName="checked">
              <Checkbox>
                <strong>同时导入开箱演示数据</strong>
                （含 50 个便利店商品、10 位会员，以及演示账号：店长 1002 / 收银员 1003 / 库管 1004，初始密码均为{' '}
                <code>123456</code>；后续可在系统设置中一键清除）
              </Checkbox>
            </Form.Item>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 20 }}>
            <div>
              {step > 0 && (
                <Button size="large" onClick={() => setStep((s) => s - 1)}>
                  上一步
                </Button>
              )}
            </div>
            <Space>
              {step < 2 ? (
                <Button type="primary" size="large" onClick={handleNext} style={{ minWidth: 130 }}>
                  下一步
                </Button>
              ) : (
                <Button
                  type="primary"
                  size="large"
                  icon={<RocketOutlined />}
                  loading={submitting}
                  onClick={handleFinish}
                  style={{ minWidth: 180, background: '#16a34a' }}
                >
                  完成初始化并进入系统
                </Button>
              )}
            </Space>
          </div>
        </Form>
      </Card>
    </div>
  );
};
