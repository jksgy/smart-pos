/**
 * 收银前台主界面（横屏 60% / 40% 经典高对比度大按钮布局，见需求第 5.1 节 & 第 8 节）
 *
 * 第 1 阶段已完整实装：
 * - 顶部状态栏（店名、机号、当班收银员、角色与最大折扣额度、实时时钟、打印机状态、深浅主题、前后台按权限切换、锁屏、退出）；
 * - 60% 购物车区表头与第 3 阶段扫码/计价预留位；
 * - 40% 超大字号（≥48px）应收合计面板、会员状态卡、触摸屏大按钮阵列（≥54px 高）；
 * - 真实联动功能：F1 快捷键速查、F6 折扣权限与店长单次授权验证、F9 开钱箱（含无权限自动弹店长授权 + 审计日志）、联机测试小票预览、Ctrl+L 锁屏；
 * - 底部动态快捷键提示条。
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Button,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  SettingOutlined,
  LockOutlined,
  LogoutOutlined,
  PrinterOutlined,
  QuestionCircleOutlined,
  BulbOutlined,
  KeyOutlined,
  InboxOutlined,
  PercentageOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { bpToFoldString, foldToBp } from '@shared/money';
import { canApplyDiscount, hasPermission } from '@shared/permissions';
import { formatDateTime } from '@shared/utils/biz-date';
import { invokeIpc, showAppError } from '../../api/ipc-client';
import { useHasPermission } from '../../components/PermissionGuard';
import { useAppStore } from '../../stores/app-store';
import { playBeepError, playBeepSuccess } from '../../utils/sound';

export const PosWorkspacePage: React.FC = () => {
  const session = useAppStore((s) => s.session);
  const businessSettings = useAppStore((s) => s.businessSettings);
  const printerConfig = useAppStore((s) => s.printerConfig);
  const hotkeys = useAppStore((s) => s.hotkeys);
  const switchWorkspace = useAppStore((s) => s.switchWorkspace);
  const setLocked = useAppStore((s) => s.setLocked);
  const clearSession = useAppStore((s) => s.clearSession);
  const updateBusinessState = useAppStore((s) => s.updateBusinessState);
  const requestSupervisorAuth = useAppStore((s) => s.requestSupervisorAuth);

  const canEnterAdmin = useHasPermission('admin.access');

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [helpOpen, setHelpOpen] = useState(false);
  const [drawerModalOpen, setDrawerModalOpen] = useState(false);
  const [drawerReason, setDrawerReason] = useState('日常备零/兑零');
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [discountModalOpen, setDiscountModalOpen] = useState(false);
  const [targetFold, setTargetFold] = useState<number>(8.5);
  const [receiptPreview, setReceiptPreview] = useState<{ text: string; path: string } | null>(null);
  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [pwdForm] = Form.useForm<{ oldPassword: string; newPassword: string }>();

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const handleOpenHelp = useCallback(() => setHelpOpen(true), []);
  const handleOpenDrawerModal = useCallback(() => setDrawerModalOpen(true), []);
  const handleOpenDiscountCheck = useCallback(() => setDiscountModalOpen(true), []);

  // 收银台全局功能键监听（F1 / F6 / F9 等）
  useEffect(() => {
    if (!session || session.locked) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (helpOpen || drawerModalOpen || discountModalOpen || pwdModalOpen || receiptPreview) {
        return;
      }
      const keyUpper = e.key.toUpperCase();
      if (keyUpper === hotkeys.help.toUpperCase()) {
        e.preventDefault();
        handleOpenHelp();
      } else if (keyUpper === hotkeys.openDrawer.toUpperCase()) {
        e.preventDefault();
        handleOpenDrawerModal();
      } else if (keyUpper === hotkeys.orderDiscount.toUpperCase()) {
        e.preventDefault();
        handleOpenDiscountCheck();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    session,
    hotkeys,
    helpOpen,
    drawerModalOpen,
    discountModalOpen,
    pwdModalOpen,
    receiptPreview,
    handleOpenHelp,
    handleOpenDrawerModal,
    handleOpenDiscountCheck,
  ]);

  if (!session) return null;

  const isDark = businessSettings.posTheme === 'dark';

  const handleToggleTheme = async (): Promise<void> => {
    const nextTheme = isDark ? 'light' : 'dark';
    // 若有业务设置权限则持久化，否则仅更新当前本地状态方便收银员调节护眼模式
    if (hasPermission(session.permissions, 'setting.business.manage', session.isOwner)) {
      const res = await invokeIpc('setting:updateBusiness', {
        ...businessSettings,
        posTheme: nextTheme,
      });
      if (res.ok) updateBusinessState(res.data);
    } else {
      updateBusinessState({ ...businessSettings, posTheme: nextTheme });
    }
  };

  const handleLock = async (): Promise<void> => {
    const res = await invokeIpc('auth:lock');
    if (res.ok) setLocked(true);
  };

  const handleLogout = async (): Promise<void> => {
    await invokeIpc('auth:logout');
    clearSession();
  };

  /** 执行开钱箱：若当前收银员无权限，自动拉起店长单次授权并附带 grantToken 重试 */
  const executeOpenDrawer = async (grantToken?: string): Promise<void> => {
    setDrawerLoading(true);
    const res = await invokeIpc('hardware:openCashDrawer', {
      reason: drawerReason,
      grantToken,
    });
    setDrawerLoading(false);

    if (res.ok) {
      playBeepSuccess(businessSettings.enableSound);
      setDrawerModalOpen(false);
      message.success(res.data.previewText);
      return;
    }

    if (res.error.code === 'PERMISSION_DENIED' && res.error.authRequirement?.canOverride) {
      playBeepError(businessSettings.enableSound);
      const auth = await requestSupervisorAuth({
        title: '手动弹开钱箱',
        requiredPermission: 'pos.open_drawer',
        defaultReason: drawerReason,
      });
      if (auth) {
        await executeOpenDrawer(auth.grantToken);
      }
      return;
    }

    showAppError(res.error);
  };

  /** 验证整单折扣权限与店长授权闭环 */
  const handleVerifyDiscount = async (): Promise<void> => {
    const bp = foldToBp(targetFold);
    const hasPerm = hasPermission(session.permissions, 'pos.discount', session.isOwner);
    const withinLimit = canApplyDiscount(
      session.employee.effectiveMaxDiscountBp,
      bp,
      session.isOwner,
    );

    if (hasPerm && withinLimit) {
      playBeepSuccess(businessSettings.enableSound);
      message.success(
        `权限校验通过：您的账号可直接执行 ${bpToFoldString(bp)}（最大允许 ${bpToFoldString(session.employee.effectiveMaxDiscountBp)}）`,
      );
      setDiscountModalOpen(false);
      return;
    }

    playBeepError(businessSettings.enableSound);
    const auth = await requestSupervisorAuth({
      title: `整单打折 (${bpToFoldString(bp)})`,
      requiredPermission: 'pos.discount',
      requiredDiscountBp: bp,
      defaultReason: `申请整单 ${bpToFoldString(bp)}`,
    });
    if (auth) {
      message.success(
        `已由「${auth.authorizerName}（${auth.roleName}）」现场授权放行 ${bpToFoldString(bp)}，并记录审计日志！`,
      );
      setDiscountModalOpen(false);
    }
  };

  const handleTestPrint = async (): Promise<void> => {
    const res = await invokeIpc('hardware:testPrint');
    if (!res.ok) {
      showAppError(res.error);
      return;
    }
    playBeepSuccess(businessSettings.enableSound);
    setReceiptPreview({ text: res.data.previewText, path: res.data.filePath });
  };

  const handleChangeOwnPwd = async (): Promise<void> => {
    try {
      const vals = await pwdForm.validateFields();
      const res = await invokeIpc('auth:changeOwnPassword', vals);
      if (!res.ok) {
        showAppError(res.error);
        return;
      }
      message.success('密码修改成功，下次登录请使用新密码');
      setPwdModalOpen(false);
      pwdForm.resetFields();
    } catch {
      // 忽略表单校验错误
    }
  };

  return (
    <div
      className={isDark ? 'pos-shell-dark' : 'pos-shell-light'}
      style={{
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--pos-bg)',
        color: 'var(--pos-text)',
      }}
    >
      {/* 顶部状态栏 */}
      <header
        style={{
          height: 52,
          background: 'var(--pos-header-bg)',
          color: 'var(--pos-header-text)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 16px',
          flexShrink: 0,
        }}
      >
        <Space size={14}>
          <span style={{ fontSize: 18, fontWeight: 700, letterSpacing: 0.5 }}>
            {session.store.name}
          </span>
          <Tag color="blue" style={{ margin: 0 }}>
            机号 {session.terminal.code} · {session.terminal.name}
          </Tag>
          <Tag color="cyan" style={{ margin: 0 }}>
            收银员：{session.employee.name} ({session.employee.code} / {session.employee.roleName})
          </Tag>
          <Badge
            status="success"
            text={
              <span style={{ color: '#cbd5e1', fontSize: 13 }}>
                打印机：{printerConfig.connectionType === 'simulator' ? '模拟就绪' : printerConfig.target} ({printerConfig.paperWidth}mm)
              </span>
            }
          />
        </Space>

        <Space size={8}>
          <span style={{ fontFamily: 'Consolas, monospace', fontSize: 15, marginRight: 6 }}>
            {formatDateTime(nowMs)}
          </span>
          <Button
            size="small"
            ghost
            icon={<BulbOutlined />}
            onClick={handleToggleTheme}
          >
            {isDark ? '浅色' : '深色'}
          </Button>
          <Button
            size="small"
            ghost
            icon={<KeyOutlined />}
            onClick={() => setPwdModalOpen(true)}
          >
            改密
          </Button>
          <Button
            size="small"
            ghost
            icon={<LockOutlined />}
            onClick={handleLock}
          >
            锁屏 ({hotkeys.lockScreen})
          </Button>
          {canEnterAdmin && (
            <Button
              size="small"
              type="primary"
              icon={<SettingOutlined />}
              onClick={() => switchWorkspace('admin')}
            >
              后台管理
            </Button>
          )}
          <Button
            size="small"
            danger
            icon={<LogoutOutlined />}
            onClick={handleLogout}
          >
            切换账号
          </Button>
        </Space>
      </header>

      {/* 主体横屏 60% / 40% 分栏 */}
      <main
        style={{
          flex: 1,
          display: 'flex',
          gap: 12,
          padding: 12,
          minHeight: 0,
        }}
      >
        {/* 左侧 60%：扫码录入栏 + 购物车明细列表 */}
        <section
          style={{
            flex: '0 0 60%',
            background: 'var(--pos-panel-bg)',
            border: '1px solid var(--pos-border)',
            borderRadius: 10,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--pos-border)',
              display: 'flex',
              gap: 10,
              alignItems: 'center',
            }}
          >
            <Input
              size="large"
              placeholder="请扫描商品条码，或输入商品编码 / 拼音首字母（如 kkkl）回车（第 2-3 阶段启用实时检索）"
              style={{ fontSize: 16 }}
              disabled
            />
            <Tag color="processing" style={{ padding: '6px 10px', fontSize: 13, margin: 0 }}>
              最大折扣权限：{bpToFoldString(session.employee.effectiveMaxDiscountBp)}
            </Tag>
          </div>

          {/* 表头 */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '52px 140px 1fr 90px 90px 80px 80px 100px',
              padding: '10px 14px',
              fontWeight: 700,
              fontSize: 14,
              borderBottom: '2px solid var(--pos-border)',
              color: 'var(--pos-subtext)',
            }}
          >
            <span>序号</span>
            <span>条码</span>
            <span>商品名称</span>
            <span>规格</span>
            <span style={{ textAlign: 'right' }}>单价</span>
            <span style={{ textAlign: 'center' }}>数量</span>
            <span style={{ textAlign: 'center' }}>折扣</span>
            <span style={{ textAlign: 'right' }}>小计</span>
          </div>

          {/* 购物车空态说明 */}
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24,
              color: 'var(--pos-subtext)',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: 20, fontWeight: 600, marginBottom: 8 }}>
              收银台框架已就绪（第 1 阶段）
            </div>
            <div style={{ maxWidth: 500, lineHeight: 1.7, fontSize: 14 }}>
              当前已完成数据库 62 张表建模、首次运行向导、员工登录、锁屏保护、RBAC 角色权限与店长单次授权闭环。
              <br />
              您可以点击右侧 <strong>「开钱箱 ({hotkeys.openDrawer})」</strong>、
              <strong>「整单折扣 ({hotkeys.orderDiscount})」</strong> 或{' '}
              <strong>「打印测试小票」</strong> 体验权限控制与店长授权！
            </div>
          </div>
        </section>

        {/* 右侧 40%：超大应收金额 + 会员卡面板 + 大尺寸触摸功能按钮 */}
        <section
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            minWidth: 0,
          }}
        >
          {/* 顶部应收合计区（字号 >= 48px） */}
          <div
            style={{
              background: 'var(--pos-total-bg)',
              border: '2px solid var(--pos-total-border)',
              borderRadius: 10,
              padding: '14px 20px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--pos-subtext)' }}>
                应收合计（元）
              </div>
              <div style={{ fontSize: 13, color: 'var(--pos-subtext)', marginTop: 6 }}>
                共 <strong>0</strong> 件 · 已优惠 <strong>¥0.00</strong>
              </div>
            </div>
            <div
              style={{
                fontSize: 54,
                fontWeight: 800,
                lineHeight: 1,
                color: 'var(--pos-total-price)',
                fontFamily: 'Consolas, "Microsoft YaHei", sans-serif',
              }}
            >
              ¥0.00
            </div>
          </div>

          {/* 中间会员信息区 */}
          <div
            style={{
              background: 'var(--pos-panel-bg)',
              border: '1px solid var(--pos-border)',
              borderRadius: 10,
              padding: '12px 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Space size={10}>
              <UserOutlined style={{ fontSize: 22, color: '#2563eb' }} />
              <div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>当前未关联会员</div>
                <div style={{ fontSize: 12, color: 'var(--pos-subtext)' }}>
                  按 {hotkeys.member} 输入手机号或扫会员卡（第 6 阶段接入积分储值）
                </div>
              </div>
            </Space>
            <Tag>散客收银</Tag>
          </div>

          {/* 下方大按钮网格（所有按钮高度 >= 54px，适配触摸屏） */}
          <div
            style={{
              flex: 1,
              background: 'var(--pos-panel-bg)',
              border: '1px solid var(--pos-border)',
              borderRadius: 10,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: 10,
              }}
            >
              <button type="button" className="pos-touch-btn" onClick={handleOpenHelp}>
                <span><QuestionCircleOutlined /> 快捷键帮助</span>
                <span className="pos-hotkey-badge">{hotkeys.help}</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn pos-touch-btn-warn"
                onClick={handleOpenDiscountCheck}
              >
                <span><PercentageOutlined /> 整单折扣测试</span>
                <span className="pos-hotkey-badge">{hotkeys.orderDiscount} · 含授权演示</span>
              </button>

              <button
                type="button"
                className="pos-touch-btn pos-touch-btn-warn"
                onClick={handleOpenDrawerModal}
              >
                <span><InboxOutlined /> 开钱箱</span>
                <span className="pos-hotkey-badge">{hotkeys.openDrawer} · 需权限/授权</span>
              </button>

              <button type="button" className="pos-touch-btn" onClick={handleTestPrint}>
                <span><PrinterOutlined /> 打印测试小票</span>
                <span className="pos-hotkey-badge">预览 {printerConfig.paperWidth}mm</span>
              </button>

              <button type="button" className="pos-touch-btn" disabled>
                <span>挂单 / 取单</span>
                <span className="pos-hotkey-badge">{hotkeys.suspend} / {hotkeys.resume} (阶段3)</span>
              </button>

              <button type="button" className="pos-touch-btn" disabled>
                <span>退货 / 交接班</span>
                <span className="pos-hotkey-badge">{hotkeys.refund} / {hotkeys.shift} (阶段4)</span>
              </button>
            </div>

            <button type="button" className="pos-touch-btn pos-touch-btn-primary" disabled>
              <span>收款结账（第 3 阶段开放） · {hotkeys.checkout} / 空格</span>
            </button>
          </div>
        </section>
      </main>

      {/* 底部快捷键提示条 */}
      <footer
        style={{
          height: 36,
          background: 'var(--pos-footer-bg)',
          color: 'var(--pos-footer-text)',
          display: 'flex',
          alignItems: 'center',
          gap: 18,
          padding: '0 16px',
          fontSize: 12,
          overflowX: 'auto',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <span><strong>{hotkeys.help}</strong> 帮助</span>
        <span><strong>{hotkeys.member}</strong> 会员</span>
        <span><strong>{hotkeys.search}</strong> 搜索</span>
        <span><strong>{hotkeys.suspend}/{hotkeys.resume}</strong> 挂取单</span>
        <span><strong>{hotkeys.orderDiscount}</strong> 整单折扣</span>
        <span><strong>{hotkeys.refund}</strong> 退货</span>
        <span><strong>{hotkeys.reprint}</strong> 重打</span>
        <span><strong>{hotkeys.openDrawer}</strong> 开钱箱</span>
        <span><strong>{hotkeys.shift}</strong> 交接班</span>
        <span><strong>{hotkeys.priceQuery}</strong> 查价</span>
        <span><strong>{hotkeys.checkout}/空格</strong> 结账</span>
        <span><strong>{hotkeys.lockScreen}</strong> 锁屏</span>
      </footer>

      {/* 弹窗 1：F1 快捷键速查 */}
      <Modal
        open={helpOpen}
        title="收银员键盘快捷键速查表"
        onCancel={() => setHelpOpen(false)}
        footer={<Button type="primary" onClick={() => setHelpOpen(false)}>知道了 (Esc)</Button>}
        width={620}
      >
        <Descriptions bordered size="small" column={2}>
          <Descriptions.Item label="Enter">确认 / 添加商品</Descriptions.Item>
          <Descriptions.Item label="+ / -">当前行数量加 / 减 1</Descriptions.Item>
          <Descriptions.Item label="*">修改商品数量</Descriptions.Item>
          <Descriptions.Item label="/">单品改价</Descriptions.Item>
          <Descriptions.Item label="Delete">删除当前商品行</Descriptions.Item>
          <Descriptions.Item label="↑ / ↓">上下选择购物车行</Descriptions.Item>
          <Descriptions.Item label={hotkeys.help}>打开帮助</Descriptions.Item>
          <Descriptions.Item label={hotkeys.member}>会员查询/新增</Descriptions.Item>
          <Descriptions.Item label={hotkeys.search}>商品模糊搜索</Descriptions.Item>
          <Descriptions.Item label={`${hotkeys.suspend} / ${hotkeys.resume}`}>挂单 / 取单</Descriptions.Item>
          <Descriptions.Item label={hotkeys.orderDiscount}>整单折扣</Descriptions.Item>
          <Descriptions.Item label={hotkeys.refund}>退货退款</Descriptions.Item>
          <Descriptions.Item label={hotkeys.reprint}>重打小票</Descriptions.Item>
          <Descriptions.Item label={hotkeys.openDrawer}>手动弹开钱箱</Descriptions.Item>
          <Descriptions.Item label={hotkeys.shift}>交接班</Descriptions.Item>
          <Descriptions.Item label={hotkeys.priceQuery}>价格查询</Descriptions.Item>
          <Descriptions.Item label={`${hotkeys.checkout} / 空格`}>收款结账</Descriptions.Item>
          <Descriptions.Item label={hotkeys.lockScreen}>一键锁屏</Descriptions.Item>
        </Descriptions>
      </Modal>

      {/* 弹窗 2：F9 手动开钱箱（验证 RBAC + 店长授权 + 审计日志） */}
      <Modal
        open={drawerModalOpen}
        title="手动弹开钱箱"
        okText="弹开钱箱 (Enter)"
        cancelText="取消 (Esc)"
        confirmLoading={drawerLoading}
        onOk={() => executeOpenDrawer()}
        onCancel={() => setDrawerModalOpen(false)}
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          敏感操作保护：所有手动开钱箱行为均会记录操作人与原因；若当前账号无直接开钱箱权限，确认后将自动弹出「店长单次授权」。
        </Typography.Paragraph>
        <Select
          size="large"
          style={{ width: '100%' }}
          value={drawerReason}
          onChange={setDrawerReason}
          options={[
            { value: '日常备零/兑零', label: '日常备零 / 顾客兑换零钱' },
            { value: '盘点备用金', label: '班中清点备用金' },
            { value: '找零核对', label: '找零异议现场核对' },
          ]}
        />
      </Modal>

      {/* 弹窗 3：F6 整单折扣权限校验演示 */}
      <Modal
        open={discountModalOpen}
        title="整单折扣权限与店长授权验证"
        okText="执行折扣校验 (Enter)"
        cancelText="取消 (Esc)"
        onOk={handleVerifyDiscount}
        onCancel={() => setDiscountModalOpen(false)}
      >
        <Typography.Paragraph>
          您当前账号（<strong>{session.employee.roleName}</strong>）的最大折扣额度为：
          <Tag color="blue" style={{ marginLeft: 6 }}>
            {bpToFoldString(session.employee.effectiveMaxDiscountBp)}
          </Tag>
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ fontSize: 13 }}>
          试着输入一个超出您权限的折扣（例如收银员输入 8.5 折，店长输入 7.0 折），系统会自动弹出「店长/店主现场授权」窗口！
        </Typography.Paragraph>
        <Space align="center">
          <span>目标折扣（折）：</span>
          <InputNumber
            size="large"
            min={0}
            max={10}
            step={0.5}
            precision={1}
            value={targetFold}
            onChange={(v) => setTargetFold(v ?? 9.5)}
          />
          <Tag color="orange">{bpToFoldString(foldToBp(targetFold))}</Tag>
        </Space>
      </Modal>

      {/* 弹窗 4：测试小票模拟输出预览 */}
      <Modal
        open={Boolean(receiptPreview)}
        title="热敏小票模拟打印预览"
        onCancel={() => setReceiptPreview(null)}
        footer={<Button type="primary" onClick={() => setReceiptPreview(null)}>关闭预览</Button>}
        width={520}
      >
        {receiptPreview && (
          <>
            <pre className="receipt-preview-box">{receiptPreview.text}</pre>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              预览文件已保存至：{receiptPreview.path}
            </Typography.Text>
          </>
        )}
      </Modal>

      {/* 弹窗 5：修改本人登录密码 */}
      <Modal
        open={pwdModalOpen}
        title="修改本人登录密码"
        okText="保存新密码"
        onOk={handleChangeOwnPwd}
        onCancel={() => setPwdModalOpen(false)}
        destroyOnClose
      >
        <Form form={pwdForm} layout="vertical">
          <Form.Item
            name="oldPassword"
            label="原密码"
            rules={[{ required: true, message: '请输入原密码' }]}
          >
            <Input.Password size="large" />
          </Form.Item>
          <Form.Item
            name="newPassword"
            label="新密码（至少 4 位）"
            rules={[
              { required: true, message: '请输入新密码' },
              { min: 4, message: '新密码至少 4 位' },
            ]}
          >
            <Input.Password size="large" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
