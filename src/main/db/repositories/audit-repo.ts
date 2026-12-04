/**
 * 敏感操作审计日志 Repository（见需求第 3.11 节）
 *
 * 记录谁、何时、在哪台机器、操作了什么、操作前值、操作后值、原因及授权人。
 */

import { and, desc, eq, like, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { OperationLogDTO, PaginatedResult } from '@shared/types/domain';
import type { DrizzleDb } from '../client';
import * as schema from '../schema';

export interface InsertOperationLogParams {
  action: string;
  module: string;
  targetType?: string;
  targetId?: string | number;
  beforeValue?: unknown;
  afterValue?: unknown;
  reason?: string;
  operatorId?: number | null;
  authorizerId?: number | null;
  terminalId?: number | null;
}

export class AuditRepository {
  constructor(private readonly db: DrizzleDb) {}

  insert(params: InsertOperationLogParams): void {
    this.db
      .insert(schema.operationLog)
      .values({
        action: params.action,
        module: params.module,
        targetType: params.targetType ?? null,
        targetId: params.targetId !== undefined ? String(params.targetId) : null,
        beforeValue:
          params.beforeValue !== undefined ? JSON.stringify(params.beforeValue) : null,
        afterValue: params.afterValue !== undefined ? JSON.stringify(params.afterValue) : null,
        reason: params.reason ?? null,
        operatorId: params.operatorId ?? null,
        authorizerId: params.authorizerId ?? null,
        terminalId: params.terminalId ?? null,
        createdAt: Date.now(),
      })
      .run();
  }

  query(params: {
    page: number;
    pageSize: number;
    keyword?: string;
    module?: string;
  }): PaginatedResult<OperationLogDTO> {
    const offset = (params.page - 1) * params.pageSize;
    const operatorAlias = alias(schema.employee, 'op_emp');
    const authorizerAlias = alias(schema.employee, 'auth_emp');

    const conditions = [];
    if (params.module && params.module !== 'all') {
      conditions.push(eq(schema.operationLog.module, params.module));
    }
    if (params.keyword?.trim()) {
      const kw = `%${params.keyword.trim()}%`;
      conditions.push(
        or(
          like(schema.operationLog.action, kw),
          like(schema.operationLog.reason, kw),
          like(operatorAlias.name, kw),
        ),
      );
    }
    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

    const totalRow = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.operationLog)
      .leftJoin(operatorAlias, eq(schema.operationLog.operatorId, operatorAlias.id))
      .where(whereExpr)
      .get();

    const rows = this.db
      .select({
        log: schema.operationLog,
        operatorName: operatorAlias.name,
        authorizerName: authorizerAlias.name,
        terminalCode: schema.posTerminal.code,
      })
      .from(schema.operationLog)
      .leftJoin(operatorAlias, eq(schema.operationLog.operatorId, operatorAlias.id))
      .leftJoin(authorizerAlias, eq(schema.operationLog.authorizerId, authorizerAlias.id))
      .leftJoin(schema.posTerminal, eq(schema.operationLog.terminalId, schema.posTerminal.id))
      .where(whereExpr)
      .orderBy(desc(schema.operationLog.id))
      .limit(params.pageSize)
      .offset(offset)
      .all();

    return {
      total: Number(totalRow?.cnt ?? 0),
      page: params.page,
      pageSize: params.pageSize,
      items: rows.map((r) => ({
        id: r.log.id,
        action: r.log.action,
        module: r.log.module,
        targetType: r.log.targetType,
        targetId: r.log.targetId,
        beforeValue: r.log.beforeValue,
        afterValue: r.log.afterValue,
        reason: r.log.reason,
        operatorId: r.log.operatorId,
        operatorName: r.operatorName ?? null,
        authorizerId: r.log.authorizerId,
        authorizerName: r.authorizerName ?? null,
        terminalCode: r.terminalCode ?? null,
        createdAt: r.log.createdAt,
      })),
    };
  }
}
