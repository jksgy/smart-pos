/**
 * 第 10 阶段：系统设置 — 局域网一主多副多收银机协同配置、UDP 自动发现、设备接入审批与离线队列监控面板
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Radio,
  Row,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  ApiOutlined,
  CheckCircleOutlined,
  CloudSyncOutlined,
  CloudUploadOutlined,
  CopyOutlined,
  KeyOutlined,
  ReloadOutlined,
  SaveOutlined,
  StopOutlined,
  WifiOutlined,
} from '@ant-design/icons';
import { fenToYuanString } from '@shared/money';
import type { TerminalMode } from '@shared/types/domain';
import type {
  DiscoveredLanHostDTO,
  LanClientConnectionState,
  LanRuntimeStatusDTO,
} from '@shared/types/lan';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../../api/ipc-client';
import { useHasPermission } from '../../../components/PermissionGuard';
import { useAppStore } from '../../../stores/app-store';

const CLIENT_STATE_META: Record<
  LanClientConnectionState,
  { label: string; color: string; alertType: 'success' | 'info' | 'warning' | 'error' }
> = {
  disabled: { label: '未启用副机模式', color: 'default', alertType: 'info' },
  unconfigured: { label: '待配置主机连接参数', color: 'default', alertType: 'info' },
  pending_approval: { label: '已连主机 · 等待主机店长批准接入', color: 'processing', alertType: 'info' },
  rejected: { label: '接入被拒绝 / 密钥不匹配', color: 'error', alertType: 'error' },
  online: { label: '已连主机 · 实时同步在线', color: 'success', alertType: 'success' },
  offline_degraded: { label: '主机断开 · 临时离线收银模式', color: 'warning', alertType: 'warning' },
};

export const LanMultiPosTab: React.FC = () => {
  const canTerminal = useHasPermission('setting.terminal.manage');
  const updateTerminalState = useAppStore((s) => s.updateTerminalState);

  const [status, setStatus] = useState<LanRuntimeStatusDTO | null>(null);
  const [loading, setLoading] = useState(false);

  const [modeForm] = Form.useForm<{
    mode: TerminalMode;
    terminalCode: string;
    terminalName: string;
  }>();
  const [hostForm] = Form.useForm<{
    httpPort: number;
    udpDiscoveryPort: number;
    sharedSecret: string;
    allowClientAdmin: boolean;
  }>();
  const [clientForm] = Form.useForm<{
    hostIp: string;
    hostPort: number;
    udpDiscoveryPort: number;
    sharedSecret: string;
    clientCode: string;
    clientName: string;
    syncIntervalSec: number;
  }>();

  const [switchingMode, setSwitchingMode] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoveredHosts, setDiscoveredHosts] = useState<DiscoveredLanHostDTO[]>([]);
  const [connectingClient, setConnectingClient] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [flushingNow, setFlushingNow] = useState(false);

  const applyStatusToForms = useCallback(
    (st: LanRuntimeStatusDTO) => {
      setStatus(st);
      modeForm.setFieldsValue({
        mode: st.mode,
        terminalCode: st.terminalCode,
        terminalName: st.terminalName,
      });
      hostForm.setFieldsValue(st.hostConfig);
      clientForm.setFieldsValue({
        hostIp: st.clientConfig.hostIp,
        hostPort: st.clientConfig.hostPort,
        udpDiscoveryPort: st.clientConfig.udpDiscoveryPort,
        sharedSecret: st.clientConfig.sharedSecret,
        clientCode: st.clientConfig.clientCode,
        clientName: st.clientConfig.clientName,
        syncIntervalSec: st.clientConfig.syncIntervalSec,
      });
    },
    [modeForm, hostForm, clientForm],
  );

  const reloadStatus = useCallback(() => {
    setLoading(true);
    invokeIpc('lan:getStatus').then((res) => {
      setLoading(false);
      if (res.ok) {
        applyStatusToForms(res.data);
      }
    });
  }, [applyStatusToForms]);

  useEffect(() => {
    let active = true;
    invokeIpc('lan:getStatus').then((res) => {
      if (!active || !res.ok) return;
      applyStatusToForms(res.data);
    });

    const timer = setInterval(() => {
      invokeIpc('lan:getStatus').then((res) => {
        if (!active || !res.ok) return;
        setStatus(res.data);
      });
    }, 5000);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [applyStatusToForms]);

  const handleSwitchMode = async (): Promise<void> => {
    const vals = await modeForm.validateFields();
    setSwitchingMode(true);
    const res = await invokeIpc('lan:switchMode', vals);
    setSwitchingMode(false);
    if (!res.ok) return showAppError(res.error);
    applyStatusToForms(res.data);
    updateTerminalState({
      id: 1,
      code: res.data.terminalCode,
      name: res.data.terminalName,
      mode: res.data.mode,
      approved: true,
      status: 1,
      updatedAt: Date.now(),
    });
    message.success(
      vals.mode === 'host'
        ? '已切换为【局域网主机模式】并启动 HTTP/WebSocket 与 UDP 自动发现服务'
        : vals.mode === 'client'
          ? '已切换为【局域网副机模式】，请在下方配置或搜索收银主机'
          : '已切换回【纯单机独立运行模式】',
    );
  };

  const handleSaveHostConfig = async (): Promise<void> => {
    const vals = await hostForm.validateFields();
    const res = await invokeIpc('lan:updateHostConfig', vals);
    if (!res.ok) return showAppError(res.error);
    applyStatusToForms(res.data);
    message.success('收银主机网络配置与通信密钥已更新');
  };

  const handleRegenerateSecret = async (): Promise<void> => {
    const res = await invokeIpc('lan:regenerateSecret');
    if (!res.ok) return showAppError(res.error);
    hostForm.setFieldValue('sharedSecret', res.data.sharedSecret);
    reloadStatus();
    message.success('已生成新的共享通信密钥，请在各副机同步更新该密钥');
  };

  const handleApprovePeer = async (
    terminalId: number,
    approved: boolean,
    enabled: boolean,
  ): Promise<void> => {
    const res = await invokeIpc('lan:approvePeer', { terminalId, approved, enabled });
    if (!res.ok) return showAppError(res.error);
    setStatus(res.data);
    message.success(approved && enabled ? '已批准该副机接入全店收银网络' : '已撤销该副机接入权限');
  };

  const handleDiscoverHosts = async (): Promise<void> => {
    const udpPort = clientForm.getFieldValue('udpDiscoveryPort') || 18901;
    setDiscovering(true);
    const res = await invokeIpc('lan:discoverHosts', {
      udpDiscoveryPort: udpPort,
      timeoutMs: 1200,
    });
    setDiscovering(false);
    if (!res.ok) return showAppError(res.error);
    setDiscoveredHosts(res.data);
    if (res.data.length === 0) {
      message.info('暂未在当前网段扫描到主机广播，请确认主机已开启【主机模式】或直接手动输入主机 IP');
    } else {
      const first = res.data[0]!;
      clientForm.setFieldsValue({
        hostIp: first.hostIp,
        hostPort: first.httpPort,
      });
      message.success(`已在局域网发现主机：${first.storeName} (${first.hostIp}:${first.httpPort})，已自动填入！`);
    }
  };

  const handleSaveClientAndConnect = async (): Promise<void> => {
    const vals = await clientForm.validateFields();
    setConnectingClient(true);
    const res = await invokeIpc('lan:updateClientAndConnect', vals);
    setConnectingClient(false);
    if (!res.ok) return showAppError(res.error);
    applyStatusToForms(res.data);
    updateTerminalState({
      id: 1,
      code: res.data.terminalCode,
      name: res.data.terminalName,
      mode: res.data.mode,
      approved: true,
      status: 1,
      updatedAt: Date.now(),
    });
    if (res.data.clientState === 'online') {
      message.success('连接主机成功，已完成全店商品与库存实时同步！');
    } else if (res.data.clientState === 'pending_approval') {
      message.info('已向主机发送接入申请，请前往主机批准该副机接入');
    } else {
      message.warning(res.data.clientStateMessage);
    }
  };

  const handleSyncSnapshotNow = async (): Promise<void> => {
    setSyncingNow(true);
    const res = await invokeIpc('lan:syncSnapshotNow');
    setSyncingNow(false);
    if (!res.ok) return showAppError(res.error);
    setStatus(res.data);
    if (res.data.clientState === 'online') {
      message.success('全店商品、价格、会员与实时库存已同步到最新');
    } else {
      message.warning(res.data.clientStateMessage);
    }
  };

  const handleFlushOutboxNow = async (): Promise<void> => {
    setFlushingNow(true);
    const res = await invokeIpc('lan:flushOutboxNow');
    setFlushingNow(false);
    if (!res.ok) return showAppError(res.error);
    setStatus(res.data.status);
    message.success(
      `离线队列补传完成：本次成功上传 ${res.data.uploadedCount} 笔订单，剩余待传 ${res.data.remainingCount} 笔`,
    );
  };

  const curMode = status?.mode ?? 'standalone';
  const clientMeta = CLIENT_STATE_META[status?.clientState ?? 'disabled'];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 1. 运行角色与本机收银机编号切换 */}
      <Card
        size="small"
        title={
          <Space>
            <WifiOutlined style={{ color: '#2563eb' }} />
            <span>本台收银机运行模式（纯单机 / 局域网主机 / 局域网副机）</span>
          </Space>
        }
        extra={
          <Button icon={<ReloadOutlined />} loading={loading} onClick={reloadStatus}>
            刷新状态
          </Button>
        }
      >
        <Form form={modeForm} layout="vertical" disabled={!canTerminal}>
          <Row gutter={16} align="bottom">
            <Col span={11}>
              <Form.Item name="mode" label="多收银机协同角色">
                <Radio.Group optionType="button" buttonStyle="solid">
                  <Radio.Button value="standalone">纯单机独立模式</Radio.Button>
                  <Radio.Button value="host">局域网【主机】模式</Radio.Button>
                  <Radio.Button value="client">局域网【副机】模式</Radio.Button>
                </Radio.Group>
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item
                name="terminalCode"
                label="本机 2 位编号"
                rules={[
                  { required: true },
                  { pattern: /^[A-Za-z0-9]{2}$/, message: '2位字母或数字' },
                ]}
              >
                <Input placeholder="主机01 / 副机02" maxLength={2} />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item name="terminalName" label="本机显示名称" rules={[{ required: true }]}>
                <Input placeholder="如 01号主收银机" />
              </Form.Item>
            </Col>
            <Col span={4} style={{ paddingBottom: 24 }}>
              {canTerminal && (
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  loading={switchingMode}
                  block
                  onClick={() => void handleSwitchMode()}
                >
                  应用运行模式
                </Button>
              )}
            </Col>
          </Row>
        </Form>

        {curMode === 'standalone' && (
          <Alert
            type="info"
            showIcon
            message="当前处于【纯单机独立模式】：所有数据保存在本机，不开启任何局域网端口。若门店有 2 台及以上收银机，请将主收银台设为【主机（机号 01）】，其余收银台设为【副机（机号 02、03...）】。"
          />
        )}
      </Card>

      {/* 2. 主机模式专属管理台：IP 广播、共享密钥与副机审批列表 */}
      {curMode === 'host' && status && (
        <>
          <Card
            size="small"
            title={
              <Space>
                <ApiOutlined style={{ color: '#16a34a' }} />
                <span>收银主机网络服务 & HMAC-SHA256 共享密钥配置</span>
                {status.hostServerListening ? (
                  <Tag color="success" icon={<CheckCircleOutlined />}>
                    主机服务监听中（实时已连 {status.connectedWsClientCount} 台副机）
                  </Tag>
                ) : (
                  <Tag color="error">服务未启动</Tag>
                )}
              </Space>
            }
          >
            <Descriptions bordered size="small" column={2} style={{ marginBottom: 14 }}>
              <Descriptions.Item label="本主机局域网 IP 地址">
                <Space wrap>
                  {status.localIpv4List.map((ip) => (
                    <Tag color="blue" key={ip} style={{ fontSize: 14, fontFamily: 'Consolas, monospace' }}>
                      {ip}
                    </Tag>
                  ))}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="设备指纹接入安全策略">
                HMAC-SHA256 逐请求签名 + ±5 分钟防重放 + 主机人工审批
              </Descriptions.Item>
            </Descriptions>

            <Form form={hostForm} layout="vertical" disabled={!canTerminal}>
              <Row gutter={16} align="bottom">
                <Col span={4}>
                  <Form.Item name="httpPort" label="HTTP / WS 服务端口">
                    <InputNumber min={1024} max={65535} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
                <Col span={4}>
                  <Form.Item name="udpDiscoveryPort" label="UDP 自动发现端口">
                    <InputNumber min={1024} max={65535} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item
                    name="sharedSecret"
                    label="局域网共享通信密钥（配置副机时需填入相同密钥）"
                    rules={[{ required: true, min: 6 }]}
                  >
                    <Input
                      style={{ fontFamily: 'Consolas, monospace', fontWeight: 700 }}
                      addonAfter={
                        <Space size={4}>
                          <Button
                            size="small"
                            type="text"
                            icon={<CopyOutlined />}
                            onClick={() => {
                              const sec = hostForm.getFieldValue('sharedSecret') || '';
                              void navigator.clipboard?.writeText(sec);
                              message.success('共享通信密钥已复制到剪贴板');
                            }}
                          >
                            复制
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            icon={<KeyOutlined />}
                            onClick={() => void handleRegenerateSecret()}
                          >
                            换新
                          </Button>
                        </Space>
                      }
                    />
                  </Form.Item>
                </Col>
                <Col span={4}>
                  <Form.Item
                    name="allowClientAdmin"
                    label="允许副机管理后台"
                    valuePropName="checked"
                  >
                    <Switch checkedChildren="允许授权角色" unCheckedChildren="仅限主机管理" />
                  </Form.Item>
                </Col>
                <Col span={4} style={{ paddingBottom: 24 }}>
                  {canTerminal && (
                    <Button
                      type="primary"
                      icon={<SaveOutlined />}
                      block
                      onClick={() => void handleSaveHostConfig()}
                    >
                      保存主机配置
                    </Button>
                  )}
                </Col>
              </Row>
            </Form>
          </Card>

          <Card
            size="small"
            title={
              <Space>
                <span>副机设备接入审批与实时在线监控</span>
                {status.pendingApprovalCount > 0 && (
                  <Badge
                    count={`${status.pendingApprovalCount} 台待审批`}
                    style={{ backgroundColor: '#f59e0b' }}
                  />
                )}
              </Space>
            }
          >
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={status.peers}
              locale={{ emptyText: '暂无副机发起连接申请（请在副机输入本主机 IP 与共享密钥并发起连接）' }}
              columns={[
                {
                  title: '副机编号',
                  dataIndex: 'code',
                  width: 90,
                  render: (v: string) => <Tag color="blue">{v}</Tag>,
                },
                { title: '收银机名称', dataIndex: 'name', width: 150 },
                {
                  title: '设备硬件指纹',
                  dataIndex: 'deviceFingerprint',
                  ellipsis: true,
                  render: (v: string | null) => (
                    <span style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}>
                      {v ?? '-'}
                    </span>
                  ),
                },
                {
                  title: '实时连接状态',
                  key: 'online',
                  width: 150,
                  render: (_, r) =>
                    r.wsConnected ? (
                      <Tag color="success">WebSocket 实时在线</Tag>
                    ) : r.isOnline ? (
                      <Tag color="processing">心跳在线</Tag>
                    ) : (
                      <Tag color="default">离线</Tag>
                    ),
                },
                {
                  title: '最近通信时间',
                  dataIndex: 'lastSeenAt',
                  width: 165,
                  render: (v: number | null) => (v ? formatDateTime(v) : '-'),
                },
                {
                  title: '审批状态',
                  key: 'approved',
                  width: 120,
                  render: (_, r) =>
                    r.status === 0 ? (
                      <Tag color="error">已停用</Tag>
                    ) : r.approved ? (
                      <Tag color="success">已批准接入</Tag>
                    ) : (
                      <Tag color="warning">待店长审批</Tag>
                    ),
                },
                {
                  title: '操作',
                  key: 'actions',
                  width: 180,
                  render: (_, r) =>
                    canTerminal ? (
                      <Space>
                        {(!r.approved || r.status === 0) && (
                          <Button
                            size="small"
                            type="primary"
                            onClick={() => void handleApprovePeer(r.id, true, true)}
                          >
                            批准接入
                          </Button>
                        )}
                        {r.approved && r.status === 1 && (
                          <Button
                            size="small"
                            danger
                            icon={<StopOutlined />}
                            onClick={() => void handleApprovePeer(r.id, false, false)}
                          >
                            吊销停用
                          </Button>
                        )}
                      </Space>
                    ) : null,
                },
              ]}
            />
          </Card>
        </>
      )}

      {/* 3. 副机模式专属管理台：自动发现主机、连接状态与断网离线待传订单队列 */}
      {curMode === 'client' && status && (
        <>
          <Card
            size="small"
            title={
              <Space>
                <CloudSyncOutlined style={{ color: '#0891b2' }} />
                <span>连接收银主机（支持局域网自动发现 & 断网自动转临时离线收银）</span>
                <Tag color={clientMeta.color}>{clientMeta.label}</Tag>
              </Space>
            }
            extra={
              <Space>
                <Button
                  icon={<WifiOutlined />}
                  loading={discovering}
                  onClick={() => void handleDiscoverHosts()}
                >
                  局域网自动搜索主机
                </Button>
                <Button
                  icon={<CloudSyncOutlined />}
                  loading={syncingNow}
                  onClick={() => void handleSyncSnapshotNow()}
                >
                  立即同步商品与库存
                </Button>
              </Space>
            }
          >
            <Alert
              type={clientMeta.alertType}
              showIcon
              style={{ marginBottom: 14 }}
              message={status.clientStateMessage}
              description={
                status.lastSyncAt
                  ? `最近一次成功同步全店数据时间：${formatDateTime(status.lastSyncAt)} · 唯一设备指纹：${status.clientConfig.deviceFingerprint}`
                  : `唯一设备指纹：${status.clientConfig.deviceFingerprint}`
              }
            />

            {discoveredHosts.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <Typography.Text strong style={{ marginRight: 8 }}>
                  扫描到的在线收银主机（点击自动填入）：
                </Typography.Text>
                <Space wrap>
                  {discoveredHosts.map((h) => (
                    <Button
                      key={`${h.hostIp}:${h.httpPort}`}
                      size="small"
                      type="dashed"
                      onClick={() => {
                        clientForm.setFieldsValue({
                          hostIp: h.hostIp,
                          hostPort: h.httpPort,
                        });
                      }}
                    >
                      {h.storeName}（主机 {h.hostTerminalCode} · {h.hostIp}:{h.httpPort}）
                    </Button>
                  ))}
                </Space>
              </div>
            )}

            <Form form={clientForm} layout="vertical" disabled={!canTerminal}>
              <Row gutter={16} align="bottom">
                <Col span={5}>
                  <Form.Item name="hostIp" label="主机 IP 地址" rules={[{ required: true }]}>
                    <Input placeholder="如 192.168.1.100" />
                  </Form.Item>
                </Col>
                <Col span={3}>
                  <Form.Item name="hostPort" label="主机端口">
                    <InputNumber min={1024} max={65535} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item
                    name="sharedSecret"
                    label="主机共享通信密钥"
                    rules={[{ required: true, min: 6 }]}
                  >
                    <Input.Password placeholder="粘贴主机显示的 SPOS-XXXX 密钥" />
                  </Form.Item>
                </Col>
                <Col span={3}>
                  <Form.Item
                    name="clientCode"
                    label="本副机编号"
                    rules={[
                      { required: true },
                      { pattern: /^[A-Za-z0-9]{2}$/, message: '2位字符' },
                    ]}
                  >
                    <Input placeholder="02" maxLength={2} />
                  </Form.Item>
                </Col>
                <Col span={4}>
                  <Form.Item name="clientName" label="本副机名称" rules={[{ required: true }]}>
                    <Input placeholder="02号副收银机" />
                  </Form.Item>
                </Col>
                <Col span={3}>
                  <Form.Item name="syncIntervalSec" label="轮询间隔(秒)">
                    <InputNumber min={5} max={600} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
              </Row>

              <Form.Item name="udpDiscoveryPort" hidden>
                <InputNumber />
              </Form.Item>

              {canTerminal && (
                <Button
                  type="primary"
                  icon={<ApiOutlined />}
                  loading={connectingClient}
                  onClick={() => void handleSaveClientAndConnect()}
                >
                  保存配置并连接主机 / 申请授权
                </Button>
              )}
            </Form>
          </Card>

          <Card
            size="small"
            title={
              <Space>
                <span>本地离线收银订单同步队列（UUIDv7 防重续传）</span>
                {status.pendingOutboxCount > 0 ? (
                  <Tag color="warning">待上传订单 {status.pendingOutboxCount} 笔</Tag>
                ) : (
                  <Tag color="success">全部订单已同步至主机</Tag>
                )}
              </Space>
            }
            extra={
              <Button
                type="primary"
                ghost
                icon={<CloudUploadOutlined />}
                loading={flushingNow}
                disabled={status.pendingOutboxCount + status.failedOutboxCount === 0}
                onClick={() => void handleFlushOutboxNow()}
              >
                立即补传待同步订单
              </Button>
            }
          >
            <Table
              rowKey="id"
              size="small"
              pagination={{ pageSize: 6 }}
              dataSource={status.recentOutboxItems}
              locale={{ emptyText: '暂无副机订单同步记录' }}
              columns={[
                {
                  title: '订单生成时间',
                  dataIndex: 'createdAt',
                  width: 165,
                  render: (v: number) => formatDateTime(v),
                },
                {
                  title: '销售订单号',
                  dataIndex: 'orderNo',
                  width: 170,
                  render: (v: string) => (
                    <span style={{ fontFamily: 'Consolas, monospace', fontWeight: 600 }}>{v}</span>
                  ),
                },
                {
                  title: '订单应收金额',
                  dataIndex: 'payableAmountFen',
                  width: 120,
                  align: 'right',
                  render: (v: number) => fenToYuanString(v, true),
                },
                {
                  title: '同步状态',
                  dataIndex: 'status',
                  width: 120,
                  render: (st: string) =>
                    st === 'synced' ? (
                      <Tag color="success">已同步至主机</Tag>
                    ) : st === 'failed' ? (
                      <Tag color="error">失败待重试</Tag>
                    ) : (
                      <Tag color="warning">离线暂存待上传</Tag>
                    ),
                },
                { title: '重试次数', dataIndex: 'retries', width: 90, align: 'center' },
                {
                  title: '备注 / 断网原因',
                  dataIndex: 'lastError',
                  ellipsis: true,
                  render: (v: string | null) => v ?? '实时同步正常',
                },
              ]}
            />
          </Card>
        </>
      )}
    </div>
  );
};
