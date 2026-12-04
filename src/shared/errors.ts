/**
 * 统一业务错误定义（前后端共享）
 *
 * 规则（见需求第 8 节）：
 * - 错误信息使用通俗中文，告诉用户“发生了什么 + 该怎么办”，不向界面暴露技术堆栈；
 * - 若因权限不足被拦截且该操作支持“店长单次授权”，返回 PERMISSION_DENIED 并附带所需权限点，前端自动拉起授权框。
 */

import type { PermissionCode } from './permissions';

export type AppErrorCode =
  | 'NOT_INITIALIZED'
  | 'ALREADY_INITIALIZED'
  | 'UNAUTHENTICATED'
  | 'SESSION_LOCKED'
  | 'INVALID_CREDENTIALS'
  | 'EMPLOYEE_DISABLED'
  | 'PERMISSION_DENIED'
  | 'DISCOUNT_LIMIT_EXCEEDED'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'DUPLICATE_RECORD'
  | 'BUSINESS_RULE_VIOLATION'
  | 'DATA_DELETE_FORBIDDEN'
  | 'HARDWARE_ERROR'
  | 'DB_ERROR'
  | 'INTERNAL_ERROR';

export interface AppErrorPayload {
  code: AppErrorCode;
  /** 发生了什么（通俗中文标题/主消息） */
  message: string;
  /** 该怎么办（操作指引） */
  suggestion?: string;
  /** 当需要店长授权时，附带所需的权限点与最低折扣万分比要求 */
  authRequirement?: {
    permission?: PermissionCode;
    requiredDiscountBp?: number;
    canOverride: boolean;
  };
}

/** 业务异常类（主进程抛出，IPC 路由统一捕获并转换为标准响应） */
export class AppError extends Error {
  public readonly code: AppErrorCode;
  public readonly suggestion?: string;
  public readonly authRequirement?: AppErrorPayload['authRequirement'];

  constructor(payload: AppErrorPayload) {
    super(payload.message);
    this.name = 'AppError';
    this.code = payload.code;
    this.suggestion = payload.suggestion;
    this.authRequirement = payload.authRequirement;
  }

  toPayload(): AppErrorPayload {
    return {
      code: this.code,
      message: this.message,
      suggestion: this.suggestion,
      authRequirement: this.authRequirement,
    };
  }
}

/** IPC 标准响应信封（Discriminated Union，避免在渲染进程依赖 try-catch 解析 Electron 序列化异常） */
export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: AppErrorPayload };
