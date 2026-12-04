/**
 * 主进程内存会话与店长单次授权令牌管理器
 *
 * 安全设计：
 * - 渲染进程无法篡改当前登录人身份或授权人身份；
 * - 店长单次授权成功后，主进程生成随机一次性令牌（5 分钟内有效，消费即销毁）；
 * - 敏感接口通过 requirePermission(perm, grantToken) 自动识别“本人有权限”或“店长单次授权放行”。
 */

import crypto from 'crypto';
import { AppError } from '@shared/errors';
import {
  canApplyDiscount,
  hasPermission,
  PERMISSION_DEFINITIONS,
  PermissionCode,
} from '@shared/permissions';
import type {
  EmployeeDTO,
  PosTerminalInfo,
  SessionInfo,
  StoreInfo,
} from '@shared/types/domain';

interface SupervisorGrantTicket {
  token: string;
  authorizerId: number;
  authorizerName: string;
  permission?: PermissionCode;
  maxAllowedDiscountBp: number;
  isOwner: boolean;
  expiresAt: number;
}

const GRANT_TTL_MS = 5 * 60 * 1000; // 5 分钟有效

class SessionManager {
  private currentSession: SessionInfo | null = null;
  private grantTickets = new Map<string, SupervisorGrantTicket>();

  getSession(): SessionInfo | null {
    return this.currentSession;
  }

  setSession(params: {
    employee: EmployeeDTO;
    permissions: PermissionCode[];
    store: StoreInfo;
    terminal: PosTerminalInfo;
  }): SessionInfo {
    this.currentSession = {
      employee: params.employee,
      permissions: params.permissions,
      isOwner: params.employee.roleCode === 'owner',
      locked: false,
      loginAt: Date.now(),
      store: params.store,
      terminal: params.terminal,
    };
    return this.currentSession;
  }

  /** 当店铺或终端信息更新时同步刷新会话快照 */
  refreshContext(patch: {
    store?: StoreInfo;
    terminal?: PosTerminalInfo;
    employee?: EmployeeDTO;
    permissions?: PermissionCode[];
  }): void {
    if (!this.currentSession) return;
    if (patch.store) this.currentSession.store = patch.store;
    if (patch.terminal) this.currentSession.terminal = patch.terminal;
    if (patch.employee) {
      this.currentSession.employee = patch.employee;
      this.currentSession.isOwner = patch.employee.roleCode === 'owner';
    }
    if (patch.permissions) {
      this.currentSession.permissions = patch.permissions;
    }
  }

  lock(): void {
    if (this.currentSession) {
      this.currentSession.locked = true;
    }
  }

  unlock(): SessionInfo {
    if (!this.currentSession) {
      throw new AppError({
        code: 'UNAUTHENTICATED',
        message: '当前尚未登录，请重新登录',
      });
    }
    this.currentSession.locked = false;
    return this.currentSession;
  }

  clear(): void {
    this.currentSession = null;
    this.grantTickets.clear();
  }

  /** 要求已登录且未处于锁屏状态 */
  requireActiveSession(): SessionInfo {
    if (!this.currentSession) {
      throw new AppError({
        code: 'UNAUTHENTICATED',
        message: '登录状态已失效',
        suggestion: '请使用工号和密码重新登录系统。',
      });
    }
    if (this.currentSession.locked) {
      throw new AppError({
        code: 'SESSION_LOCKED',
        message: '收银台当前处于锁屏保护状态',
        suggestion: '请输入当前收银员密码或店主密码解锁后再继续操作。',
      });
    }
    return this.currentSession;
  }

  /** 签发一次性店长授权令牌 */
  issueGrantTicket(params: {
    authorizerId: number;
    authorizerName: string;
    permission?: PermissionCode;
    maxAllowedDiscountBp: number;
    isOwner: boolean;
  }): string {
    this.cleanupExpiredGrants();
    const token = crypto.randomBytes(24).toString('hex');
    this.grantTickets.set(token, {
      token,
      authorizerId: params.authorizerId,
      authorizerName: params.authorizerName,
      permission: params.permission,
      maxAllowedDiscountBp: params.maxAllowedDiscountBp,
      isOwner: params.isOwner,
      expiresAt: Date.now() + GRANT_TTL_MS,
    });
    return token;
  }

