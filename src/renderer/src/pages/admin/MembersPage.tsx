/**
 * 后台管理中心：会员档案、储值（本金/赠送金分账）、积分兑换调整、等级与充值规则、赊账挂账客户管理页
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CrownOutlined,
  DollarOutlined,
  DownloadOutlined,
  EditOutlined,
  EyeOutlined,
  GiftOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  UploadOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { bpToFoldString, fenToYuanString, foldToBp, yuanToFen } from '@shared/money';
import { matchBestRechargeRule } from '@shared/pricing/member-calc';
import type {
  CreditAccountDTO,
  CreditLedgerDTO,
  MemberDetailDTO,
  MemberLevelDTO,
  MemberListItemDTO,
  RechargeRuleDTO,
} from '@shared/types/member';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';
import { useAppStore } from '../../stores/app-store';

export const MembersPage: React.FC = () => {
  const canCreate = useHasPermission('member.create');
  const canUpdate = useHasPermission('member.update');
  const canManageLevel = useHasPermission('member.level.manage');
  const canRecharge = useHasPermission('member.recharge');
  const canImportExport = useHasPermission('member.import_export');
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);

  const [activeTab, setActiveTab] = useState<'members' | 'levels' | 'rules' | 'credit'>('members');
  const [tick, setTick] = useState(0);

  // 会员列表状态
  const [keyword, setKeyword] = useState('');
  const [levelFilter, setLevelFilter] = useState<number | null>(null);
  const [birthdayOnly, setBirthdayOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [members, setMembers] = useState<MemberListItemDTO[]>([]);
  const [total, setTotal] = useState(0);

  // 等级与充值规则状态
  const [levels, setLevels] = useState<MemberLevelDTO[]>([]);
  const [rules, setRules] = useState<RechargeRuleDTO[]>([]);

  // 赊账客户状态
  const [creditAccounts, setCreditAccounts] = useState<CreditAccountDTO[]>([]);
  const [creditLedgers, setCreditLedgers] = useState<CreditLedgerDTO[]>([]);
  const [creditDrawerAcc, setCreditDrawerAcc] = useState<CreditAccountDTO | null>(null);

  // 会员详情 / 编辑 / 充值 / 退储值 / 积分调整弹窗
  const [detailDto, setDetailDto] = useState<MemberDetailDTO | null>(null);
  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<MemberListItemDTO | null>(null);
  const [memberForm] = Form.useForm<{
    cardNo: string;
    phone: string;
    name: string;
    gender: 0 | 1 | 2;
    birthday: string;
    levelId: number;
    payPassword: string;
    enabled: boolean;
    remark: string;
  }>();

  const [rechargeTarget, setRechargeTarget] = useState<MemberListItemDTO | null>(null);
  const [rechargePrincipalYuan, setRechargePrincipalYuan] = useState<number>(200);
  const [rechargeGiftYuan, setRechargeGiftYuan] = useState<number>(0);
  const [rechargeGiftPts, setRechargeGiftPts] = useState<number>(0);
  const [rechargePayMethod, setRechargePayMethod] = useState<string>('wechat');
  const [rechargeRemark, setRechargeRemark] = useState('');

  const [refundBalTarget, setRefundBalTarget] = useState<MemberListItemDTO | null>(null);
  const [refundBalYuan, setRefundBalYuan] = useState<number>(0);
  const [clearGiftOnRefund, setClearGiftOnRefund] = useState(true);
  const [refundBalReason, setRefundBalReason] = useState('会员申请退卡退储值');

  const [ptsTarget, setPtsTarget] = useState<MemberListItemDTO | null>(null);
  const [ptsMode, setPtsMode] = useState<'exchange' | 'adjust'>('exchange');
  const [ptsDelta, setPtsDelta] = useState<number>(100);
  const [ptsReason, setPtsReason] = useState('积分兑换门店礼品');

  // 等级 / 充值规则 / 赊账客户 / 还款弹窗
  const [levelModalOpen, setLevelModalOpen] = useState(false);
  const [editingLevel, setEditingLevel] = useState<MemberLevelDTO | null>(null);
  const [levelForm] = Form.useForm<{
    name: string;
    sort: number;
    upgradeSpentYuan: number | null;
    upgradePoints: number | null;
    discountFold: number;
    useMemberPrice: boolean;
    birthdayDiscountFold: number | null;
  }>();

  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<RechargeRuleDTO | null>(null);
  const [ruleForm] = Form.useForm<{
    name: string;
    minYuan: number;
    giftYuan: number;
    giftPoints: number;
    enabled: boolean;
  }>();

  const [creditModalOpen, setCreditModalOpen] = useState(false);
  const [editingCredit, setEditingCredit] = useState<CreditAccountDTO | null>(null);
  const [creditForm] = Form.useForm<{
    name: string;
    phone: string;
    creditLimitYuan: number | null;
    remark: string;
  }>();

  const [repayTarget, setRepayTarget] = useState<CreditAccountDTO | null>(null);
  const [repayYuan, setRepayYuan] = useState<number>(0);
  const [repayMethod, setRepayMethod] = useState<string>('cash');
  const [repayRemark, setRepayRemark] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([invokeIpc('member:listLevels'), invokeIpc('member:listRechargeRules')]).then(
      ([lvRes, rlRes]) => {
        if (!active) return;
        if (lvRes.ok) setLevels(lvRes.data);
        if (rlRes.ok) setRules(rlRes.data);
      },
    );
    return () => {
      active = false;
    };
  }, [tick]);

  useEffect(() => {
    let active = true;
    if (activeTab === 'members') {
      invokeIpc('member:query', {
        page,
        pageSize: 15,
        keyword: keyword.trim(),
        levelId: levelFilter,
        birthdayTodayOnly: birthdayOnly,
        includeDisabled: true,
      }).then((res) => {
        if (active && res.ok) {
          setMembers(res.data.items);
          setTotal(res.data.total);
        }
      });
    } else if (activeTab === 'credit') {
      invokeIpc('credit:listAccounts', { keyword: '', onlyWithDebt: false }).then((res) => {
        if (active && res.ok) setCreditAccounts(res.data);
      });
    }
    return () => {
      active = false;
    };
  }, [activeTab, page, keyword, levelFilter, birthdayOnly, tick]);

  const reloadAll = (): void => setTick((t) => t + 1);

  const openMemberDetail = async (id: number): Promise<void> => {
    const res = await invokeIpc('member:detail', { memberId: id });
    if (res.ok) setDetailDto(res.data);
    else showAppError(res.error);
  };

  const openRechargeModal = (m: MemberListItemDTO): void => {
    setRechargeTarget(m);
    const defaultPrincipal = 200;
    const matched = matchBestRechargeRule(yuanToFen(defaultPrincipal), rules);
    setRechargePrincipalYuan(defaultPrincipal);
    setRechargeGiftYuan(Number(fenToYuanString(matched.giftAmountFen)));
    setRechargeGiftPts(matched.giftPoints);
    setRechargePayMethod('wechat');
    setRechargeRemark('');
  };

  const handlePrincipalChange = (val: number | null): void => {
    const y = val ?? 0;
    setRechargePrincipalYuan(y);
    try {
      const matched = matchBestRechargeRule(yuanToFen(y), rules);
      setRechargeGiftYuan(Number(fenToYuanString(matched.giftAmountFen)));
      setRechargeGiftPts(matched.giftPoints);
    } catch {
      // 忽略无效数字
    }
  };

  const handleSubmitRecharge = async (): Promise<void> => {
    if (!rechargeTarget) return;
    let pFen = 0;
    let gFen = 0;
    try {
      pFen = yuanToFen(rechargePrincipalYuan);
      gFen = yuanToFen(rechargeGiftYuan);
    } catch {
      message.warning('充值金额格式有误');
      return;
    }
    const res = await invokeIpc('member:recharge', {
      memberId: rechargeTarget.id,
      principalAmountFen: pFen,
      giftAmountFen: gFen,
      giftPoints: rechargeGiftPts,
      payMethod: rechargePayMethod,
      remark: rechargeRemark.trim(),
    });
    if (!res.ok) return showAppError(res.error);
    message.success(
      `充值成功（单号 ${res.data.rechargeNo}）：本金 +¥${fenToYuanString(res.data.principalAmountFen)}，赠送金 +¥${fenToYuanString(res.data.giftAmountFen)}`,
    );
    setRechargeTarget(null);
    reloadAll();
    if (detailDto?.id === rechargeTarget.id) void openMemberDetail(rechargeTarget.id);
  };

  const executeRefundBalance = async (grantToken?: string): Promise<void> => {
    if (!refundBalTarget) return;
    let pFen = 0;
    try {
      pFen = yuanToFen(refundBalYuan);
    } catch {
      message.warning('退款金额格式有误');
      return;
    }
    const res = await invokeIpc('member:refundRecharge', {
      memberId: refundBalTarget.id,
      refundPrincipalFen: pFen,
      clearRemainingGift: clearGiftOnRefund,
      payMethod: 'cash',
      reason: refundBalReason.trim() || '会员退储值',
      grantToken,
    });
    if (res.ok) {
      message.success(`退储值完成（单号 ${res.data.rechargeNo}）`);
      setRefundBalTarget(null);
      reloadAll();
      if (detailDto?.id === refundBalTarget.id) void openMemberDetail(refundBalTarget.id);
      return;
    }
    if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
      const auth = await requestSupervisorAuth({
        title: `会员退储值 — ${refundBalTarget.name}`,
        requiredPermission: 'member.recharge_refund',
        defaultReason: refundBalReason,
      });
      if (auth) await executeRefundBalance(auth.grantToken);
      return;
    }
    showAppError(res.error);
  };

  const executePointsAdjust = async (grantToken?: string): Promise<void> => {
    if (!ptsTarget) return;
    const res = await invokeIpc('member:adjustPoints', {
      memberId: ptsTarget.id,
      mode: ptsMode,
      pointsDelta: ptsDelta,
      reason: ptsReason.trim() || '积分变动',
      grantToken,
    });
    if (res.ok) {
      message.success(`积分操作成功，当前剩余积分：${res.data.pointsAfter}`);
      setPtsTarget(null);
      reloadAll();
      if (detailDto?.id === ptsTarget.id) void openMemberDetail(ptsTarget.id);
      return;
    }
    if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
      const auth = await requestSupervisorAuth({
        title: `会员积分调整/兑换 — ${ptsTarget.name}`,
        requiredPermission: 'member.points_adjust',
        defaultReason: ptsReason,
      });
      if (auth) await executePointsAdjust(auth.grantToken);
      return;
    }
    showAppError(res.error);
  };

  return (
    <Card styles={{ body: { padding: '12px 20px 20px' } }}>
      <Tabs
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as typeof activeTab)}
        items={[
          {
            key: 'members',
            label: (
              <span>
                <CrownOutlined /> 会员档案 · 储值与积分 ({total})
              </span>
            ),
            children: (
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    marginBottom: 14,
                  }}
                >
                  <Space wrap>
                    <Input
                      allowClear
                      prefix={<SearchOutlined />}
                      placeholder="手机号 / 后4位 / 卡号 / 姓名"
                      style={{ width: 230 }}
                      value={keyword}
                      onChange={(e) => {
                        setPage(1);
                        setKeyword(e.target.value);
                      }}
                    />
                    <Select
                      allowClear
                      placeholder="筛选会员等级"
                      style={{ width: 150 }}
                      value={levelFilter}
                      onChange={(v) => {
                        setPage(1);
                        setLevelFilter(v ?? null);
                      }}
                      options={levels.map((l) => ({ value: l.id, label: l.name }))}
                    />
                    <Checkbox
                      checked={birthdayOnly}
                      onChange={(e) => {
                        setPage(1);
                        setBirthdayOnly(e.target.checked);
                      }}
                    >
                      仅看今日生日会员
                    </Checkbox>
                    <Button icon={<ReloadOutlined />} onClick={reloadAll}>
                      刷新
                    </Button>
                  </Space>

                  <Space wrap>
                    {canImportExport && (
                      <>
                        <Button
                          icon={<DownloadOutlined />}
                          onClick={() => {
                            invokeIpc('member:downloadTemplate').then((r) => {
                              if (r.ok && r.data.saved) message.success(`模板已保存到 ${r.data.filePath}`);
                            });
                          }}
                        >
                          导入模板
                        </Button>
                        <Button
                          icon={<UploadOutlined />}
                          onClick={() => {
                            invokeIpc('member:importExcel', {}).then((r) => {
                              if (!r.ok) return showAppError(r.error);
                              if (!r.data) return;
                              message.success(
                                `共处理 ${r.data.totalRows} 行，成功导入 ${r.data.importedCount} 位会员（跳过 ${r.data.skippedCount} 行）`,
                              );
                              reloadAll();
                            });
                          }}
                        >
                          批量导入
                        </Button>
                        <Button
                          icon={<DownloadOutlined />}
                          onClick={() => {
                            invokeIpc('member:exportExcel').then((r) => {
                              if (r.ok && r.data.saved) {
                                message.success(`已导出 ${r.data.exportedCount} 条会员档案`);
                              }
                            });
                          }}
                        >
                          导出 Excel
                        </Button>
                      </>
                    )}
                    {canCreate && (
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        onClick={() => {
                          setEditingMember(null);
                          memberForm.resetFields();
                          memberForm.setFieldsValue({
                            gender: 0,
                            levelId: levels[0]?.id,
                            enabled: true,
                          });
                          setEditDrawerOpen(true);
                        }}
                      >
                        新增会员
                      </Button>
                    )}
                  </Space>
                </div>

                <Table
                  rowKey="id"
                  size="middle"
                  dataSource={members}
                  pagination={{
                    current: page,
                    pageSize: 15,
                    total,
                    onChange: setPage,
                  }}
                  columns={[
                    {
                      title: '会员卡号',
                      dataIndex: 'cardNo',
                      width: 120,
                      render: (v: string) => <code>{v}</code>,
                    },
                    {
                      title: '姓名 / 生日',
                      width: 155,
                      render: (_, r) => (
                        <span>
                          <strong>{r.name}</strong>
                          {r.isBirthdayToday && (
                            <Tag color="magenta" style={{ marginLeft: 6 }}>
                              今日生日
                            </Tag>
                          )}
                        </span>
                      ),
                    },
                    { title: '手机号', dataIndex: 'phone', width: 125 },
                    {
                      title: '等级 / 折扣',
                      width: 135,
                      render: (_, r) => (
                        <Tag color="gold">
                          {r.levelName} · {bpToFoldString(r.discountBp)}
                        </Tag>
                      ),
                    },
                    {
                      title: '储值余额（本金 / 赠送金）',
                      width: 215,
                      align: 'right',
                      render: (_, r) => (
                        <div>
                          <strong style={{ color: '#16a34a' }}>
                            {fenToYuanString(r.totalBalanceFen, true)}
                          </strong>
                          <div style={{ fontSize: 11, color: '#64748b' }}>
                            本 {fenToYuanString(r.balancePrincipalFen)} / 赠{' '}
                            {fenToYuanString(r.balanceGiftFen)}
                            {r.hasPayPassword ? ' · 密' : ''}
                          </div>
                        </div>
                      ),
                    },
                    {
                      title: '可用积分',
                      dataIndex: 'points',
                      width: 90,
                      align: 'right',
                      render: (v: number) => <strong>{v}</strong>,
                    },
                    {
                      title: '累计消费',
                      dataIndex: 'totalSpentFen',
                      width: 105,
                      align: 'right',
                      render: (v: number) => fenToYuanString(v, true),
                    },
                    {
                      title: '操作',
                      width: 280,
                      render: (_, r) => (
                        <Space size={4}>
                          <Button
                            size="small"
                            icon={<EyeOutlined />}
                            onClick={() => void openMemberDetail(r.id)}
                          >
                            流水
                          </Button>
                          {canRecharge && (
                            <Button
                              size="small"
                              type="primary"
                              icon={<WalletOutlined />}
                              onClick={() => openRechargeModal(r)}
                            >
                              充值
                            </Button>
                          )}
                          <Button
                            size="small"
                            icon={<GiftOutlined />}
                            onClick={() => {
                              setPtsTarget(r);
                              setPtsMode('exchange');
                              setPtsDelta(100);
                              setPtsReason('积分兑换门店礼品');
                            }}
                          >
                            积分
                          </Button>
                          {canUpdate && (
                            <Button
                              size="small"
                              icon={<EditOutlined />}
                              onClick={() => {
                                setEditingMember(r);
                                memberForm.setFieldsValue({
                                  cardNo: r.cardNo,
                                  phone: r.phone,
                                  name: r.name,
                                  gender: r.gender,
                                  birthday: r.birthday ?? '',
                                  levelId: r.levelId,
                                  payPassword: '',
                                  enabled: r.status === 1,
                                  remark: r.remark,
                                });
                                setEditDrawerOpen(true);
                              }}
                            />
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </div>
            ),
          },
          {
            key: 'levels',
            label: '会员等级与自动升级规则',
            children: (
              <div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
                  {canManageLevel && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        setEditingLevel(null);
                        levelForm.resetFields();
                        levelForm.setFieldsValue({
                          sort: 40,
                          discountFold: 9,
                          useMemberPrice: true,
                        });
                        setLevelModalOpen(true);
                      }}
                    >
                      新增会员等级
                    </Button>
                  )}
                </div>
                <Table
                  rowKey="id"
                  size="middle"
                  pagination={false}
                  dataSource={levels}
                  columns={[
                    { title: '等级名称', dataIndex: 'name', render: (v: string) => <strong>{v}</strong> },
                    { title: '排序权重', dataIndex: 'sort', width: 95 },
                    {
                      title: '等级折扣',
                      dataIndex: 'discountBp',
                      render: (bp: number) => <Tag color="gold">{bpToFoldString(bp)}</Tag>,
                    },
                    {
                      title: '生日当天特惠折扣',
                      dataIndex: 'birthdayDiscountBp',
                      render: (bp: number | null) =>
                        bp !== null ? <Tag color="magenta">{bpToFoldString(bp)}</Tag> : '同平时折扣',
                    },
                    {
                      title: '自动升级条件（满消费 / 满积分）',
                      render: (_, r) =>
                        r.upgradeSpentFen !== null || r.upgradePoints !== null
                          ? `消费满 ${r.upgradeSpentFen !== null ? fenToYuanString(r.upgradeSpentFen, true) : '-'} 或 积分满 ${r.upgradePoints ?? '-'}`
                          : '初始默认等级',
                    },
                    { title: '当前会员人数', dataIndex: 'memberCount', width: 120 },
                    {
                      title: '操作',
                      width: 150,
                      render: (_, r) =>
                        canManageLevel ? (
                          <Space>
                            <Button
                              size="small"
                              onClick={() => {
                                setEditingLevel(r);
                                levelForm.setFieldsValue({
                                  name: r.name,
                                  sort: r.sort,
                                  upgradeSpentYuan:
                                    r.upgradeSpentFen !== null
                                      ? Number(fenToYuanString(r.upgradeSpentFen))
                                      : null,
                                  upgradePoints: r.upgradePoints,
                                  discountFold: r.discountBp / 1000,
                                  useMemberPrice: r.useMemberPrice,
                                  birthdayDiscountFold:
                                    r.birthdayDiscountBp !== null
                                      ? r.birthdayDiscountBp / 1000
                                      : null,
                                });
                                setLevelModalOpen(true);
                              }}
                            >
                              编辑
                            </Button>
                            {r.memberCount === 0 && (
                              <Popconfirm
                                title="确认删除该会员等级吗？"
                                onConfirm={() => {
                                  invokeIpc('member:deleteLevel', { id: r.id }).then((res) => {
                                    if (res.ok) reloadAll();
                                    else showAppError(res.error);
                                  });
                                }}
                              >
                                <Button size="small" danger>
                                  删除
                                </Button>
                              </Popconfirm>
                            )}
                          </Space>
                        ) : null,
                    },
                  ]}
                />
              </div>
            ),
          },
          {
            key: 'rules',
            label: '储值充值赠送规则',
            children: (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                  <Alert
                    type="info"
                    showIcon
                    message="充值时系统自动匹配达到门槛的最高档赠送规则，赠送金与实付本金严格分账记录。"
                  />
                  {canManageLevel && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        setEditingRule(null);
                        ruleForm.resetFields();
                        ruleForm.setFieldsValue({
                          name: '充500送50',
                          minYuan: 500,
                          giftYuan: 50,
                          giftPoints: 0,
                          enabled: true,
                        });
                        setRuleModalOpen(true);
                      }}
                    >
                      新增充值规则
                    </Button>
                  )}
                </div>
                <Table
                  rowKey="id"
                  size="middle"
                  pagination={false}
                  dataSource={rules}
                  columns={[
                    { title: '活动名称', dataIndex: 'name', render: (v: string) => <strong>{v}</strong> },
                    {
                      title: '单笔实充门槛',
                      dataIndex: 'minAmountFen',
                      align: 'right',
                      render: (v: number) => fenToYuanString(v, true),
                    },
                    {
                      title: '赠送金额（计入赠送金）',
                      dataIndex: 'giftAmountFen',
                      align: 'right',
                      render: (v: number) => (
                        <strong style={{ color: '#dc2626' }}>{fenToYuanString(v, true)}</strong>
                      ),
                    },
                    { title: '额外赠积分', dataIndex: 'giftPoints', align: 'right' },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      render: (s: number) =>
                        s === 1 ? <Tag color="success">启用中</Tag> : <Tag>已停用</Tag>,
                    },
                    {
                      title: '操作',
                      width: 150,
                      render: (_, r) =>
                        canManageLevel ? (
                          <Space>
                            <Button
                              size="small"
                              onClick={() => {
                                setEditingRule(r);
                                ruleForm.setFieldsValue({
                                  name: r.name,
                                  minYuan: Number(fenToYuanString(r.minAmountFen)),
                                  giftYuan: Number(fenToYuanString(r.giftAmountFen)),
                                  giftPoints: r.giftPoints,
                                  enabled: r.status === 1,
                                });
                                setRuleModalOpen(true);
                              }}
                            >
                              编辑
                            </Button>
                            <Popconfirm
                              title="确定删除该充值规则？"
                              onConfirm={() => {
                                invokeIpc('member:deleteRechargeRule', { id: r.id }).then((res) => {
                                  if (res.ok) reloadAll();
                                  else showAppError(res.error);
                                });
                              }}
                            >
                              <Button size="small" danger>
                                删除
                              </Button>
                            </Popconfirm>
                          </Space>
                        ) : null,
                    },
                  ]}
                />
              </div>
            ),
          },
          {
            key: 'credit',
            label: (
              <span>
                <DollarOutlined /> 赊账 / 挂账客户与还款核销
              </span>
            ),
            children: (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                  <Button icon={<ReloadOutlined />} onClick={reloadAll}>
                    刷新挂账客户
                  </Button>
                  {canUpdate && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => {
                        setEditingCredit(null);
                        creditForm.resetFields();
                        setCreditModalOpen(true);
                      }}
                    >
                      新增挂账客户
                    </Button>
                  )}
                </div>

                <Table
                  rowKey="id"
                  size="middle"
                  dataSource={creditAccounts}
                  columns={[
                    { title: '客户 / 单位名称', dataIndex: 'name', render: (v: string) => <strong>{v}</strong> },
                    { title: '联系电话', dataIndex: 'phone', width: 135, render: (v: string) => v || '-' },
                    {
                      title: '授信赊账上限',
                      dataIndex: 'creditLimitFen',
                      align: 'right',
                      render: (v: number | null) => (v !== null ? fenToYuanString(v, true) : '不限额'),
                    },
                    {
                      title: '当前欠款余额',
                      dataIndex: 'balanceFen',
                      align: 'right',
                      render: (v: number) => (
                        <strong style={{ color: v > 0 ? '#dc2626' : '#16a34a' }}>
                          {fenToYuanString(v, true)}
                        </strong>
                      ),
                    },
                    { title: '备注', dataIndex: 'remark', ellipsis: true },
                    {
                      title: '操作',
                      width: 240,
                      render: (_, r) => (
                        <Space size={6}>
                          <Button
                            size="small"
                            icon={<EyeOutlined />}
                            onClick={() => {
                              setCreditDrawerAcc(r);
                              invokeIpc('credit:listLedgers', { creditAccountId: r.id }).then(
                                (res) => {
                                  if (res.ok) setCreditLedgers(res.data);
                                },
                              );
                            }}
                          >
                            往来流水
                          </Button>
                          {r.balanceFen > 0 && canUpdate && (
                            <Button
                              size="small"
                              type="primary"
                              onClick={() => {
                                setRepayTarget(r);
                                setRepayYuan(Number(fenToYuanString(r.balanceFen)));
                                setRepayMethod('cash');
                                setRepayRemark('');
                              }}
                            >
                              登记还款
                            </Button>
                          )}
                          {canUpdate && (
                            <Button
                              size="small"
                              onClick={() => {
                                setEditingCredit(r);
                                creditForm.setFieldsValue({
                                  name: r.name,
                                  phone: r.phone,
                                  creditLimitYuan:
                                    r.creditLimitFen !== null
                                      ? Number(fenToYuanString(r.creditLimitFen))
                                      : null,
                                  remark: r.remark,
                                });
                                setCreditModalOpen(true);
                              }}
                            >
                              编辑
                            </Button>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </div>
            ),
          },
        ]}
      />

      {/* 新增/编辑会员抽屉 */}
      <Drawer
        open={editDrawerOpen}
        title={editingMember ? `编辑会员 — ${editingMember.name}` : '注册新会员'}
        width={480}
        onClose={() => setEditDrawerOpen(false)}
        extra={
          <Button
            type="primary"
            onClick={() => {
              memberForm.validateFields().then((vals) => {
                invokeIpc('member:save', {
                  id: editingMember?.id,
                  cardNo: vals.cardNo ?? '',
                  phone: vals.phone,
                  name: vals.name,
                  gender: vals.gender ?? 0,
                  birthday: vals.birthday ?? '',
                  levelId: vals.levelId,
                  payPassword: vals.payPassword ?? '',
                  status: vals.enabled ? 1 : 0,
                  remark: vals.remark ?? '',
                }).then((res) => {
                  if (!res.ok) return showAppError(res.error);
                  message.success('会员档案已保存');
                  setEditDrawerOpen(false);
                  reloadAll();
                });
              });
            }}
          >
            保存会员
          </Button>
        }
      >
        <Form form={memberForm} layout="vertical">
          <Form.Item name="phone" label="手机号（唯一识别）" rules={[{ required: true }]}>
            <Input placeholder="11 位手机号" />
          </Form.Item>
          <Form.Item name="name" label="会员姓名" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="cardNo" label="会员卡号（留空自动生成）">
            <Input placeholder="留空自动生成 VIPxxxxx" />
          </Form.Item>
          <Form.Item name="levelId" label="会员等级">
            <Select options={levels.map((l) => ({ value: l.id, label: l.name }))} />
          </Form.Item>
          <Form.Item name="birthday" label="出生日期（用于生日当天特惠折扣）">
            <Input placeholder="YYYY-MM-DD，如 1995-12-06" />
          </Form.Item>
          <Form.Item name="gender" label="性别">
            <Radio.Group
              options={[
                { value: 0, label: '未知' },
                { value: 1, label: '男' },
                { value: 2, label: '女' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="payPassword"
            label="储值消费支付密码（选填，留空不修改；填 __CLEAR__ 清除密码）"
          >
            <Input.Password placeholder="设置 4~16 位储值支付密码" />
          </Form.Item>
          <Form.Item name="remark" label="备注">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item name="enabled" label="启用状态" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Drawer>

      {/* 会员全景流水详情抽屉 */}
      <Drawer
        open={Boolean(detailDto)}
        title={`会员账户全景 — ${detailDto?.name ?? ''} (${detailDto?.cardNo ?? ''})`}
        width={820}
        onClose={() => setDetailDto(null)}
        extra={
          detailDto && (
            <Space>
              {canRecharge && (
                <Button type="primary" onClick={() => openRechargeModal(detailDto)}>
                  储值充值
                </Button>
              )}
              {detailDto.balancePrincipalFen > 0 && (
                <Button
                  danger
                  onClick={() => {
                    setRefundBalTarget(detailDto);
                    setRefundBalYuan(Number(fenToYuanString(detailDto.balancePrincipalFen)));
                    setClearGiftOnRefund(true);
                    setRefundBalReason('会员申请退卡退储值');
                  }}
                >
                  退卡 / 退储值
                </Button>
              )}
            </Space>
          )
        }
      >
        {detailDto && (
          <>
            <Descriptions bordered size="small" column={3} style={{ marginBottom: 14 }}>
              <Descriptions.Item label="手机号">{detailDto.phone}</Descriptions.Item>
              <Descriptions.Item label="等级">{detailDto.levelName}</Descriptions.Item>
              <Descriptions.Item label="可用积分">
                <strong>{detailDto.points}</strong>
              </Descriptions.Item>
              <Descriptions.Item label="储值本金">
                <strong style={{ color: '#16a34a' }}>
                  {fenToYuanString(detailDto.balancePrincipalFen, true)}
                </strong>
              </Descriptions.Item>
              <Descriptions.Item label="储值赠送金">
                <strong style={{ color: '#2563eb' }}>
                  {fenToYuanString(detailDto.balanceGiftFen, true)}
                </strong>
              </Descriptions.Item>
              <Descriptions.Item label="储值总余额">
                <strong>{fenToYuanString(detailDto.totalBalanceFen, true)}</strong>
              </Descriptions.Item>
            </Descriptions>

            <Tabs
              items={[
                {
                  key: 'balance',
                  label: `储值本金/赠送金流水 (${detailDto.balanceLedgers.length})`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      pagination={{ pageSize: 8 }}
                      dataSource={detailDto.balanceLedgers}
                      columns={[
                        { title: '类型', dataIndex: 'bizTypeLabel', width: 125 },
                        { title: '单号', dataIndex: 'bizNo', width: 145 },
                        {
                          title: '本金变动',
                          dataIndex: 'principalChangeFen',
                          align: 'right',
                          render: (v: number) => fenToYuanString(v, true),
                        },
                        {
                          title: '赠送金变动',
                          dataIndex: 'giftChangeFen',
                          align: 'right',
                          render: (v: number) => fenToYuanString(v, true),
                        },
                        {
                          title: '变动后本/赠余额',
                          align: 'right',
                          render: (_, r) =>
                            `${fenToYuanString(r.principalAfterFen)} / ${fenToYuanString(r.giftAfterFen)}`,
                        },
                        {
                          title: '时间',
                          dataIndex: 'createdAt',
                          width: 155,
                          render: (v: number) => formatDateTime(v),
                        },
                      ]}
                    />
                  ),
                },
                {
                  key: 'points',
                  label: `积分明细流水 (${detailDto.pointsLedgers.length})`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      pagination={{ pageSize: 8 }}
                      dataSource={detailDto.pointsLedgers}
                      columns={[
                        { title: '类型', dataIndex: 'bizTypeLabel', width: 135 },
                        {
                          title: '积分变动',
                          dataIndex: 'pointsChange',
                          align: 'right',
                          render: (v: number) => (
                            <strong style={{ color: v > 0 ? '#16a34a' : '#dc2626' }}>
                              {v > 0 ? `+${v}` : v}
                            </strong>
                          ),
                        },
                        { title: '变动后余额', dataIndex: 'pointsAfter', align: 'right' },
                        { title: '说明', dataIndex: 'remark', ellipsis: true },
                        {
                          title: '时间',
                          dataIndex: 'createdAt',
                          width: 155,
                          render: (v: number) => formatDateTime(v),
                        },
                      ]}
                    />
                  ),
                },
                {
                  key: 'orders',
                  label: `近期消费记录 (${detailDto.recentOrders.length})`,
                  children: (
                    <Table
                      rowKey="orderId"
                      size="small"
                      pagination={{ pageSize: 8 }}
                      dataSource={detailDto.recentOrders}
                      columns={[
                        { title: '订单号', dataIndex: 'orderNo', width: 165 },
                        {
                          title: '实付金额',
                          dataIndex: 'payableAmountFen',
                          align: 'right',
                          render: (v: number) => fenToYuanString(v, true),
                        },
                        { title: '获赠积分', dataIndex: 'pointsEarned', align: 'right' },
                        { title: '状态', dataIndex: 'status', width: 95 },
                        {
                          title: '下单时间',
                          dataIndex: 'createdAt',
                          render: (v: number) => formatDateTime(v),
                        },
                      ]}
                    />
                  ),
                },
              ]}
            />
          </>
        )}
      </Drawer>

      {/* 储值充值弹窗 */}
      <Modal
        open={Boolean(rechargeTarget)}
        title={`会员储值充值 — ${rechargeTarget?.name ?? ''} (${rechargeTarget?.cardNo ?? ''})`}
        okText="确认收款并充值入账"
        onOk={() => void handleSubmitRecharge()}
        onCancel={() => setRechargeTarget(null)}
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <Space wrap>
            {[100, 200, 500, 1000].map((y) => (
              <Button key={y} size="small" onClick={() => handlePrincipalChange(y)}>
                充 ¥{y}
              </Button>
            ))}
          </Space>
          <InputNumber
            size="large"
            min={1}
            precision={2}
            addonBefore="实收本金 ¥"
            value={rechargePrincipalYuan}
            onChange={handlePrincipalChange}
            style={{ width: '100%' }}
          />
          <InputNumber
            min={0}
            precision={2}
            addonBefore="赠送金额 ¥"
            value={rechargeGiftYuan}
            onChange={(v) => setRechargeGiftYuan(v ?? 0)}
            style={{ width: '100%' }}
          />
          <InputNumber
            min={0}
            precision={0}
            addonBefore="赠送积分"
            value={rechargeGiftPts}
            onChange={(v) => setRechargeGiftPts(v ?? 0)}
            style={{ width: '100%' }}
          />
          <Select
            style={{ width: '100%' }}
            value={rechargePayMethod}
            onChange={setRechargePayMethod}
            options={[
              { value: 'wechat', label: '微信收款' },
              { value: 'alipay', label: '支付宝收款' },
              { value: 'cash', label: '现金收款（计入当班现金）' },
              { value: 'bankcard', label: '银行卡收款' },
            ]}
          />
          <Input
            placeholder="充值备注（选填）"
            value={rechargeRemark}
            onChange={(e) => setRechargeRemark(e.target.value)}
          />
        </Space>
      </Modal>

      {/* 退储值弹窗 */}
      <Modal
        open={Boolean(refundBalTarget)}
        title={`会员退卡 / 退储值 — ${refundBalTarget?.name ?? ''}`}
        okText="确认退还本金"
        okButtonProps={{ danger: true }}
        onOk={() => void executeRefundBalance()}
        onCancel={() => setRefundBalTarget(null)}
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <Alert
            type="warning"
            showIcon
            message={`当前可退本金上限：${fenToYuanString(refundBalTarget?.balancePrincipalFen ?? 0, true)}；赠送金 ${fenToYuanString(refundBalTarget?.balanceGiftFen ?? 0, true)} 不可退现金。`}
          />
          <InputNumber
            size="large"
            min={0.01}
            max={Number(fenToYuanString(refundBalTarget?.balancePrincipalFen ?? 0))}
            precision={2}
            addonBefore="退还本金 ¥"
            value={refundBalYuan}
            onChange={(v) => setRefundBalYuan(v ?? 0)}
            style={{ width: '100%' }}
          />
          <Checkbox checked={clearGiftOnRefund} onChange={(e) => setClearGiftOnRefund(e.target.checked)}>
            同时清零作废剩余赠送金
          </Checkbox>
          <Input
            placeholder="必填退储值原因"
            value={refundBalReason}
            onChange={(e) => setRefundBalReason(e.target.value)}
          />
        </Space>
      </Modal>

      {/* 积分兑换/手动调整弹窗 */}
      <Modal
        open={Boolean(ptsTarget)}
        title={`积分兑换 / 手动调整 — ${ptsTarget?.name ?? ''} (当前 ${ptsTarget?.points ?? 0} 分)`}
        okText="确认提交"
        onOk={() => void executePointsAdjust()}
        onCancel={() => setPtsTarget(null)}
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <Radio.Group
            value={ptsMode}
            onChange={(e) => setPtsMode(e.target.value as 'exchange' | 'adjust')}
            optionType="button"
            buttonStyle="solid"
          >
            <Radio.Button value="exchange">积分兑换礼品（扣积分）</Radio.Button>
            <Radio.Button value="adjust">手工调账（正数加/负数减）</Radio.Button>
          </Radio.Group>
          <InputNumber
            size="large"
            precision={0}
            addonBefore={ptsMode === 'exchange' ? '消耗积分' : '变动积分'}
            value={ptsDelta}
            onChange={(v) => setPtsDelta(v ?? 0)}
            style={{ width: '100%' }}
          />
          <Input
            placeholder="请填写兑换礼品名称或调账原因"
            value={ptsReason}
            onChange={(e) => setPtsReason(e.target.value)}
          />
        </Space>
      </Modal>

      {/* 等级保存弹窗 */}
      <Modal
        open={levelModalOpen}
        title={editingLevel ? `编辑等级 — ${editingLevel.name}` : '新增会员等级'}
        onOk={() => {
          levelForm.validateFields().then((vals) => {
            invokeIpc('member:saveLevel', {
              id: editingLevel?.id,
              name: vals.name,
              sort: vals.sort,
              upgradeSpentFen:
                vals.upgradeSpentYuan !== null && vals.upgradeSpentYuan !== undefined
                  ? yuanToFen(vals.upgradeSpentYuan)
                  : null,
              upgradePoints: vals.upgradePoints ?? null,
              discountBp: foldToBp(vals.discountFold),
              useMemberPrice: vals.useMemberPrice,
              birthdayDiscountBp:
                vals.birthdayDiscountFold !== null && vals.birthdayDiscountFold !== undefined
                  ? foldToBp(vals.birthdayDiscountFold)
                  : null,
            }).then((res) => {
              if (!res.ok) return showAppError(res.error);
              message.success('会员等级已保存');
              setLevelModalOpen(false);
              reloadAll();
            });
          });
        }}
        onCancel={() => setLevelModalOpen(false)}
      >
        <Form form={levelForm} layout="vertical">
          <Form.Item name="name" label="等级名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="sort" label="等级排序（越大等级越高）">
            <InputNumber style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="discountFold" label="平时折扣（如 9.5 表示 9.5 折，10 表示不打折）">
            <InputNumber min={1} max={10} step={0.5} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="birthdayDiscountFold" label="生日当天折扣（选填，如 8 表示 8 折）">
            <InputNumber min={1} max={10} step={0.5} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="upgradeSpentYuan" label="累计消费满（元）自动升级（选填）">
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="upgradePoints" label="积分满自动升级（选填）">
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="useMemberPrice" label="享受商品会员特惠价" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      {/* 充值规则保存弹窗 */}
      <Modal
        open={ruleModalOpen}
        title={editingRule ? '编辑充值赠送规则' : '新增充值赠送规则'}
        onOk={() => {
          ruleForm.validateFields().then((vals) => {
            invokeIpc('member:saveRechargeRule', {
              id: editingRule?.id,
              name: vals.name,
              minAmountFen: yuanToFen(vals.minYuan),
              giftAmountFen: yuanToFen(vals.giftYuan),
              giftPoints: vals.giftPoints ?? 0,
              status: vals.enabled ? 1 : 0,
            }).then((res) => {
              if (!res.ok) return showAppError(res.error);
              message.success('充值规则已保存');
              setRuleModalOpen(false);
              reloadAll();
            });
          });
        }}
        onCancel={() => setRuleModalOpen(false)}
      >
        <Form form={ruleForm} layout="vertical">
          <Form.Item name="name" label="活动名称" rules={[{ required: true }]}>
            <Input placeholder="如：充500送50" />
          </Form.Item>
          <Form.Item name="minYuan" label="单笔实充门槛（元）" rules={[{ required: true }]}>
            <InputNumber min={1} precision={2} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="giftYuan" label="赠送金额（元）" rules={[{ required: true }]}>
            <InputNumber min={0} precision={2} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="giftPoints" label="额外赠送积分">
            <InputNumber min={0} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="enabled" label="启用状态" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      {/* 挂账客户编辑弹窗 */}
      <Modal
        open={creditModalOpen}
        title={editingCredit ? '编辑挂账客户' : '新增挂账客户'}
        onOk={() => {
          creditForm.validateFields().then((vals) => {
            invokeIpc('credit:saveAccount', {
              id: editingCredit?.id,
              name: vals.name,
              phone: vals.phone ?? '',
              creditLimitFen:
                vals.creditLimitYuan !== null && vals.creditLimitYuan !== undefined
                  ? yuanToFen(vals.creditLimitYuan)
                  : null,
              status: 1,
              remark: vals.remark ?? '',
            }).then((res) => {
              if (!res.ok) return showAppError(res.error);
              message.success('挂账客户已保存');
              setCreditModalOpen(false);
              reloadAll();
            });
          });
        }}
        onCancel={() => setCreditModalOpen(false)}
      >
        <Form form={creditForm} layout="vertical">
          <Form.Item name="name" label="客户/单位名称" rules={[{ required: true }]}>
            <Input placeholder="如：周边物业公司 / 熟客老李" />
          </Form.Item>
          <Form.Item name="phone" label="联系电话">
            <Input />
          </Form.Item>
          <Form.Item name="creditLimitYuan" label="赊账授信上限（元，留空不限额）">
            <InputNumber min={0} precision={2} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="remark" label="备注">
            <Input />
          </Form.Item>
        </Form>
      </Modal>

      {/* 挂账还款弹窗 */}
      <Modal
        open={Boolean(repayTarget)}
        title={`登记挂账还款 — ${repayTarget?.name ?? ''}`}
        okText="确认还款核销"
        onOk={() => {
          if (!repayTarget) return;
          invokeIpc('credit:repayAccount', {
            creditAccountId: repayTarget.id,
            amountFen: yuanToFen(repayYuan),
            payMethod: repayMethod,
            remark: repayRemark.trim(),
          }).then((res) => {
            if (!res.ok) return showAppError(res.error);
            message.success('还款核销已入账！');
            setRepayTarget(null);
            reloadAll();
          });
        }}
        onCancel={() => setRepayTarget(null)}
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <Typography.Text>
            当前欠款余额：
            <strong style={{ color: '#dc2626' }}>
              {fenToYuanString(repayTarget?.balanceFen ?? 0, true)}
            </strong>
          </Typography.Text>
          <InputNumber
            size="large"
            min={0.01}
            max={Number(fenToYuanString(repayTarget?.balanceFen ?? 0))}
            precision={2}
            addonBefore="本次还款金额 ¥"
            value={repayYuan}
            onChange={(v) => setRepayYuan(v ?? 0)}
            style={{ width: '100%' }}
          />
          <Select
            style={{ width: '100%' }}
            value={repayMethod}
            onChange={setRepayMethod}
            options={[
              { value: 'cash', label: '现金还款' },
              { value: 'wechat', label: '微信转账' },
              { value: 'alipay', label: '支付宝转账' },
              { value: 'bankcard', label: '银行对公转账' },
            ]}
          />
          <Input
            placeholder="还款备注（选填）"
            value={repayRemark}
            onChange={(e) => setRepayRemark(e.target.value)}
          />
        </Space>
      </Modal>

      {/* 挂账客户流水抽屉 */}
      <Drawer
        open={Boolean(creditDrawerAcc)}
        title={`挂账往来流水 — ${creditDrawerAcc?.name ?? ''}`}
        width={680}
        onClose={() => setCreditDrawerAcc(null)}
      >
        <Table
          rowKey="id"
          size="small"
          dataSource={creditLedgers}
          pagination={{ pageSize: 12 }}
          columns={[
            { title: '类型', dataIndex: 'bizTypeLabel', width: 125 },
            { title: '单号', dataIndex: 'bizNo', width: 155 },
            {
              title: '欠款变动',
              dataIndex: 'amountChangeFen',
              align: 'right',
              render: (v: number) => (
                <strong style={{ color: v > 0 ? '#dc2626' : '#16a34a' }}>
                  {v > 0 ? `+${fenToYuanString(v, true)}` : fenToYuanString(v, true)}
                </strong>
              ),
            },
            {
              title: '变动后欠款',
              dataIndex: 'balanceAfterFen',
              align: 'right',
              render: (v: number) => fenToYuanString(v, true),
            },
            {
              title: '时间',
              dataIndex: 'createdAt',
              width: 155,
              render: (v: number) => formatDateTime(v),
            },
          ]}
        />
      </Drawer>
    </Card>
  );
};
