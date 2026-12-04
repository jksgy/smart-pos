/**
 * 员工管理与 RBAC 角色权限配置 Service
 */

import bcrypt from 'bcryptjs';
import { AppError } from '@shared/errors';
import { PERMISSION_CODES } from '@shared/permissions';
import type {
  EmployeeDTO,
  EmployeeLoginLogDTO,
  PaginatedResult,
  RoleDTO,
} from '@shared/types/domain';
import type {
  CreateEmployeeInput,
  QueryLogsInput,
  ResetEmployeePasswordInput,
  SaveRoleInput,
  UpdateEmployeeInput,
} from '@shared/validation/schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { OrgRepository } from '../db/repositories/org-repo';

const BCRYPT_ROUNDS = 10;

export class EmployeeService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  listEmployees(includeDisabled = true): EmployeeDTO[] {
    sessionManager.requirePermission('employee.view');
    const orgRepo = new OrgRepository(this.ctx.db);
    return orgRepo.listEmployees(includeDisabled);
  }

  createEmployee(input: CreateEmployeeInput): EmployeeDTO {
    const { session } = sessionManager.requirePermission('employee.manage');

    return runInTransaction(
      (txCtx) => {
        const orgRepo = new OrgRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        if (orgRepo.findEmployeeRawByCode(input.code)) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `工号「${input.code}」已存在`,
            suggestion: '请更换一个未使用的员工工号。',
          });
        }

        if (input.cardCode && orgRepo.findEmployeeRawByCard(input.cardCode)) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `员工卡号「${input.cardCode}」已绑定其他员工`,
            suggestion: '请更换员工卡或先解绑原员工卡号。',
          });
        }

        const targetRole = orgRepo.getRoleById(input.roleId);
        if (!targetRole) {
          throw new AppError({
            code: 'NOT_FOUND',
            message: '所选角色不存在',
          });
        }
        if (targetRole.code === 'owner' && !session.isOwner) {
          throw new AppError({
            code: 'PERMISSION_DENIED',
            message: '只有超级管理员（店主）才能创建店主角色的员工',
          });
        }

        const passwordHash = bcrypt.hashSync(input.password, BCRYPT_ROUNDS);
        const created = orgRepo.createEmployee({
          code: input.code,
          name: input.name,
          passwordHash,
          cardCode: input.cardCode ?? null,
          roleId: input.roleId,
          maxDiscountBp: input.maxDiscountBp ?? null,
          phone: input.phone,
          status: input.status,
          createdBy: session.employee.id,
        });

        auditRepo.insert({
          action: 'employee.create',
          module: 'employee',
          targetType: 'employee',
          targetId: created.id,
          afterValue: created,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return created;
      },
      { ctx: this.ctx },
    );
  }

  updateEmployee(input: UpdateEmployeeInput): EmployeeDTO {
    const { session } = sessionManager.requirePermission('employee.manage');

    return runInTransaction(
      (txCtx) => {
        const orgRepo = new OrgRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const existing = orgRepo.findEmployeeRawById(input.id);
        if (!existing) {
          throw new AppError({
            code: 'NOT_FOUND',
            message: '未找到要修改的员工记录',
          });
        }

        const targetRole = orgRepo.getRoleById(input.roleId);
        if (!targetRole) {
          throw new AppError({
            code: 'NOT_FOUND',
            message: '所选角色不存在',
          });
        }

        // 保护规则 1：非店主不能编辑店主账号，也不能将人提升为店主
        if ((existing.dto.roleCode === 'owner' || targetRole.code === 'owner') && !session.isOwner) {
          throw new AppError({
            code: 'PERMISSION_DENIED',
            message: '只有超级管理员（店主）才能修改店主角色信息',
          });
        }

        // 保护规则 2：禁止停用或降级系统中唯一启用中的超级管理员
        if (
          existing.dto.roleCode === 'owner' &&
          (input.status === 0 || targetRole.code !== 'owner')
        ) {
          const activeOwners = orgRepo
            .listEmployees(false)
            .filter((e) => e.roleCode === 'owner' && e.id !== existing.dto.id);
          if (activeOwners.length === 0) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: '不能停用或取消系统中唯一超级管理员的店主角色',
              suggestion: '系统必须至少保留一名正常启用的店主账号。',
            });
          }
        }

        // 校验员工卡唯一性
        if (input.cardCode) {
          const byCard = orgRepo.findEmployeeRawByCard(input.cardCode);
          if (byCard && byCard.dto.id !== input.id) {
            throw new AppError({
              code: 'DUPLICATE_RECORD',
              message: `员工卡号「${input.cardCode}」已被员工「${byCard.dto.name}」使用`,
            });
          }
        }

        const updated = orgRepo.updateEmployee({
          id: input.id,
          name: input.name,
          cardCode: input.cardCode ?? null,
          roleId: input.roleId,
          maxDiscountBp: input.maxDiscountBp ?? null,
          phone: input.phone,
          status: input.status,
        });

        auditRepo.insert({
          action: 'employee.update',
          module: 'employee',
          targetType: 'employee',
          targetId: updated.id,
          beforeValue: existing.dto,
          afterValue: updated,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        // 若修改的是当前登录人自身，实时同步会话快照
        if (updated.id === session.employee.id) {
          sessionManager.refreshContext({
            employee: updated,
            permissions: targetRole.permissionCodes,
          });
        }

        return updated;
      },
      { ctx: this.ctx },
    );
  }

  resetEmployeePassword(input: ResetEmployeePasswordInput): { reset: true } {
    const { session } = sessionManager.requirePermission('employee.reset_password');
    const orgRepo = new OrgRepository(this.ctx.db);
    const auditRepo = new AuditRepository(this.ctx.db);

    const target = orgRepo.findEmployeeRawById(input.employeeId);
    if (!target) {
      throw new AppError({ code: 'NOT_FOUND', message: '员工不存在' });
    }
    if (target.dto.roleCode === 'owner' && !session.isOwner) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: '只有超级管理员本人才能重置店主密码',
      });
    }

    const hash = bcrypt.hashSync(input.newPassword, BCRYPT_ROUNDS);
    orgRepo.updateEmployeePassword(input.employeeId, hash);

    auditRepo.insert({
      action: 'employee.reset_password',
      module: 'employee',
      targetType: 'employee',
      targetId: target.dto.id,
      afterValue: { employeeCode: target.dto.code, employeeName: target.dto.name },
      reason: '管理员重置员工密码',
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return { reset: true };
  }

  queryLoginLogs(input: QueryLogsInput): PaginatedResult<EmployeeLoginLogDTO> {
    sessionManager.requirePermission('employee.view');
    const orgRepo = new OrgRepository(this.ctx.db);
    return orgRepo.queryLoginLogs(input);
  }

  listRoles(): RoleDTO[] {
    sessionManager.requirePermission('employee.view');
    const orgRepo = new OrgRepository(this.ctx.db);
    return orgRepo.listRoles();
  }

  saveRole(input: SaveRoleInput): RoleDTO {
    const { session } = sessionManager.requirePermission('employee.role.manage');

    return runInTransaction(
      (txCtx) => {
        const orgRepo = new OrgRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        let beforeRole: RoleDTO | null = null;
        if (input.id) {
          beforeRole = orgRepo.getRoleById(input.id);
          if (!beforeRole) {
            throw new AppError({ code: 'NOT_FOUND', message: '角色不存在' });
          }
          if (beforeRole.code === 'owner') {
            // 超级管理员角色强制保留全部权限与 0 折扣下限
            input = {
              ...input,
              code: 'owner',
              maxDiscountBp: 0,
              permissionCodes: [...PERMISSION_CODES],
            };
          }
        } else {
          if (orgRepo.getRoleByCode(input.code)) {
            throw new AppError({
              code: 'DUPLICATE_RECORD',
              message: `角色编码「${input.code}」已存在`,
            });
          }
        }

        const saved = orgRepo.saveRole(input);

        auditRepo.insert({
          action: input.id ? 'role.update' : 'role.create',
          module: 'employee',
          targetType: 'role',
          targetId: saved.id,
          beforeValue: beforeRole,
          afterValue: saved,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        if (saved.id === session.employee.roleId) {
          sessionManager.refreshContext({ permissions: saved.permissionCodes });
        }

        return saved;
      },
      { ctx: this.ctx },
    );
  }

  deleteRole(roleId: number): { deleted: true } {
    const { session } = sessionManager.requirePermission('employee.role.manage');
    const orgRepo = new OrgRepository(this.ctx.db);
    const auditRepo = new AuditRepository(this.ctx.db);

    const target = orgRepo.getRoleById(roleId);
    if (!target) {
      throw new AppError({ code: 'NOT_FOUND', message: '角色不存在' });
    }
    if (target.isSystem) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `「${target.name}」是系统内置角色，不可删除`,
        suggestion: '您可以修改内置角色的权限勾选，但不能删除角色本身。',
      });
    }
    if ((target.employeeCount ?? 0) > 0) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `该角色下仍有 ${target.employeeCount} 名关联员工，无法删除`,
        suggestion: '请先将该角色下的员工调整为其他角色后再删除。',
      });
    }

    orgRepo.deleteRole(roleId);
    auditRepo.insert({
      action: 'role.delete',
      module: 'employee',
      targetType: 'role',
      targetId: roleId,
      beforeValue: target,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return { deleted: true };
  }
}