  private cleanupExpiredGrants(): void {
    const now = Date.now();
    for (const [k, v] of this.grantTickets.entries()) {
      if (v.expiresAt <= now) {
        this.grantTickets.delete(k);
      }
    }
  }

  /**
   * 校验当前会话是否拥有目标权限（或通过一次性店长授权令牌放行）
   * @returns { session, authorizerId } 若走了店长授权则返回授权人 ID 供写入审计日志
   */
  requirePermission(
    required: PermissionCode,
    grantToken?: string,
    requiredDiscountBp?: number,
  ): { session: SessionInfo; authorizerId: number | null } {
    const session = this.requireActiveSession();
    const permMeta = PERMISSION_DEFINITIONS.find((p) => p.code === required);
    const canOverride = Boolean(permMeta?.allowSupervisorOverride);

    const selfHasPerm = hasPermission(session.permissions, required, session.isOwner);
    const selfDiscountOk =
      requiredDiscountBp === undefined ||
      canApplyDiscount(session.employee.effectiveMaxDiscountBp, requiredDiscountBp, session.isOwner);

    if (selfHasPerm && selfDiscountOk) {
      return { session, authorizerId: null };
    }

    // 检查是否附带了合法的一次性店长授权令牌
    if (grantToken) {
      this.cleanupExpiredGrants();
      const ticket = this.grantTickets.get(grantToken);
      if (
        ticket &&
        (!ticket.permission || ticket.permission === required) &&
        (requiredDiscountBp === undefined ||
          canApplyDiscount(ticket.maxAllowedDiscountBp, requiredDiscountBp, ticket.isOwner))
      ) {
        // 单次消费后立即销毁
        this.grantTickets.delete(grantToken);
        return { session, authorizerId: ticket.authorizerId };
      }
    }

    if (!selfHasPerm) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: `您的账号没有「${permMeta?.name ?? required}」权限`,
        suggestion: canOverride
          ? '请呼叫店长或店主输入工号密码/刷卡进行单次授权。'
          : '请联系店主在「员工管理 -> 角色权限」中开通相应权限。',
        authRequirement: {
          permission: required,
          requiredDiscountBp,
          canOverride,
        },
      });
    }

    throw new AppError({
      code: 'DISCOUNT_LIMIT_EXCEEDED',
      message: '超出您当前账号允许的最大折扣幅度',
      suggestion: '请调高折扣率，或呼叫店长/店主进行大额折扣授权。',
      authRequirement: {
        permission: required,
        requiredDiscountBp,
        canOverride: true,
      },
    });
  }

  /**
   * 强制要求店长或店主授权（用于超期退货等特殊风控规则：即使普通岗位拥有基础退货权限也需主管放行）
   */
  requireSupervisorForRiskRule(
    required: PermissionCode,
    reasonMessage: string,
    grantToken?: string,
  ): { session: SessionInfo; authorizerId: number } {
    const session = this.requireActiveSession();
    if (session.isOwner || session.employee.roleCode === 'manager') {
      return { session, authorizerId: session.employee.id };
    }

    if (grantToken) {
      this.cleanupExpiredGrants();
      const ticket = this.grantTickets.get(grantToken);
      if (ticket && (!ticket.permission || ticket.permission === required)) {
        this.grantTickets.delete(grantToken);
        return { session, authorizerId: ticket.authorizerId };
      }
    }

    throw new AppError({
      code: 'PERMISSION_DENIED',
      message: reasonMessage,
      suggestion: '请呼叫店长或店主输入工号密码/刷卡进行单次授权。',
      authRequirement: {
        permission: required,
        canOverride: true,
      },
    });
  }
}

export const sessionManager = new SessionManager();
