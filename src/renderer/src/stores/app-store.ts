/**
 * 全局应用状态 Store（Zustand）
 * 管理引导上下文、当前员工会话、前后台视图切换及店长单次授权 Promise 调度
 */

import { create } from 'zustand';
import { hasPermission, PermissionCode } from '@shared/permissions';
import {
  BootstrapStatus,
  BusinessSettings,
  DEFAULT_BUSINESS_SETTINGS,
  DEFAULT_HOTKEY_SETTINGS,
  DEFAULT_PRINTER_CONFIG,
  HotkeySettings,
  PosTerminalInfo,
  PrinterConfig,
  SessionInfo,
  StoreInfo,
  SupervisorAuthResult,
} from '@shared/types/domain';
import { invokeIpc } from '../api/ipc-client';

export type WorkspaceView = 'pos' | 'admin';

export interface SupervisorPromptState {
  open: boolean;
  title: string;
  requiredPermission?: PermissionCode;
  requiredDiscountBp?: number;
  defaultReason?: string;
  resolve?: (result: SupervisorAuthResult | null) => void;
}

interface AppState {
  loading: boolean;
  initialized: boolean;
  appVersion: string;
  dbPath: string;
  logPath: string;
  integrityOk: boolean;
  integrityMessage?: string;
  hasDemoData: boolean;
  store: StoreInfo | null;
  terminal: PosTerminalInfo | null;
  session: SessionInfo | null;
  businessSettings: BusinessSettings;
  printerConfig: PrinterConfig;
  hotkeys: HotkeySettings;
  activeWorkspace: WorkspaceView;
  supervisorPrompt: SupervisorPromptState;

  loadBootstrap: () => Promise<void>;
  applySession: (session: SessionInfo) => void;
  clearSession: () => void;
  setLocked: (locked: boolean) => void;
  switchWorkspace: (view: WorkspaceView) => void;
  updateStoreState: (store: StoreInfo) => void;
  updateTerminalState: (terminal: PosTerminalInfo) => void;
  updateBusinessState: (settings: BusinessSettings) => void;
  updatePrinterState: (config: PrinterConfig) => void;
  updateHotkeysState: (hotkeys: HotkeySettings) => void;
  setHasDemoData: (val: boolean) => void;

  /** 弹出店长授权窗口并等待结果（取消返回 null，成功返回含一次性 grantToken 的结果） */
  requestSupervisorAuth: (options: {
    title: string;
    requiredPermission?: PermissionCode;
    requiredDiscountBp?: number;
    defaultReason?: string;
  }) => Promise<SupervisorAuthResult | null>;
  closeSupervisorAuth: (result: SupervisorAuthResult | null) => void;
}

/** 根据登录人角色权限智能决定默认进入收银台还是后台管理 */
function resolveDefaultWorkspace(session: SessionInfo): WorkspaceView {
  const canPos = hasPermission(session.permissions, 'pos.access', session.isOwner);
  if (canPos) return 'pos';
  return 'admin';
}

export const useAppStore = create<AppState>((set, get) => ({
  loading: true,
  initialized: false,
  appVersion: '0.5.0',
  dbPath: '',
  logPath: '',
  integrityOk: true,
  hasDemoData: false,
  store: null,
  terminal: null,
  session: null,
  businessSettings: DEFAULT_BUSINESS_SETTINGS,
  printerConfig: DEFAULT_PRINTER_CONFIG,
  hotkeys: DEFAULT_HOTKEY_SETTINGS,
  activeWorkspace: 'pos',
  supervisorPrompt: { open: false, title: '店长授权' },

  loadBootstrap: async () => {
    set({ loading: true });
    const res = await invokeIpc('app:bootstrap');
    if (res.ok) {
      const data: BootstrapStatus = res.data;
      set({
        loading: false,
        initialized: data.initialized,
        appVersion: data.appVersion,
        dbPath: data.dbPath,
        logPath: data.logPath,
        integrityOk: data.integrityOk,
        integrityMessage: data.integrityMessage,
        hasDemoData: data.hasDemoData,
        store: data.store,
        terminal: data.terminal,
        session: data.session,
        businessSettings: data.businessSettings,
        printerConfig: data.printerConfig,
        hotkeys: data.hotkeys,
        activeWorkspace: data.session ? resolveDefaultWorkspace(data.session) : 'pos',
      });
    } else {
      set({ loading: false });
    }
  },

  applySession: (session) => {
    set({
      initialized: true,
      session,
      store: session.store,
      terminal: session.terminal,
      activeWorkspace: resolveDefaultWorkspace(session),
    });
  },

  clearSession: () => {
    set({ session: null });
  },

  setLocked: (locked) => {
    const cur = get().session;
    if (cur) {
      set({ session: { ...cur, locked } });
    }
  },

  switchWorkspace: (view) => {
    set({ activeWorkspace: view });
  },

  updateStoreState: (store) => {
    const cur = get().session;
    set({
      store,
      session: cur ? { ...cur, store } : null,
    });
  },

  updateTerminalState: (terminal) => {
    const cur = get().session;
    set({
      terminal,
      session: cur ? { ...cur, terminal } : null,
    });
  },

  updateBusinessState: (businessSettings) => set({ businessSettings }),
  updatePrinterState: (printerConfig) => set({ printerConfig }),
  updateHotkeysState: (hotkeys) => set({ hotkeys }),
  setHasDemoData: (hasDemoData) => set({ hasDemoData }),

  requestSupervisorAuth: (options) => {
    return new Promise<SupervisorAuthResult | null>((resolve) => {
      set({
        supervisorPrompt: {
          open: true,
          title: options.title,
          requiredPermission: options.requiredPermission,
          requiredDiscountBp: options.requiredDiscountBp,
          defaultReason: options.defaultReason,
          resolve,
        },
      });
    });
  },

  closeSupervisorAuth: (result) => {
    const current = get().supervisorPrompt;
    if (current.resolve) {
      current.resolve(result);
    }
    set({
      supervisorPrompt: { open: false, title: '店长授权' },
    });
  },
}));
