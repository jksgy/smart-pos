/**
 * 第 9 阶段：系统设置 — 自动加密热备份、五步零风险一键恢复、日志清理、开机自启与高危数据初始化子面板
 */

import React, { useCallback, useEffect, useState } from 'react';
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
  Row,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckCircleOutlined,
  CloudDownloadOutlined,
  DeleteOutlined,
  FolderOpenOutlined,
  LockOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import type {
  BackupPolicyConfig,
  BackupRecordDTO,
  BackupTriggerType,
} from '@shared/types/backup-hardware';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useHasPermission } from '../../../components/PermissionGuard';
import { useAppStore } from '../../../stores/app-store';

const TRIGGER_LABELS: Record<BackupTriggerType, { text: string; color: string }> = {
  manual: { text: '手动立即备份', color: 'blue' },
  schedule: { text: '每日定时备份', color: 'cyan' },
  settlement: { text: '营业日结自动备份', color: 'green' },
  shutdown: { text: '退出软件自动备份', color: 'geekblue' },
  pre_restore: { text: '恢复前自动保护快照', color: 'gold' },
  pre_init: { text: '初始化前强制保护备份', color: 'volcano' },
};

function formatFileSize(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = Math.round(bytes / 1024);
  if (kb < 1024) return `${kb} KB`;
  const mbTimes10 = Math.round((bytes * 10) / (1024 * 1024));
  return `${Math.floor(mbTimes10 / 10)}.${mbTimes10 % 10} MB`;
}

interface PolicyFormValues {
  primaryDir: string;
  secondaryDir: string;
  dailyAutoEnabled: boolean;
  dailyAutoTime: string;
  backupOnSettlement: boolean;
  backupOnShutdown: boolean;
  retainCount: number;
  compress: boolean;
  encrypt: boolean;
  newPassword?: string;
}

