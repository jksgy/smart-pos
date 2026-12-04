/**
 * 登录认证、锁屏解锁、密码修改与店长单次授权 Service
 */

import bcrypt from 'bcryptjs';
import { AppError } from '@shared/errors';
import { canApplyDiscount, hasPermission } from '@shared/permissions';
import type { SessionInfo, SupervisorAuthResult } from '@shared/types/domain';
import type {
  ChangeOwnPasswordInput,
  LoginInput,
  SupervisorAuthorizeInput,
  UnlockScreenInput,
} from '@shared/validation/schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { OrgRepository } from '../db/repositories/org-repo';

const BCRYPT_ROUNDS = 10;

export class AuthService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /** 员工登录（支持工号+密码 或 员工卡扫码） */
  login(input: LoginInput): SessionInfo {
    const orgRepo = new OrgRepository(this.ctx.db);
    const store = orgRepo.getStore();
    const terminal = orgRepo.getPrimaryTerminal();

    if (!store || !terminal) {
      throw new AppError({
        code: 'NOT_INITIALIZED',
        message: '系统尚未完成初始化配置',
        suggestion: '请先按屏幕提示完成首次运行设置向导。',
      });
    }

    const found =
      input.mode === 'password'
        ? orgRepo.findEmployeeRawByCode(input.code)
        : orgRepo.findEmployeeRawByCard(input.cardCode);

    const attemptedCode = input.mode === 'password' ? input.code : input.cardCode;

    if (!found) {
      orgRepo.insertLoginLog({
        employeeId: null,
        loginCode: attemptedCode,
        terminalId: terminal.id,
        action: 'fail',
      });
      throw new AppError({
        code: 'INVALID_CREDENTIALS',
        message: input.mode === 'password' ? '工号或密码不正确' : '未识别的员工卡号',
        suggestion: '请核对输入是否有误，若忘记密码请联系店长或店主重置。',
      });
    }

    if (found.emp.status !== 1) {
      orgRepo.insertLoginLog({
        employeeId: found.emp.id,
        loginCode: found.emp.code,
        terminalId: terminal.id,
        action: 'fail',
      });
      throw new AppError({
        code: 'EMPLOYEE_DISABLED',
        message: `员工「${found.emp.name}」账号已停用`,
        suggestion: '请联系店主或店长在后台启用该员工账号。',
      });
    }

    if (input.mode === 'password') {
      const match = bcrypt.compareSync(input.password, found.emp.passwordHash);
      if (!match) {
        orgRepo.insertLoginLog({
          employeeId: found.emp.id,
          loginCode: found.emp.code,
          terminalId: terminal.id,
          action: 'fail',
        });
        throw new AppError({
          code: 'INVALID_CREDENTIALS',
          message: '工号或密码不正确',
          suggestion: '请注意区分密码大小写，忘记密码可请店长重置。',
        });
      }
    }

    const roleDto = orgRepo.getRoleById(found.emp.roleId);
    const permissions = roleDto?.permissionCodes ?? [];

    orgRepo.touchEmployeeLogin(found.emp.id);
    orgRepo.insertLoginLog({
      employeeId: found.emp.id,
      loginCode: found.emp.code,
      terminalId: terminal.id,
      action: 'login',
    });

    const refreshed = orgRepo.findEmployeeRawById(found.emp.id)!.dto;
    return sessionManager.setSession({
      employee: refreshed,
      permissions,
      store,
      terminal,
    });
  }

  /** 退出登录 */
  logout(): { loggedOut: true } {
    const current = sessionManager.getSession();
    if (current) {
      const orgRepo = new OrgRepository(this.ctx.db);
      orgRepo.insertLoginLog({
        employeeId: current.employee.id,
        loginCode: current.employee.code,
        terminalId: current.terminal.id,
        action: 'logout',
      });
    }
    sessionManager.clear();
    return { loggedOut: true };
  }

  /** 锁定屏幕（Ctrl+L 或无操作超时触发） */
  lockScreen(): { locked: true } {
    const current = sessionManager.getSession();
    if (!current) {
      throw new AppError({
        code: 'UNAUTHENTICATED',
        message: '当前未登录，无法锁屏',
      });
    }
    if (!current.locked) {
      sessionManager.lock();
      const orgRepo = new OrgRepository(this.ctx.db);
      orgRepo.insertLoginLog({
        employeeId: current.employee.id,
        loginCode: current.employee.code,
        terminalId: current.terminal.id,
        action: 'lock',
      });
    }
    return { locked: true };
  }

  /** 解锁屏幕：支持当前收银员本人密码，也支持超级管理员（店主）密码应急解锁 */
  unlockScreen(input: UnlockScreenInput): SessionInfo {
    const current = sessionManager.getSession();
    if (!current) {
      throw new AppError({
        code: 'UNAUTHENTICATED',
        message: '会话已过期，请重新登录',
      });
    }

    const orgRepo = new OrgRepository(this.ctx.db);
    const selfRaw = orgRepo.findEmployeeRawById(current.employee.id);
    let unlocked = Boolean(
      selfRaw &&
        selfRaw.emp.status === 1 &&
        bcrypt.compareSync(input.password, selfRaw.emp.passwordHash),
    );

    if (!unlocked) {
      // 检查是否为任一启用中的店主密码
      const allEmployees = orgRepo.listEmployees(false).filter((e) => e.roleCode === 'owner');
      for (const owner of allEmployees) {
        const raw = orgRepo.findEmployeeRawById(owner.id);
        if (raw && bcrypt.compareSync(input.password, raw.emp.passwordHash)) {
          unlocked = true;
          break;
        }
      }
    }

    if (!unlocked) {
      throw new AppError({
        code: 'INVALID_CREDENTIALS',
        message: '解锁密码错误',
        suggestion: '请输入当前当班员工密码，或切换账号重新登录。',
      });
    }

    orgRepo.insertLoginLog({
      employeeId: current.employee.id,
      loginCode: current.employee.code,
      terminalId: current.terminal.id,
      action: 'unlock',
    });

    return sessionManager.unlock();
  }

  /** 修改当前登录员工本人的密码 */
  changeOwnPassword(input: ChangeOwnPasswordInput): { changed: true } {
    const session = sessionManager.requireActiveSession();
    const orgRepo = new OrgRepository(this.ctx.db);
    const auditRepo = new AuditRepository(this.ctx.db);

    const raw = orgRepo.findEmployeeRawById(session.employee.id);
    if (!raw || !bcrypt.compareSync(input.oldPassword, raw.emp.passwordHash)) {
      throw new AppError({
        code: 'INVALID_CREDENTIALS',
        message: '原密码输入不正确',
        suggestion: '请重新输入正确的原密码。',
      });
    }

    const newHash = bcrypt.hashSync(input.newPassword, BCRYPT_ROUNDS);
    orgRepo.updateEmployeePassword(session.employee.id, newHash);

    auditRepo.insert({
      action: 'auth.change_own_password',
      module: 'employee',
      targetType: 'employee',
      targetId: session.employee.id,
      reason: '员工自主修改登录密码',
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return { changed: true };
  }

  /**
   * 店长/店主现场单次授权：
   * 验证授权人工号密码或员工卡 -> 校验其是否拥有目标权限点及折扣额度 -> 签发一次性放行令牌并写审计日志
   */
  supervisorAuthorize(input: SupervisorAuthorizeInput): SupervisorAuthResult {
    const session = sessionManager.requireActiveSession();
    const orgRepo = new OrgRepository(this.ctx.db);
    const auditRepo = new AuditRepository(this.ctx.db);

    const found =
      input.mode === 'password'
        ? orgRepo.findEmployeeRawByCode(input.code?.trim() ?? '')
        : orgRepo.findEmployeeRawByCard(input.cardCode?.trim() ?? '');

    if (!found || found.emp.status !== 1) {
      throw new AppError({
        code: 'INVALID_CREDENTIALS',
        message: '授权人工号/卡号不存在或已停用',
        suggestion: '请使用在职的店长或店主账号进行授权。',
      });
    }

    if (input.mode === 'password') {
      if (!input.password || !bcrypt.compareSync(input.password, found.emp.passwordHash)) {
        throw new AppError({
          code: 'INVALID_CREDENTIALS',
          message: '授权人密码错误',
          suggestion: '请核对店长或店主的登录密码后重试。',
        });
      }
    }

    const roleDto = orgRepo.getRoleById(found.emp.roleId);
    const perms = roleDto?.permissionCodes ?? [];
    const isOwner = found.dto.roleCode === 'owner';

    if (input.requiredPermission && !hasPermission(perms, input.requiredPermission, isOwner)) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: `员工「${found.dto.name}（${found.dto.roleName}）」同样没有该项操作权限`,
        suggestion: '请改用店长或店主（超级管理员）账号进行授权。',
      });
    }

    if (
      input.requiredDiscountBp !== undefined &&
      !canApplyDiscount(found.dto.effectiveMaxDiscountBp, input.requiredDiscountBp, isOwner)
    ) {
      throw new AppError({
        code: 'DISCOUNT_LIMIT_EXCEEDED',
        message: `授权人「${found.dto.name}」的最大折扣额度不足以批准此次折扣`,
        suggestion: '请呼叫更高权限的店主进行授权。',
      });
    }

    const grantToken = sessionManager.issueGrantTicket({
      authorizerId: found.dto.id,
      authorizerName: found.dto.name,
      permission: input.requiredPermission,
      maxAllowedDiscountBp: found.dto.effectiveMaxDiscountBp,
      isOwner,
    });

    orgRepo.insertLoginLog({
      employeeId: found.dto.id,
      loginCode: found.dto.code,
      terminalId: session.terminal.id,
      action: 'authorize',
    });

    auditRepo.insert({
      action: 'auth.supervisor_authorize',
      module: 'pos',
      targetType: 'permission',
      targetId: input.requiredPermission ?? 'discount',
      afterValue: {
        requiredPermission: input.requiredPermission,
        requiredDiscountBp: input.requiredDiscountBp,
      },
      reason: input.reason || '收银台现场授权放行',
      operatorId: session.employee.id,
      authorizerId: found.dto.id,
      terminalId: session.terminal.id,
    });

    return {
      authorizerId: found.dto.id,
      authorizerCode: found.dto.code,
      authorizerName: found.dto.name,
      roleName: found.dto.roleName,
      authorizedAt: Date.now(),
      grantToken,
    };
  }
}
