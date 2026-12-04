/**
 * RBAC 角色与细粒度按钮级权限点定义（前后端共享）
 *
 * 规则（见需求第 4 节）：
 * - 角色 + 权限点模型，细化到按钮级别；
 * - 超级管理员（owner）拥有全部权限且不可删减；
 * - 收银员执行无权限操作时，可弹出“店长授权”窗口单次放行并记录授权人；
 * - 折扣权限单独校验最大折扣万分比（如 9500 = 9.5 折，数值越小折扣力度越大，0 = 免单）。
 */

export type PermissionModule =
  | 'pos'
  | 'product'
  | 'stock'
  | 'member'
  | 'promotion'
  | 'report'
  | 'employee'
  | 'setting'
  | 'system';

export interface PermissionDef {
  code: PermissionCode;
  name: string;
  module: PermissionModule;
  sort: number;
  /** 是否支持在收银台触发“店长单次授权” */
  allowSupervisorOverride?: boolean;
}

export const PERMISSION_MODULE_LABELS: Record<PermissionModule, string> = {
  pos: '收银前台',
  product: '商品管理',
  stock: '库存与采购',
  member: '会员管理',
  promotion: '促销营销',
  report: '报表中心',
  employee: '员工与权限',
  setting: '系统设置',
  system: '数据与安全',
};

