/**
 * 第 9 阶段：自动加密数据备份与一键恢复、双屏 LCD / 串口 VFD 客显、串口电子秤、TSPL 标签打印机共享类型定义
 */

// ==================== 1. 数据备份与安全恢复 ====================

export type BackupTriggerType =
  | 'manual'
  | 'schedule'
  | 'settlement'
  | 'shutdown'
  | 'pre_restore'
  | 'pre_init';

export interface BackupPolicyConfig {
  /** 主备份存储目录（默认本机 D:\SmartPOS_Backups 或应用数据 backups 目录） */
  primaryDir: string;
  /** 可选第二镜像备份目录（如 U 盘、移动硬盘或局域网共享目录，为空代表不开启） */
  secondaryDir: string;
  /** 每日定时自动备份开关 */
  dailyAutoEnabled: boolean;
  /** 每日定时备份时间（HH:mm，默认 "23:30"） */
  dailyAutoTime: string;
  /** 每次营业日结完成后自动备份 */
  backupOnSettlement: boolean;
  /** 软件关闭退出时自动备份 */
  backupOnShutdown: boolean;
  /** 保留最近 N 份备份自动清理旧文件（默认 30 份） */
  retainCount: number;
  /** 是否开启 Gzip 压缩 */
  compress: boolean;
  /** 是否开启 AES-256-GCM 密码加密 */
  encrypt: boolean;
  /** 是否已设置备份加密密码（脱敏布尔标识，不向前端回传明文密码） */
  hasPassword: boolean;
}

export interface BackupRecordDTO {
  id: number;
  filePath: string;
  fileName: string;
  fileExists: boolean;
  fileSizeBytes: number;
  trigger: BackupTriggerType;
  compressed: boolean;
  encrypted: boolean;
  sha256: string;
  status: 'success' | 'failed';
  error: string | null;
  createdAt: number;
}

export interface RestoreBackupResultDTO {
  restoredFromPath: string;
  safetyPreBackupPath: string;
  integrityCheck: string;
  restoredOrderCount: number;
  restoredProductCount: number;
}

// ==================== 2. 双屏 LCD 客显与串口 VFD 客显 ====================

export interface CustomerDisplayConfig {
  /** 是否启用 Windows 独立副屏 LCD 客显窗口 */
  lcdEnabled: boolean;
  /** 目标屏幕序号（-1 表示自动优先选择第二块屏幕，单屏时可窗口化预览） */
  targetDisplayIndex: number;
  /** 副屏右侧欢迎语标题 */
  welcomeHeadline: string;
  /** 副屏右侧轮播促销海报文案列表（每行一条） */
  promoBanners: string[];
  /** 是否启用串口 VFD / LED 数码客显 */
  vfdEnabled: boolean;
  /** VFD 连接模式：simulator 模拟回显 | serial 物理串口 */
  vfdConnection: 'simulator' | 'serial';
  /** VFD 串口号（如 COM2） */
  vfdPort: string;
  /** VFD 波特率（默认 2400） */
  vfdBaudRate: number;
}

export const DEFAULT_CUSTOMER_DISPLAY_CONFIG: CustomerDisplayConfig = {
  lcdEnabled: false,
  targetDisplayIndex: -1,
  welcomeHeadline: '欢迎光临 · 祝您购物愉快',
  promoBanners: [
    '会员尊享积分当钱花，生日当天享专属折扣',
    '生鲜果蔬每日新鲜直达，品质保证放心选购',
    '请核对屏幕商品明细与找零，离柜请当面点清',
  ],
  vfdEnabled: false,
  vfdConnection: 'simulator',
  vfdPort: 'COM2',
  vfdBaudRate: 2400,
};

/** 收银前台实时推送给双屏 LCD 客显与串口 VFD 客显的数据快照 */
export interface CustomerDisplayStateDTO {
  mode: 'idle' | 'shopping' | 'settled';
  storeName: string;
  memberName: string | null;
  memberPoints: number | null;
  lines: Array<{
    lineNo: number;
    name: string;
    qtyText: string;
    unitPriceFen: number;
    amountFen: number;
    discountLabel: string;
  }>;
  totalPieceCount: number;
  originalAmountFen: number;
  totalSavedFen: number;
  payableAmountFen: number;
  /** 刚完成结账时展示的实收与找零（分） */
  paidAmountFen: number;
  changeAmountFen: number;
  lastOrderNo: string | null;
  /** 串口 VFD 当前液晶回显行 */
  vfdLedMode: 'price' | 'total' | 'collect' | 'change' | 'clear';
  vfdDigitsText: string;
  updatedAt: number;
}

// ==================== 3. 电子秤（3 大主流商超串口协议 + 模拟器） ====================

export type ScaleProtocolType = 'dahua' | 'aclas' | 'toledo';

export const SCALE_PROTOCOL_LABELS: Record<ScaleProtocolType, string> = {
  dahua: '大华电子秤连续协议 (Dahua)',
  aclas: '顶尖电子秤标准协议 (Aclas)',
  toledo: '梅特勒-托利多协议 (Mettler Toledo)',
};

export interface ScaleConfig {
  enabled: boolean;
  connectionType: 'simulator' | 'serial';
  protocol: ScaleProtocolType;
  port: string;
  baudRate: number;
  /** 硬件模拟器当前模拟放置的净重（千分位千克，如 1250 = 1.250 kg） */
  simulatedWeightMilli: number;
  /** 模拟器当前称盘是否稳定 */
  simulatedStable: boolean;
}

export const DEFAULT_SCALE_CONFIG: ScaleConfig = {
  enabled: true,
  connectionType: 'simulator',
  protocol: 'dahua',
  port: 'COM3',
  baudRate: 9600,
  simulatedWeightMilli: 1250,
  simulatedStable: true,
};

export interface ScaleReadingDTO {
  ok: boolean;
  protocol: ScaleProtocolType;
  connectionType: 'simulator' | 'serial';
  /** 净重（千分位千克，1000 = 1.000 kg） */
  weightMilli: number;
  /** 皮重（千分位千克） */
  tareMilli: number;
  stable: boolean;
  overweight: boolean;
  rawFramePreview: string;
  readAt: number;
}

// ==================== 4. TSPL 热敏条码标签打印机 ====================

export interface LabelPrinterConfig {
  connectionType: 'simulator' | 'network' | 'windows_driver';
  /** 网口 IP 或 Windows 打印机驱动名称 */
  target: string;
  port: number;
  /** 打印浓度 1 ~ 15（默认 8） */
  density: number;
  /** 打印速度 1 ~ 6（默认 4） */
  speed: number;
  /** 标签纸间隙毫米（默认 2mm） */
  gapMm: number;
}

export const DEFAULT_LABEL_PRINTER_CONFIG: LabelPrinterConfig = {
  connectionType: 'simulator',
  target: '模拟 TSPL 条码标签打印机',
  port: 9100,
  density: 8,
  speed: 4,
  gapMm: 2,
};

export interface TsplLabelItemInput {
  name: string;
  specText: string;
  unitName: string;
  origin: string;
  barcode: string;
  retailPriceFen: number;
  memberPriceFen: number | null;
  copies: number;
}

export interface TsplPrintResultDTO {
  printedLabelsCount: number;
  connectionType: LabelPrinterConfig['connectionType'];
  previewTsplText: string;
  savedPreviewFilePath: string;
}

/** 物理屏幕显示器摘要信息 */
export interface DisplayScreenInfoDTO {
  index: number;
  id: number;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  isPrimary: boolean;
}