export const BackupAndDataTab: React.FC = () => {
  const session = useAppStore((s) => s.session);
  const appVersion = useAppStore((s) => s.appVersion);
  const dbPath = useAppStore((s) => s.dbPath);
  const logPath = useAppStore((s) => s.logPath);
  const integrityOk = useAppStore((s) => s.integrityOk);
  const hasDemoData = useAppStore((s) => s.hasDemoData);
  const setHasDemoData = useAppStore((s) => s.setHasDemoData);
  const loadBootstrap = useAppStore((s) => s.loadBootstrap);

  const canCreateBackup = useHasPermission('system.backup.create');
  const canRestoreBackup = useHasPermission('system.backup.restore');
  const canBusiness = useHasPermission('setting.business.manage');
  const canClearDemo = useHasPermission('system.demo.clear');
  const isOwner = Boolean(session?.isOwner);

  const [policyForm] = Form.useForm<PolicyFormValues>();
  const [policy, setPolicy] = useState<BackupPolicyConfig | null>(null);
  const [records, setRecords] = useState<BackupRecordDTO[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [autoLaunch, setAutoLaunch] = useState(false);

  // 校验与一键恢复弹窗状态
  const [restoreTarget, setRestoreTarget] = useState<{
    backupId?: number;
    filePath: string;
    encryptedHint: boolean;
  } | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [verifyInfo, setVerifyInfo] = useState<{
    encrypted: boolean;
    integrityCheck: string;
    orderCount: number;
    productCount: number;
  } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // 日志清理、清除演示数据、高危初始化状态
  const [keepLogDays, setKeepLogDays] = useState<number>(30);
  const [clearDemoModal, setClearDemoModal] = useState(false);
  const [confirmClearText, setConfirmClearText] = useState('');

  const [reinitModalOpen, setReinitModalOpen] = useState(false);
  const [reinitAdminPwd, setReinitAdminPwd] = useState('');
  const [reinitPhrase, setReinitPhrase] = useState('');
  const [reinitLoading, setReinitLoading] = useState(false);

  const reloadBackupData = useCallback(() => {
    setLoadingRecords(true);
    Promise.all([
      invokeIpc('backup:getPolicy'),
      invokeIpc('backup:listRecords'),
      invokeIpc('system:getAutoLaunch'),
    ]).then(([polRes, recRes, launchRes]) => {
      setLoadingRecords(false);
      if (polRes.ok) {
        setPolicy(polRes.data);
        policyForm.setFieldsValue({
          primaryDir: polRes.data.primaryDir,
          secondaryDir: polRes.data.secondaryDir,
          dailyAutoEnabled: polRes.data.dailyAutoEnabled,
          dailyAutoTime: polRes.data.dailyAutoTime,
          backupOnSettlement: polRes.data.backupOnSettlement,
          backupOnShutdown: polRes.data.backupOnShutdown,
          retainCount: polRes.data.retainCount,
          compress: polRes.data.compress,
          encrypt: polRes.data.encrypt,
          newPassword: '',
        });
      }
      if (recRes.ok) {
        setRecords(recRes.data);
      }
      if (launchRes.ok) {
        setAutoLaunch(launchRes.data.openAtLogin);
      }
    });
  }, [policyForm]);

  useEffect(() => {
    let active = true;
    Promise.all([
      invokeIpc('backup:getPolicy'),
      invokeIpc('backup:listRecords'),
      invokeIpc('system:getAutoLaunch'),
    ]).then(([polRes, recRes, launchRes]) => {
      if (!active) return;
      if (polRes.ok) {
        setPolicy(polRes.data);
        policyForm.setFieldsValue({
          primaryDir: polRes.data.primaryDir,
          secondaryDir: polRes.data.secondaryDir,
          dailyAutoEnabled: polRes.data.dailyAutoEnabled,
          dailyAutoTime: polRes.data.dailyAutoTime,
          backupOnSettlement: polRes.data.backupOnSettlement,
          backupOnShutdown: polRes.data.backupOnShutdown,
          retainCount: polRes.data.retainCount,
          compress: polRes.data.compress,
          encrypt: polRes.data.encrypt,
          newPassword: '',
        });
      }
      if (recRes.ok) {
        setRecords(recRes.data);
      }
      if (launchRes.ok) {
        setAutoLaunch(launchRes.data.openAtLogin);
      }
    });
    return () => {
      active = false;
    };
  }, [policyForm]);

  const handlePickDir = async (field: 'primaryDir' | 'secondaryDir', title: string): Promise<void> => {
    const res = await invokeIpc('backup:pickDirectory', { title });
    if (res.ok && res.data.dirPath) {
      policyForm.setFieldValue(field, res.data.dirPath);
    }
  };

  const handleSavePolicy = async (): Promise<void> => {
    const vals = await policyForm.validateFields();
    const res = await invokeIpc('backup:updatePolicy', {
      ...vals,
      secondaryDir: vals.secondaryDir ?? '',
      newPassword: vals.newPassword?.trim() || undefined,
    });
    if (!res.ok) return showAppError(res.error);
    setPolicy(res.data);
    policyForm.setFieldValue('newPassword', '');
    message.success('数据备份与加密策略已保存');
  };

  const handleManualBackup = async (): Promise<void> => {
    setCreatingBackup(true);
    const res = await invokeIpc('backup:createManual', {});
    setCreatingBackup(false);
    if (!res.ok) return showAppError(res.error);
    message.success(`在线热备份成功：${res.data.fileName} (${formatFileSize(res.data.fileSizeBytes)})`);
    reloadBackupData();
  };

  const handlePickExternalRestoreFile = async (): Promise<void> => {
    const res = await invokeIpc('backup:pickBackupFile');
    if (!res.ok) return showAppError(res.error);
    if (!res.data.filePath) return;
    setRestorePassword('');
    setVerifyInfo(null);
    setRestoreTarget({
      filePath: res.data.filePath,
      encryptedHint: res.data.filePath.toLowerCase().endsWith('.enc'),
    });
  };

  const handleVerifyCandidate = async (): Promise<void> => {
    if (!restoreTarget) return;
    setVerifying(true);
    const res = await invokeIpc('backup:verifyFile', {
      filePath: restoreTarget.filePath,
      password: restorePassword.trim() || undefined,
    });
    setVerifying(false);
    if (!res.ok) return showAppError(res.error);
    setVerifyInfo(res.data);
    message.success('备份文件解密与完整性校验通过！');
  };

  const handleExecuteRestore = async (): Promise<void> => {
    if (!restoreTarget) return;
    setRestoring(true);
    const res = await invokeIpc('backup:restore', {
      backupId: restoreTarget.backupId,
      filePath: restoreTarget.filePath,
      password: restorePassword.trim() || undefined,
    });
    setRestoring(false);
    if (!res.ok) return showAppError(res.error);

    setRestoreTarget(null);
    Modal.success({
      title: '数据库一键安全恢复完成',
      content: (
        <div>
          <p>完整性自检：<strong>{res.data.integrityCheck}</strong></p>
          <p>恢复商品档案：<strong>{res.data.restoredProductCount}</strong> 个 · 历史订单：<strong>{res.data.restoredOrderCount}</strong> 笔</p>
          <p style={{ fontSize: 12, color: '#64748b' }}>
            恢复前原数据库已自动保护备份至：{res.data.safetyPreBackupPath}
          </p>
          <p>点击确定后将返回登录页以加载恢复后的最新账套数据。</p>
        </div>
      ),
      onOk: () => {
        void loadBootstrap();
      },
    });
  };

  const handleToggleAutoLaunch = async (checked: boolean): Promise<void> => {
    const res = await invokeIpc('system:setAutoLaunch', { openAtLogin: checked });
    if (!res.ok) return showAppError(res.error);
    setAutoLaunch(res.data.openAtLogin);
    message.success(checked ? '已开启 Windows 开机自动启动收银系统' : '已关闭开机自启动');
  };

  const handleCleanLogs = async (): Promise<void> => {
    const res = await invokeIpc('system:cleanLogs', { keepDays: keepLogDays });
    if (!res.ok) return showAppError(res.error);
    message.success(
      `日志清理完成：共清理 ${res.data.deletedPrintLogs} 条旧打印日志、${res.data.deletedLoginLogs} 条旧登录记录（财务单据与审计日志永久保留）`,
    );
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

  const handleExecuteReinit = async (): Promise<void> => {
    if (reinitPhrase.trim() !== '确认清空') {
      message.warning('请准确输入“确认清空”四个字');
      return;
    }
    if (!reinitAdminPwd) {
      message.warning('请输入超级管理员（店主）登录密码');
      return;
    }
    setReinitLoading(true);
    const res = await invokeIpc('system:reinitData', {
      adminPassword: reinitAdminPwd,
      confirmPhrase: reinitPhrase.trim(),
    });
    setReinitLoading(false);
    if (!res.ok) return showAppError(res.error);

    setReinitModalOpen(false);
    Modal.success({
      title: '系统数据已安全重置为待初始化状态',
      content: `清空前已自动为您生成全量保护备份：${res.data.safetyBackupPath}。点击确定进入首次运行初始化向导。`,
      onOk: () => {
        void loadBootstrap();
      },
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 1. 自动热备份策略与 AES-256 加密配置 */}
      <Card
        size="small"
        title={
          <Space>
            <SafetyCertificateOutlined style={{ color: '#16a34a' }} />
            <span>SQLite 在线不锁库热备份策略 & AES-256 加密设置</span>
          </Space>
        }
      >
        <Form form={policyForm} layout="vertical" disabled={!canCreateBackup}>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="primaryDir"
                label="主备份目录（默认优先 D:\SmartPOS_Backups）"
                rules={[{ required: true, message: '主备份目录不能为空' }]}
              >
                <Input
                  addonAfter={
                    <Button
                      size="small"
                      type="text"
                      icon={<FolderOpenOutlined />}
                      onClick={() => void handlePickDir('primaryDir', '选择主备份存储目录')}
                    >
                      选择
                    </Button>
                  }
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="secondaryDir"
                label="第二镜像备份目录（推荐插入 U 盘 / 移动硬盘或局域网共享路径，双保险防硬盘损坏）"
              >
                <Input
                  placeholder="留空则仅保存在主备份目录"
                  allowClear
                  addonAfter={
                    <Button
                      size="small"
                      type="text"
                      icon={<FolderOpenOutlined />}
                      onClick={() => void handlePickDir('secondaryDir', '选择 U 盘或第二镜像备份目录')}
                    >
                      选择
                    </Button>
                  }
                />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={5}>
              <Form.Item name="dailyAutoEnabled" label="每日定时自动备份" valuePropName="checked">
                <Switch checkedChildren="开启" unCheckedChildren="关闭" />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item
                name="dailyAutoTime"
                label="每日定时时间 (HH:mm)"
                rules={[{ pattern: /^([01]\d|2[0-3]):([0-5]\d)$/, message: '格式如 23:30' }]}
              >
                <Input placeholder="23:30" />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item name="backupOnSettlement" label="每次营业日结后备份" valuePropName="checked">
                <Switch checkedChildren="开启" unCheckedChildren="关闭" />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item name="backupOnShutdown" label="退出软件时自动备份" valuePropName="checked">
                <Switch checkedChildren="开启" unCheckedChildren="关闭" />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="retainCount" label="保留最近份数">
                <InputNumber min={3} max={365} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16} align="bottom">
            <Col span={5}>
              <Form.Item name="compress" label="Gzip 高比压缩 (.gz)" valuePropName="checked">
                <Switch checkedChildren="开启压缩" unCheckedChildren="原始体积" />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item name="encrypt" label="AES-256-GCM 密码加密" valuePropName="checked">
                <Switch checkedChildren="加密开启" unCheckedChildren="不加密" />
              </Form.Item>
            </Col>
            <Col span={9}>
              <Form.Item
                name="newPassword"
                label={
                  <span>
                    备份加密口令{' '}
                    {policy?.hasPassword && <Tag color="success">已设置口令（留空保持原口令不变）</Tag>}
                  </span>
                }
              >
                <Input.Password
                  prefix={<LockOutlined />}
                  placeholder={
                    policy?.hasPassword ? '留空沿用已保存的加密口令，输入则更新口令' : '开启 AES-256 加密时请设置至少 4 位口令'
                  }
                />
              </Form.Item>
            </Col>
            <Col span={5} style={{ paddingBottom: 24 }}>
              {canCreateBackup && (
                <Button type="primary" icon={<SaveOutlined />} block onClick={() => void handleSavePolicy()}>
                  保存备份策略
                </Button>
              )}
            </Col>
          </Row>
        </Form>
      </Card>

      {/* 2. 立即备份、外部文件恢复与历史备份记录表 */}
      <Card
        size="small"
        title="历史备份档案与五步零风险一键恢复"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} loading={loadingRecords} onClick={reloadBackupData}>
              刷新列表
            </Button>
            {canRestoreBackup && (
              <Button icon={<FolderOpenOutlined />} onClick={() => void handlePickExternalRestoreFile()}>
                从外部备份文件恢复...
              </Button>
            )}
            {canCreateBackup && (
              <Button
                type="primary"
                icon={<CloudDownloadOutlined />}
                loading={creatingBackup}
                onClick={() => void handleManualBackup()}
              >
                立即执行在线热备份
              </Button>
            )}
          </Space>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={loadingRecords}
          dataSource={records}
          pagination={{ pageSize: 8 }}
          columns={[
            {
              title: '备份时间',
              dataIndex: 'createdAt',
              width: 165,
              render: (v: number) => formatDateTime(v),
            },
            {
              title: '备份文件名',
              dataIndex: 'fileName',
              ellipsis: true,
              render: (v: string, r) => (
                <span title={r.filePath} style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}>
                  {v || '-'}
                </span>
              ),
            },
            {
              title: '触发时机',
              dataIndex: 'trigger',
              width: 145,
              render: (t: BackupTriggerType) => {
                const meta = TRIGGER_LABELS[t] ?? { text: t, color: 'default' };
                return <Tag color={meta.color}>{meta.text}</Tag>;
              },
            },
            {
              title: '安全属性',
              key: 'flags',
              width: 155,
              render: (_, r) => (
                <Space size={4}>
                  {r.compressed && <Tag color="geekblue">Gzip</Tag>}
                  {r.encrypted ? <Tag color="purple">AES-256</Tag> : <Tag>未加密</Tag>}
                </Space>
              ),
            },
            {
              title: '大小',
              dataIndex: 'fileSizeBytes',
              width: 90,
              align: 'right',
              render: (v: number) => formatFileSize(v),
            },
            {
              title: 'SHA-256 指纹',
              dataIndex: 'sha256',
              width: 115,
              render: (v: string) =>
                v ? (
                  <span style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} title={v}>
                    {v.slice(0, 10)}...
                  </span>
                ) : (
                  '-'
                ),
            },
            {
              title: '状态',
              key: 'status',
              width: 95,
              render: (_, r) =>
                r.status !== 'success' ? (
                  <Tag color="error" title={r.error ?? ''}>
                    失败
                  </Tag>
                ) : r.fileExists ? (
                  <Tag color="success">文件完好</Tag>
                ) : (
                  <Tag color="default">已轮转清理</Tag>
                ),
            },
            {
              title: '操作',
              key: 'action',
              width: 130,
              render: (_, r) =>
                canRestoreBackup && r.status === 'success' && r.fileExists ? (
                  <Button
                    size="small"
                    type="link"
                    icon={<RollbackOutlined />}
                    onClick={() => {
                      setRestorePassword('');
                      setVerifyInfo(null);
                      setRestoreTarget({
                        backupId: r.id,
                        filePath: r.filePath,
                        encryptedHint: r.encrypted,
                      });
                    }}
                  >
                    校验并恢复
                  </Button>
                ) : null,
            },
          ]}
        />
      </Card>

      {/* 3. 系统运行环境诊断、开机自启动、非业务日志清理与高危初始化 */}
      <Row gutter={18}>
        <Col span={13}>
          <Card size="small" title="系统运行环境诊断与开机自启">
            <Descriptions bordered column={1} size="small">
              <Descriptions.Item label="软件版本">
                智慧收银 · 本地单机版 v{appVersion}
              </Descriptions.Item>
              <Descriptions.Item label="Windows 开机自启动">
                <Space>
                  <Switch
                    disabled={!canBusiness}
                    checked={autoLaunch}
                    onChange={(v) => void handleToggleAutoLaunch(v)}
                    checkedChildren="开机自动启动"
                    unCheckedChildren="手动启动"
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    收银专机推荐开启开机自动进入收银系统
                  </Typography.Text>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="SQLite 数据库路径">
                <span className="selectable-text" style={{ fontSize: 12 }}>
                  {dbPath}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label="运行日志文件路径">
                <span className="selectable-text" style={{ fontSize: 12 }}>
                  {logPath}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label="数据库完整性自检">
                {integrityOk ? (
                  <Tag icon={<CheckCircleOutlined />} color="success">
                    PRAGMA integrity_check = ok (WAL 实时防断电保护中)
                  </Tag>
                ) : (
                  <Tag color="error">发现异常，请立即从上方备份记录一键恢复</Tag>
                )}
              </Descriptions.Item>
            </Descriptions>
          </Card>
        </Col>

        <Col span={11}>
          <Card size="small" title="系统维护、日志瘦身与数据重置">
            <div style={{ marginBottom: 16 }}>
              <Typography.Text strong>非业务运行日志定期清理</Typography.Text>
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
                仅清理超期的历史小票打印日志与登录流水，<strong>绝不删除</strong>任何销售单据、库存流水或审计记录。
              </Typography.Paragraph>
              <Space>
                <span>保留最近</span>
                <InputNumber
                  min={1}
                  max={365}
                  value={keepLogDays}
                  onChange={(v) => setKeepLogDays(v ?? 30)}
                  style={{ width: 78 }}
                />
                <span>天</span>
                <Button disabled={!canBusiness} onClick={() => void handleCleanLogs()}>
                  清理旧运行日志
                </Button>
              </Space>
            </div>

            {hasDemoData && canClearDemo && (
              <div style={{ marginBottom: 16, paddingTop: 12, borderTop: '1px solid #f1f5f9' }}>
                <Typography.Text strong>清理开箱演示商品与演示会员</Typography.Text>
                <div style={{ marginTop: 8 }}>
                  <Button danger icon={<DeleteOutlined />} onClick={() => setClearDemoModal(true)}>
                    一键清除演示数据
                  </Button>
                </div>
              </div>
            )}

            {isOwner && (
              <div style={{ paddingTop: 12, borderTop: '1px solid #fee2e2' }}>
                <Typography.Text strong type="danger">
                  <WarningOutlined /> 高危操作：系统数据全量初始化（仅限店主）
                </Typography.Text>
                <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
                  清空前系统将强制为您自动备份当前数据库，随后重置回首次安装向导状态。
                </Typography.Paragraph>
                <Button
                  danger
                  type="primary"
                  onClick={() => {
                    setReinitAdminPwd('');
                    setReinitPhrase('');
                    setReinitModalOpen(true);
                  }}
                >
                  系统数据初始化...
                </Button>
              </div>
            )}
          </Card>
        </Col>
      </Row>

      {/* 五步零风险一键恢复校验确认弹窗 */}
      <Modal
        open={Boolean(restoreTarget)}
        title="五步零风险一键数据恢复"
        width={560}
        onCancel={() => setRestoreTarget(null)}
        footer={
          <Space>
            <Button onClick={() => setRestoreTarget(null)}>取消</Button>
            <Button loading={verifying} onClick={() => void handleVerifyCandidate()}>
              1. 只读校验备份完整性
            </Button>
            <Button
              type="primary"
              danger
              loading={restoring}
              onClick={() => void handleExecuteRestore()}
            >
              2. 确认一键恢复（自动先备份当前库）
            </Button>
          </Space>
        }
      >
        {restoreTarget && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Alert
              type="info"
              showIcon
              message="安全保障机制：恢复前系统会先对备份文件做只读 PRAGMA integrity_check 校验，并自动将当前正在使用的数据库热备份一份（pre_restore），任何密码错误或文件损坏都不会破坏现有数据。"
            />
            <div>
              <Typography.Text type="secondary">目标备份文件：</Typography.Text>
              <div
                style={{
                  fontFamily: 'Consolas, monospace',
                  fontSize: 12,
                  background: '#f8fafc',
                  padding: '6px 10px',
                  borderRadius: 6,
                  wordBreak: 'break-all',
                }}
              >
                {restoreTarget.filePath}
              </div>
            </div>

            <div>
              <Typography.Text strong>
                备份解密密码 {restoreTarget.encryptedHint ? '（该备份已开启 AES-256 加密）' : '（未加密备份可留空）'}：
              </Typography.Text>
              <Input.Password
                style={{ marginTop: 6 }}
                placeholder="若使用本机当前保存的备份口令可留空，跨机恢复请输入加密口令"
                value={restorePassword}
                onChange={(e) => setRestorePassword(e.target.value)}
              />
            </div>

            {verifyInfo && (
              <Alert
                type="success"
                showIcon
                message={`只读校验通过（integrity_check = ${verifyInfo.integrityCheck}）`}
                description={`备份内含有效商品 ${verifyInfo.productCount} 种、历史销售订单 ${verifyInfo.orderCount} 笔，可以放心执行恢复！`}
              />
            )}
          </div>
        )}
      </Modal>

      {/* 清除演示数据弹窗 */}
      <Modal
        open={clearDemoModal}
        title="二次确认：一键清除演示数据"
        okText="确认清除"
        okButtonProps={{ danger: true }}
        onOk={() => void handleClearDemo()}
        onCancel={() => setClearDemoModal(false)}
      >
        <Alert
          type="warning"
          showIcon
          message="请在下方输入框输入「确认清除演示数据」以继续："
          style={{ marginBottom: 12 }}
        />
        <Input
          size="large"
          value={confirmClearText}
          onChange={(e) => setConfirmClearText(e.target.value)}
          placeholder="请输入：确认清除演示数据"
        />
      </Modal>

      {/* 店主三重验证数据初始化弹窗 */}
      <Modal
        open={reinitModalOpen}
        title="高危确认：系统数据全量初始化（三重安全验证）"
        okText="强制备份当前库并确认清空"
        okButtonProps={{ danger: true, loading: reinitLoading }}
        onOk={() => void handleExecuteReinit()}
        onCancel={() => setReinitModalOpen(false)}
      >
        <Alert
          type="error"
          showIcon
          message="警告：此操作将清空当前所有商品、会员、库存及销售订单并回到首次安装向导！系统会在清空前自动生成一份完整备份以防误操作。"
          style={{ marginBottom: 14 }}
        />
        <div style={{ marginBottom: 12 }}>
          <Typography.Text strong>1. 验证超级管理员（店主）登录密码：</Typography.Text>
          <Input.Password
            size="large"
            style={{ marginTop: 6 }}
            value={reinitAdminPwd}
            onChange={(e) => setReinitAdminPwd(e.target.value)}
            placeholder="请输入当前店主账号登录密码"
          />
        </div>
        <div>
          <Typography.Text strong>2. 请手动输入「确认清空」四个字：</Typography.Text>
          <Input
            size="large"
            style={{ marginTop: 6 }}
            value={reinitPhrase}
            onChange={(e) => setReinitPhrase(e.target.value)}
            placeholder="请输入：确认清空"
          />
        </div>
      </Modal>
    </div>
  );
};