/** 全部权限点代码字面量联合类型 */
export const PERMISSION_CODES = [
  // 1. 收银前台 (pos)
  'pos.access',
  'pos.checkout',
  'pos.suspend',
  'pos.delete_line',
  'pos.clear_cart',
  'pos.change_price',
  'pos.discount',
  'pos.mark_gift',
  'pos.quick_create_product',
  'pos.refund_with_order',
  'pos.refund_without_order',
  'pos.reprint',
  'pos.open_drawer',
  'pos.shift_handover',
  'pos.daily_settlement',
  'pos.practice_mode',
  'pos.credit_sale',

  // 2. 后台总入口与商品管理 (product)
  'admin.access',
  'product.view',
  'product.create',
  'product.update',
  'product.delete',
  'product.change_price',
  'product.cost_view',
  'product.import_export',
  'product.print_label',
  'product.category.manage',
  'product.supplier.manage',

  // 3. 库存管理 (stock)
  'stock.view',
  'stock.purchase.create',
  'stock.purchase.approve',
  'stock.return.create',
  'stock.return.approve',
  'stock.stocktake.create',
  'stock.stocktake.approve',
  'stock.adjust.create',
  'stock.adjust.approve',
  'stock.ledger.view',
  'stock.supplier_payment',

  // 4. 会员管理 (member)
  'member.view',
  'member.create',
  'member.update',
  'member.level.manage',
  'member.recharge',
  'member.recharge_refund',
  'member.points_adjust',
  'member.import_export',

  // 5. 促销引擎 (promotion)
  'promotion.view',
  'promotion.manage',
  'promotion.coupon.manage',

  // 6. 报表中心 (report)
  'report.dashboard.view',
  'report.sales.view',
  'report.profit.view',
  'report.stock.view',
  'report.member.view',
  'report.shift.view',
  'report.export',
  'report.audit_log.view',

  // 7. 员工管理 (employee)
  'employee.view',
  'employee.manage',
  'employee.reset_password',
  'employee.role.manage',

  // 8. 系统设置 (setting)
  'setting.store.manage',
  'setting.terminal.manage',
  'setting.receipt.manage',
  'setting.hardware.manage',
  'setting.business.manage',
  'setting.hotkey.manage',

  // 9. 系统数据与高危操作 (system)
  'system.backup.create',
  'system.backup.restore',
  'system.demo.clear',
  'system.data.init',
  'system.lan.manage',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

/** 全部权限点元数据清单（共 73 个细分权限点） */
export const PERMISSION_DEFINITIONS: readonly PermissionDef[] = [
  // 收银前台
  { code: 'pos.access', name: '进入收银前台', module: 'pos', sort: 10 },
  { code: 'pos.checkout', name: '收款结账', module: 'pos', sort: 20 },
  { code: 'pos.suspend', name: '挂单与取单', module: 'pos', sort: 30 },
  {
    code: 'pos.delete_line',
    name: '删除购物车商品行',
    module: 'pos',
    sort: 40,
    allowSupervisorOverride: true,
  },
  {
    code: 'pos.clear_cart',
    name: '整单清空购物车',
    module: 'pos',
    sort: 50,
    allowSupervisorOverride: true,
  },
  {
    code: 'pos.change_price',
    name: '单品改价 / 整单议价',
    module: 'pos',
    sort: 60,
    allowSupervisorOverride: true,
  },
  {
    code: 'pos.discount',
    name: '手工打折（单品/整单）',
    module: 'pos',
    sort: 70,
    allowSupervisorOverride: true,
  },
  {
    code: 'pos.mark_gift',
    name: '标记赠品（0元出库）',
    module: 'pos',
    sort: 80,
    allowSupervisorOverride: true,
  },
  {
    code: 'pos.quick_create_product',
    name: '收银台现场快速建档',
    module: 'pos',
    sort: 90,
    allowSupervisorOverride: true,
  },
  {
    code: 'pos.refund_with_order',
    name: '按原单退货退款',
    module: 'pos',
    sort: 100,
    allowSupervisorOverride: true,
  },
  {
    code: 'pos.refund_without_order',
    name: '无原单退货退款',
    module: 'pos',
    sort: 110,
    allowSupervisorOverride: true,
  },
  { code: 'pos.reprint', name: '重打小票', module: 'pos', sort: 120 },
  {
    code: 'pos.open_drawer',
    name: '手动弹开钱箱',
    module: 'pos',
    sort: 130,
    allowSupervisorOverride: true,
  },
  { code: 'pos.shift_handover', name: '当班查询与交接班', module: 'pos', sort: 140 },
  {
    code: 'pos.daily_settlement',
    name: '营业日结',
    module: 'pos',
    sort: 150,
    allowSupervisorOverride: true,
  },
  { code: 'pos.practice_mode', name: '开启练习/培训模式', module: 'pos', sort: 160 },
  {
    code: 'pos.credit_sale',
    name: '赊账/挂账收款',
    module: 'pos',
    sort: 170,
    allowSupervisorOverride: true,
  },

  // 商品管理
  { code: 'admin.access', name: '进入后台管理中心', module: 'product', sort: 200 },
  { code: 'product.view', name: '查看商品档案', module: 'product', sort: 210 },
  { code: 'product.create', name: '新增商品', module: 'product', sort: 220 },
  { code: 'product.update', name: '编辑商品资料', module: 'product', sort: 230 },
  { code: 'product.delete', name: '停用/删除商品', module: 'product', sort: 240 },
  { code: 'product.change_price', name: '商品调价与批量改价', module: 'product', sort: 250 },
  { code: 'product.cost_view', name: '查看商品进价与成本', module: 'product', sort: 260 },
  { code: 'product.import_export', name: '商品 Excel 导入导出', module: 'product', sort: 270 },
  { code: 'product.print_label', name: '打印商品价签/条码签', module: 'product', sort: 280 },
  { code: 'product.category.manage', name: '管理分类/品牌/单位', module: 'product', sort: 290 },
  { code: 'product.supplier.manage', name: '管理供应商资料', module: 'product', sort: 300 },

  // 库存管理
  { code: 'stock.view', name: '查看当前库存与预警', module: 'stock', sort: 310 },
  { code: 'stock.purchase.create', name: '新建采购入库单', module: 'stock', sort: 320 },
  { code: 'stock.purchase.approve', name: '审核采购入库单', module: 'stock', sort: 330 },
  { code: 'stock.return.create', name: '新建采购退货单', module: 'stock', sort: 340 },
  { code: 'stock.return.approve', name: '审核采购退货单', module: 'stock', sort: 350 },
  { code: 'stock.stocktake.create', name: '新建与录入库存盘点', module: 'stock', sort: 360 },
  { code: 'stock.stocktake.approve', name: '审核盘点单并调整库存', module: 'stock', sort: 370 },
  { code: 'stock.adjust.create', name: '新建报损/报溢单', module: 'stock', sort: 380 },
  { code: 'stock.adjust.approve', name: '审核报损/报溢单', module: 'stock', sort: 390 },
  { code: 'stock.ledger.view', name: '查看库存变动流水', module: 'stock', sort: 400 },
  { code: 'stock.supplier_payment', name: '供应商往来结算付款', module: 'stock', sort: 410 },

  // 会员管理
  { code: 'member.view', name: '查询会员信息', module: 'member', sort: 510 },
  { code: 'member.create', name: '新增注册会员', module: 'member', sort: 520 },
  { code: 'member.update', name: '修改会员资料', module: 'member', sort: 530 },
  { code: 'member.level.manage', name: '配置会员等级与权益', module: 'member', sort: 540 },
  { code: 'member.recharge', name: '会员储值充值', module: 'member', sort: 550 },
  {
    code: 'member.recharge_refund',
    name: '会员退卡/退储值',
    module: 'member',
    sort: 560,
    allowSupervisorOverride: true,
  },
  {
    code: 'member.points_adjust',
    name: '手动调整会员积分',
    module: 'member',
    sort: 570,
    allowSupervisorOverride: true,
  },
  { code: 'member.import_export', name: '会员 Excel 导入导出', module: 'member', sort: 580 },

  // 促销营销
  { code: 'promotion.view', name: '查看促销活动', module: 'promotion', sort: 610 },
  { code: 'promotion.manage', name: '创建/修改/启停促销活动', module: 'promotion', sort: 620 },
  { code: 'promotion.coupon.manage', name: '管理代金券/优惠券', module: 'promotion', sort: 630 },

  // 报表中心
  { code: 'report.dashboard.view', name: '查看营业概况仪表盘', module: 'report', sort: 710 },
  { code: 'report.sales.view', name: '查看销售/商品/收银员报表', module: 'report', sort: 720 },
  { code: 'report.profit.view', name: '查看毛利与成本利润报表', module: 'report', sort: 730 },
  { code: 'report.stock.view', name: '查看进销存汇总报表', module: 'report', sort: 740 },
  { code: 'report.member.view', name: '查看会员与储值报表', module: 'report', sort: 750 },
  { code: 'report.shift.view', name: '查看交接班与日结报表', module: 'report', sort: 760 },
  { code: 'report.export', name: '导出报表 Excel', module: 'report', sort: 770 },
  { code: 'report.audit_log.view', name: '查看敏感操作审计日志', module: 'report', sort: 780 },

  // 员工与权限
  { code: 'employee.view', name: '查看员工列表与登录记录', module: 'employee', sort: 810 },
  { code: 'employee.manage', name: '新增/修改/停用员工', module: 'employee', sort: 820 },
  { code: 'employee.reset_password', name: '重置员工密码', module: 'employee', sort: 830 },
  { code: 'employee.role.manage', name: '管理角色与权限分配', module: 'employee', sort: 840 },

  // 系统设置
  { code: 'setting.store.manage', name: '修改店铺基本信息', module: 'setting', sort: 910 },
  { code: 'setting.terminal.manage', name: '修改收银机设置', module: 'setting', sort: 920 },
  { code: 'setting.receipt.manage', name: '配置小票模板与打印参数', module: 'setting', sort: 930 },
  { code: 'setting.hardware.manage', name: '配置打印机/钱箱/秤/客显', module: 'setting', sort: 940 },
  { code: 'setting.business.manage', name: '修改全局业务参数', module: 'setting', sort: 950 },
  { code: 'setting.hotkey.manage', name: '自定义收银台快捷键', module: 'setting', sort: 960 },

  // 系统数据与安全
  { code: 'system.backup.create', name: '手动执行数据备份', module: 'system', sort: 1010 },
  { code: 'system.backup.restore', name: '从备份文件恢复数据库', module: 'system', sort: 1020 },
  { code: 'system.demo.clear', name: '一键清除演示数据', module: 'system', sort: 1030 },
  { code: 'system.data.init', name: '系统业务数据初始化（高危）', module: 'system', sort: 1040 },
  { code: 'system.lan.manage', name: '局域网主机/副机接入管理', module: 'system', sort: 1050 },
];

/** 系统内置角色编码 */
export type BuiltinRoleCode = 'owner' | 'manager' | 'cashier' | 'stock_keeper';

export interface DefaultRoleTemplate {
  code: BuiltinRoleCode;
  name: string;
  /** 默认最低可打折扣万分比：0=不限(可免单)，8000=最低8折，9500=最低9.5折，10000=不可打折 */
  maxDiscountBp: number;
  remark: string;
  permissions: readonly PermissionCode[];
}

/** 四个内置角色的默认权限模板（见需求第 4 节表格） */
export const DEFAULT_ROLE_TEMPLATES: readonly DefaultRoleTemplate[] = [
  {
    code: 'owner',
    name: '超级管理员（店主）',
    maxDiscountBp: 0,
    remark: '拥有系统全部权限，包括系统设置、数据备份恢复、员工管理、查看利润',
    permissions: PERMISSION_CODES,
  },
  {
    code: 'manager',
    name: '店长',
    maxDiscountBp: 8000, // 最多打 8 折
    remark: '除系统级高危设置外的全部后台功能，可审批退货、改价、大额折扣',
    permissions: PERMISSION_CODES.filter(
      (code) =>
        code !== 'system.backup.restore' &&
        code !== 'system.data.init' &&
        code !== 'system.lan.manage' &&
        code !== 'employee.role.manage',
    ),
  },
  {
    code: 'cashier',
    name: '收银员',
    maxDiscountBp: 9500, // 默认最多 9.5 折（需同时具备 pos.discount 或经授权）
    remark: '仅收银界面：收银、挂单、会员查询/新增、交接班；退货/改价/打折需店长授权',
    permissions: [
      'pos.access',
      'pos.checkout',
      'pos.suspend',
      'pos.reprint',
      'pos.shift_handover',
      'pos.practice_mode',
      'member.view',
      'member.create',
      'member.recharge',
    ],
  },
  {
    code: 'stock_keeper',
    name: '库管',
    maxDiscountBp: 10000, // 不可打折
    remark: '商品资料、入库、盘点、报损，不能收银，不可看利润',
    permissions: [
      'admin.access',
      'product.view',
      'product.create',
      'product.update',
      'product.import_export',
      'product.print_label',
      'product.category.manage',
      'product.supplier.manage',
      'stock.view',
      'stock.purchase.create',
      'stock.purchase.approve',
      'stock.return.create',
      'stock.stocktake.create',
      'stock.adjust.create',
      'stock.ledger.view',
      'report.stock.view',
    ],
  },
];

/**
 * 判断是否拥有指定权限点
 */
export function hasPermission(
  grantedPermissions: ReadonlySet<string> | readonly string[],
  required: PermissionCode,
  isOwner = false,
): boolean {
  if (isOwner) return true;
  if (grantedPermissions instanceof Set) {
    return grantedPermissions.has(required);
  }
  return (grantedPermissions as readonly string[]).includes(required);
}

/**
 * 判断操作人的最大折扣权限是否允许打出目标折扣
 * 注意：万分比数值越小代表折扣力度越大（例如 8000 = 8 折，比 9500 = 9.5 折力度更大）
 * 因此要求 targetDiscountBp >= operatorMinAllowedBp
 * @param operatorMaxDiscountBp 员工允许的最低万分比（如收银员 9500 表示最低打到 9.5 折）
 * @param targetDiscountBp 本次目标折扣万分比（如 8500 表示想打 8.5 折）
 * @param isOwner 店主不受限制
 */
export function canApplyDiscount(
  operatorMaxDiscountBp: number,
  targetDiscountBp: number,
  isOwner = false,
): boolean {
  if (isOwner) return true;
  if (targetDiscountBp < 0 || targetDiscountBp > 10000) return false;
  return targetDiscountBp >= operatorMaxDiscountBp;
}
