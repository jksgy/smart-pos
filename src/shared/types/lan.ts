/**
 * 第 10 阶段：局域网一主多副多收银机协同模式共享类型与通信契约定义
 */

import type { BusinessSettings, StoreInfo, TerminalMode } from './domain';

/** 主机（Host）网络服务配置 */
export interface LanHostConfig {
  /** HTTP + WebSocket 监听端口（默认 18900） */
  httpPort: number;
  /** UDP 局域网广播自动发现端口（默认 18901） */
  udpDiscoveryPort: number;
  /** 共享通信签名密钥（防局域网非授权电脑访问） */
  sharedSecret: string;
  /** 是否允许具备后台权限的角色在副机上访问完整后台管理（默认 false：仅主机可管理后台） */
  allowClientAdmin: boolean;
}

export const DEFAULT_LAN_HOST_CONFIG: LanHostConfig = {
  httpPort: 18900,
  udpDiscoveryPort: 18901,
  sharedSecret: '',
  allowClientAdmin: false,
};

/** 副机（Client）连接主机配置 */
export interface LanClientConfig {
  hostIp: string;
  hostPort: number;
  udpDiscoveryPort: number;
  sharedSecret: string;
  /** 本副机 2 位收银机编号（如 "02"，不得与主机 "01" 重复） */
  clientCode: string;
  clientName: string;
  /** 自动生成的本机持久化唯一设备指纹 */
  deviceFingerprint: string;
  /** 定期增量/快照自动同步间隔（秒，默认 15 秒；WebSocket 在线时毫秒级实时触发） */
  syncIntervalSec: number;
}

export const DEFAULT_LAN_CLIENT_CONFIG: LanClientConfig = {
  hostIp: '127.0.0.1',
  hostPort: 18900,
  udpDiscoveryPort: 18901,
  sharedSecret: '',
  clientCode: '02',
  clientName: '02号副收银机',
  deviceFingerprint: '',
  syncIntervalSec: 15,
};

/** UDP 局域网自动发现扫描到的主机信息 */
export interface DiscoveredLanHostDTO {
  storeName: string;
  hostTerminalCode: string;
  hostIp: string;
  httpPort: number;
  respondedAt: number;
}

/** 主机视角管理的收银终端（含待审批与已接入副机） */
export interface LanClientPeerDTO {
  id: number;
  code: string;
  name: string;
  mode: TerminalMode;
  deviceFingerprint: string | null;
  approved: boolean;
  status: number;
  lastSeenAt: number | null;
  isOnline: boolean;
  wsConnected: boolean;
}

/** 副机离线待上传订单队列项摘要 */
export interface SyncOutboxItemDTO {
  id: number;
  entityType: string;
  entityId: string;
  orderNo: string;
  payableAmountFen: number;
  status: 'pending' | 'synced' | 'failed';
  retries: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

/** 副机连接状态枚举 */
export type LanClientConnectionState =
  | 'disabled'
  | 'unconfigured'
  | 'pending_approval'
  | 'rejected'
  | 'online'
  | 'offline_degraded';

/** 前后台实时展示的局域网多机运行总览状态 */
export interface LanRuntimeStatusDTO {
  mode: TerminalMode;
  terminalCode: string;
  terminalName: string;
  /** 本机探测到的可用局域网 IPv4 地址列表 */
  localIpv4List: string[];
  // 主机状态
  hostServerListening: boolean;
  hostConfig: LanHostConfig;
  connectedWsClientCount: number;
  pendingApprovalCount: number;
  peers: LanClientPeerDTO[];
  // 副机状态
  clientConfig: LanClientConfig;
  clientState: LanClientConnectionState;
  clientStateMessage: string;
  wsRealtimeConnected: boolean;
  hostAllowClientAdmin: boolean;
  lastSyncAt: number | null;
  pendingOutboxCount: number;
  failedOutboxCount: number;
  recentOutboxItems: SyncOutboxItemDTO[];
}

// ==================== 主副机 HTTP / WebSocket 传输数据包契约 ====================

/** 副机向主机上传单笔结账订单的完整原子数据包（以 orderId UUIDv7 严格防重） */
export interface LanOrderUploadPayload {
  orderId: string;
  orderNo: string;
  clientCode: string;
  clientName: string;
  deviceFingerprint: string;
  cashierCode: string;
  authorizerCode: string | null;
  memberCardNo: string | null;
  bizDate: string;
  saleHour: number;
  isPractice: boolean;
  isOfflineUpload: boolean;
  lineCount: number;
  totalQty: number;
  originalAmount: number;
  promoDiscount: number;
  memberDiscount: number;
  manualDiscount: number;
  couponDiscount: number;
  roundingAmount: number;
  payableAmount: number;
  paidAmount: number;
  changeAmount: number;
  pointsEarned: number;
  remark: string;
  createdAt: number;
  items: Array<{
    lineNo: number;
    skuId: number | null;
    productId: number | null;
    categoryId: number | null;
    brandId: number | null;
    barcode: string;
    productName: string;
    specText: string;
    unitName: string;
    itemType: string;
    qty: number;
    retailPrice: number;
    salePrice: number;
    originalAmount: number;
    lineDiscount: number;
    allocDiscount: number;
    amount: number;
    isGift: number;
    earnPoints: number;
  }>;
  payments: Array<{
    payMethod: string;
    amount: number;
    tenderedAmount: number | null;
    refNo: string;
    pointsUsed: number | null;
    creditAccountName: string | null;
  }>;
  discounts: Array<{
    sourceType: string;
    promotionId: number | null;
    name: string;
    amount: number;
    detail: string | null;
    couponCode: string | null;
    lineAllocs: Array<{ lineNo: number; amount: number }>;
  }>;
}

export interface LanOrderUploadResponseDTO {
  accepted: boolean;
  duplicate: boolean;
  orderId: string;
  orderNo: string;
  updatedStocks: Array<{ skuId: number; qty: number; costAmount: number }>;
}

/** 主机下发给已授权副机的全店共享数据快照（保证副机断网后仍可独立登录、扫码、查会员、算促销） */
export interface LanBootstrapSnapshotDTO {
  snapshotAt: number;
  store: StoreInfo;
  businessSettings: BusinessSettings;
  allowClientAdmin: boolean;
  roles: Array<Record<string, unknown>>;
  rolePermissions: Array<Record<string, unknown>>;
  employees: Array<Record<string, unknown>>;
  categories: Array<Record<string, unknown>>;
  brands: Array<Record<string, unknown>>;
  units: Array<Record<string, unknown>>;
  suppliers: Array<Record<string, unknown>>;
  products: Array<Record<string, unknown>>;
  productSkus: Array<Record<string, unknown>>;
  productBarcodes: Array<Record<string, unknown>>;
  productComboItems: Array<Record<string, unknown>>;
  inventories: Array<Record<string, unknown>>;
  quickPanelGroups: Array<Record<string, unknown>>;
  quickPanelItems: Array<Record<string, unknown>>;
  payMethods: Array<Record<string, unknown>>;
  memberLevels: Array<Record<string, unknown>>;
  members: Array<Record<string, unknown>>;
  rechargeRules: Array<Record<string, unknown>>;
  creditAccounts: Array<Record<string, unknown>>;
  promotions: Array<Record<string, unknown>>;
  promotionRules: Array<Record<string, unknown>>;
  promotionScopes: Array<Record<string, unknown>>;
  coupons: Array<Record<string, unknown>>;
}
