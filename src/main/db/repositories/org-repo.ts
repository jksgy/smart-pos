/**
 * 店铺、收银终端、角色权限、员工及登录日志 Repository（纯数据访问层）
 */

import { and, desc, eq, isNull, like, or, sql } from 'drizzle-orm';
import type { PermissionCode } from '@shared/permissions';
import type {
  EmployeeDTO,
  EmployeeLoginLogDTO,
  PaginatedResult,
  PosTerminalInfo,
  RoleDTO,
  StoreInfo,
} from '@shared/types/domain';
import type { DrizzleDb } from '../client';
import * as schema from '../schema';

export class OrgRepository {
  constructor(private readonly db: DrizzleDb) {}

  /** 获取店铺信息（若尚未初始化则返回 null） */
  getStore(): StoreInfo | null {
    const row = this.db.select().from(schema.store).where(eq(schema.store.id, 1)).get();
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      shortName: row.shortName,
      address: row.address,
      phone: row.phone,
      logoPath: row.logoPath,
      receiptFooter: row.receiptFooter,
      payQrPath: row.payQrPath,
      updatedAt: row.updatedAt,
    };
  }

  /** 创建或更新店铺信息 */
  upsertStore(data: Omit<StoreInfo, 'id' | 'updatedAt'>): StoreInfo {
    const now = Date.now();
    this.db
      .insert(schema.store)
      .values({
        id: 1,
        name: data.name,
        shortName: data.shortName,
        address: data.address,
        phone: data.phone,
        logoPath: data.logoPath,
        receiptFooter: data.receiptFooter,
        payQrPath: data.payQrPath,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.store.id,
        set: {
          name: data.name,
          shortName: data.shortName,
          address: data.address,
          phone: data.phone,
          logoPath: data.logoPath,
          receiptFooter: data.receiptFooter,
          payQrPath: data.payQrPath,
          updatedAt: now,
        },
      })
      .run();
    return this.getStore()!;
  }

  /** 获取本机默认收银机终端信息 */
  getPrimaryTerminal(): PosTerminalInfo | null {
    const row = this.db.select().from(schema.posTerminal).orderBy(schema.posTerminal.id).get();
    if (!row) return null;
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      mode: row.mode as PosTerminalInfo['mode'],
      approved: row.approved === 1,
      status: row.status,
      updatedAt: row.updatedAt,
    };
  }

  /** 创建或更新本机终端信息 */
  upsertPrimaryTerminal(data: {
    code: string;
    name: string;
    mode: PosTerminalInfo['mode'];
  }): PosTerminalInfo {
    const now = Date.now();
    const existing = this.getPrimaryTerminal();
    if (!existing) {
      this.db
        .insert(schema.posTerminal)
        .values({
          code: data.code.toUpperCase(),
          name: data.name,
          mode: data.mode,
          approved: 1,
          status: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    } else {
      this.db
        .update(schema.posTerminal)
        .set({
          code: data.code.toUpperCase(),
          name: data.name,
          mode: data.mode,
          updatedAt: now,
        })
        .where(eq(schema.posTerminal.id, existing.id))
        .run();
    }
    return this.getPrimaryTerminal()!;
  }

  /** 查询全部角色及各自拥有的权限点与在职员工数 */
  listRoles(): RoleDTO[] {
    const roles = this.db.select().from(schema.role).orderBy(schema.role.id).all();
    const permRows = this.db.select().from(schema.rolePermission).all();
    const empCounts = this.db
      .select({
        roleId: schema.employee.roleId,
        cnt: sql<number>`count(*)`,
      })
      .from(schema.employee)
      .where(isNull(schema.employee.deletedAt))
      .groupBy(schema.employee.roleId)
      .all();

    const permMap = new Map<number, PermissionCode[]>();
    for (const pr of permRows) {
      const arr = permMap.get(pr.roleId) ?? [];
      arr.push(pr.permissionCode as PermissionCode);
      permMap.set(pr.roleId, arr);
    }
    const countMap = new Map(empCounts.map((c) => [c.roleId, Number(c.cnt)]));

    return roles.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      isSystem: r.isSystem === 1,
      maxDiscountBp: r.maxDiscountBp,
      remark: r.remark,
      permissionCodes: permMap.get(r.id) ?? [],
      employeeCount: countMap.get(r.id) ?? 0,
    }));
  }

  getRoleById(roleId: number): RoleDTO | null {
    return this.listRoles().find((r) => r.id === roleId) ?? null;
  }

  getRoleByCode(code: string): RoleDTO | null {
    return this.listRoles().find((r) => r.code === code) ?? null;
  }

  /** 保存角色及关联权限点 */
  saveRole(input: {
    id?: number;
    code: string;
    name: string;
    maxDiscountBp: number;
    remark: string;
    permissionCodes: PermissionCode[];
  }): RoleDTO {
    const now = Date.now();
    let roleId = input.id;

    if (roleId) {
      this.db
        .update(schema.role)
        .set({
          name: input.name,
          maxDiscountBp: input.maxDiscountBp,
          remark: input.remark,
          updatedAt: now,
        })
        .where(eq(schema.role.id, roleId))
        .run();
    } else {
      const inserted = this.db
        .insert(schema.role)
        .values({
          code: input.code,
          name: input.name,
          isSystem: 0,
          maxDiscountBp: input.maxDiscountBp,
          remark: input.remark,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.role.id })
        .get();
      roleId = inserted.id;
    }

    this.db.delete(schema.rolePermission).where(eq(schema.rolePermission.roleId, roleId)).run();
    for (const permCode of input.permissionCodes) {
      this.db
        .insert(schema.rolePermission)
        .values({ roleId, permissionCode: permCode })
        .onConflictDoNothing()
        .run();
    }

    return this.getRoleById(roleId)!;
  }

  deleteRole(roleId: number): void {
    this.db.delete(schema.role).where(eq(schema.role.id, roleId)).run();
  }

  /** 组装脱敏后的 EmployeeDTO */
  private mapEmployeeRow(
    emp: typeof schema.employee.$inferSelect,
    roleRow: typeof schema.role.$inferSelect,
  ): EmployeeDTO {
    const effectiveMaxDiscountBp =
      emp.maxDiscountBp !== null && emp.maxDiscountBp !== undefined
        ? emp.maxDiscountBp
        : roleRow.maxDiscountBp;
    return {
      id: emp.id,
      code: emp.code,
      name: emp.name,
      cardCode: emp.cardCode,
      roleId: emp.roleId,
      roleCode: roleRow.code,
      roleName: roleRow.name,
      maxDiscountBp: emp.maxDiscountBp,
      effectiveMaxDiscountBp,
      phone: emp.phone,
      status: emp.status,
      mustChangePwd: emp.mustChangePwd === 1,
      lastLoginAt: emp.lastLoginAt,
      createdAt: emp.createdAt,
    };
  }

  /** 查询员工列表 */
  listEmployees(includeDisabled = true): EmployeeDTO[] {
    const rows = this.db
      .select({ emp: schema.employee, role: schema.role })
      .from(schema.employee)
      .innerJoin(schema.role, eq(schema.employee.roleId, schema.role.id))
      .where(
        includeDisabled
          ? isNull(schema.employee.deletedAt)
          : and(isNull(schema.employee.deletedAt), eq(schema.employee.status, 1)),
      )
      .orderBy(schema.employee.id)
      .all();
    return rows.map((r) => this.mapEmployeeRow(r.emp, r.role));
  }

  /** 按工号查找含密码哈希的内部员工记录 */
  findEmployeeRawByCode(code: string): {
    emp: typeof schema.employee.$inferSelect;
    role: typeof schema.role.$inferSelect;
    dto: EmployeeDTO;
  } | null {
    const row = this.db
      .select({ emp: schema.employee, role: schema.role })
      .from(schema.employee)
      .innerJoin(schema.role, eq(schema.employee.roleId, schema.role.id))
      .where(and(eq(schema.employee.code, code), isNull(schema.employee.deletedAt)))
      .get();
    if (!row) return null;
    return { ...row, dto: this.mapEmployeeRow(row.emp, row.role) };
  }

  /** 按员工卡号查找含密码哈希的内部员工记录 */
  findEmployeeRawByCard(cardCode: string): {
    emp: typeof schema.employee.$inferSelect;
    role: typeof schema.role.$inferSelect;
    dto: EmployeeDTO;
  } | null {
    const row = this.db
      .select({ emp: schema.employee, role: schema.role })
      .from(schema.employee)
      .innerJoin(schema.role, eq(schema.employee.roleId, schema.role.id))
      .where(and(eq(schema.employee.cardCode, cardCode), isNull(schema.employee.deletedAt)))
      .get();
    if (!row) return null;
    return { ...row, dto: this.mapEmployeeRow(row.emp, row.role) };
  }

  findEmployeeRawById(id: number): {
    emp: typeof schema.employee.$inferSelect;
    role: typeof schema.role.$inferSelect;
    dto: EmployeeDTO;
  } | null {
    const row = this.db
      .select({ emp: schema.employee, role: schema.role })
      .from(schema.employee)
      .innerJoin(schema.role, eq(schema.employee.roleId, schema.role.id))
      .where(and(eq(schema.employee.id, id), isNull(schema.employee.deletedAt)))
      .get();
    if (!row) return null;
    return { ...row, dto: this.mapEmployeeRow(row.emp, row.role) };
  }

  createEmployee(data: {
    code: string;
    name: string;
    passwordHash: string;
    cardCode: string | null;
    roleId: number;
    maxDiscountBp: number | null;
    phone: string;
    status: number;
    createdBy?: number;
  }): EmployeeDTO {
    const now = Date.now();
    const inserted = this.db
      .insert(schema.employee)
      .values({
        code: data.code,
        name: data.name,
        passwordHash: data.passwordHash,
        cardCode: data.cardCode || null,
        roleId: data.roleId,
        maxDiscountBp: data.maxDiscountBp,
        phone: data.phone,
        status: data.status,
        createdBy: data.createdBy ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.employee.id })
      .get();
    return this.findEmployeeRawById(inserted.id)!.dto;
  }

  updateEmployee(data: {
    id: number;
    name: string;
    cardCode: string | null;
    roleId: number;
    maxDiscountBp: number | null;
    phone: string;
    status: number;
  }): EmployeeDTO {
    const now = Date.now();
    this.db
      .update(schema.employee)
      .set({
        name: data.name,
        cardCode: data.cardCode || null,
        roleId: data.roleId,
        maxDiscountBp: data.maxDiscountBp,
        phone: data.phone,
        status: data.status,
        updatedAt: now,
      })
      .where(eq(schema.employee.id, data.id))
      .run();
    return this.findEmployeeRawById(data.id)!.dto;
  }

  updateEmployeePassword(employeeId: number, passwordHash: string): void {
    this.db
      .update(schema.employee)
      .set({
        passwordHash,
        mustChangePwd: 0,
        updatedAt: Date.now(),
      })
      .where(eq(schema.employee.id, employeeId))
      .run();
  }

  touchEmployeeLogin(employeeId: number): void {
    this.db
      .update(schema.employee)
      .set({ lastLoginAt: Date.now() })
      .where(eq(schema.employee.id, employeeId))
      .run();
  }

  /** 记录员工登录/退出/锁屏/授权事件 */
  insertLoginLog(data: {
    employeeId: number | null;
    loginCode: string;
    terminalId: number | null;
    action: EmployeeLoginLogDTO['action'];
  }): void {
    this.db
      .insert(schema.employeeLoginLog)
      .values({
        employeeId: data.employeeId,
        loginCode: data.loginCode,
        terminalId: data.terminalId,
        action: data.action,
        createdAt: Date.now(),
      })
      .run();
  }

  /** 分页查询员工登录日志 */
  queryLoginLogs(params: {
    page: number;
    pageSize: number;
    keyword?: string;
  }): PaginatedResult<EmployeeLoginLogDTO> {
    const offset = (params.page - 1) * params.pageSize;
    const kw = params.keyword?.trim();

    const whereCond = kw
      ? or(
          like(schema.employeeLoginLog.loginCode, `%${kw}%`),
          like(schema.employee.name, `%${kw}%`),
        )
      : undefined;

    const totalRow = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.employeeLoginLog)
      .leftJoin(schema.employee, eq(schema.employeeLoginLog.employeeId, schema.employee.id))
      .where(whereCond)
      .get();

    const rows = this.db
      .select({
        log: schema.employeeLoginLog,
        empName: schema.employee.name,
        termCode: schema.posTerminal.code,
      })
      .from(schema.employeeLoginLog)
      .leftJoin(schema.employee, eq(schema.employeeLoginLog.employeeId, schema.employee.id))
      .leftJoin(schema.posTerminal, eq(schema.employeeLoginLog.terminalId, schema.posTerminal.id))
      .where(whereCond)
      .orderBy(desc(schema.employeeLoginLog.id))
      .limit(params.pageSize)
      .offset(offset)
      .all();

    return {
      total: Number(totalRow?.cnt ?? 0),
      page: params.page,
      pageSize: params.pageSize,
      items: rows.map((r) => ({
        id: r.log.id,
        employeeId: r.log.employeeId,
        employeeName: r.empName ?? null,
        loginCode: r.log.loginCode,
        terminalCode: r.termCode ?? null,
        action: r.log.action as EmployeeLoginLogDTO['action'],
        createdAt: r.log.createdAt,
      })),
    };
  }
}
