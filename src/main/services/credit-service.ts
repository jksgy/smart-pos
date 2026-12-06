/**
 * 第 6 阶段：赊账 / 挂账客户档案、信用额度管理与还款核销流水 Service
 */

import { and, desc, eq, gt, inArray, like, or } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { hasPermission } from '@shared/permissions';
import {
  CREDIT_BIZ_LABELS,
  CreditAccountDTO,
  CreditLedgerDTO,
} from '@shared/types/member';
import { computeBizDate, formatBizDocNo } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import type {
  QueryCreditAccountsInput,
  RepayCreditAccountInput,
  SaveCreditAccountInput,
} from '@shared/validation/member-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { PosRepository } from '../db/repositories/pos-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';

export class CreditService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /** 查询赊账 / 挂账客户列表（前台挂账结账与后台催收核销共用） */
  listAccounts(input: QueryCreditAccountsInput): CreditAccountDTO[] {
    const session = sessionManager.requireActiveSession();
    const ok =
      hasPermission(session.permissions, 'member.view', session.isOwner) ||
      hasPermission(session.permissions, 'pos.access', session.isOwner) ||
      hasPermission(session.permissions, 'admin.access', session.isOwner);
    if (!ok) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权查询挂账客户列表' });
    }

    const conds = [];
    if (input.onlyWithDebt) {
      conds.push(gt(schema.creditAccount.balance, 0));
    }
    if (input.keyword) {
      const kw = `%${input.keyword}%`;
      conds.push(
        or(like(schema.creditAccount.name, kw), like(schema.creditAccount.phone, kw))!,
      );
    }

    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const rows = this.ctx.db
      .select({
        ca: schema.creditAccount,
        memberCardNo: schema.member.cardNo,
      })
      .from(schema.creditAccount)
      .leftJoin(schema.member, eq(schema.creditAccount.memberId, schema.member.id))
      .where(whereClause)
      .orderBy(desc(schema.creditAccount.balance), desc(schema.creditAccount.id))
      .all();

    return rows.map((r) => ({
      id: r.ca.id,
      name: r.ca.name,
      phone: r.ca.phone,
      memberId: r.ca.memberId,
      memberCardNo: r.memberCardNo ?? null,
      creditLimitFen: r.ca.creditLimit,
      balanceFen: r.ca.balance,
      status: r.ca.status,
      remark: r.ca.remark,
      createdAt: r.ca.createdAt,
    }));
  }

  saveAccount(input: SaveCreditAccountInput): CreditAccountDTO {
    const { session } = sessionManager.requirePermission('member.update');
    const now = Date.now();

    const savedId = runInTransaction(
      (txCtx) => {
        if (input.id) {
          txCtx.db
            .update(schema.creditAccount)
            .set({
              name: input.name,
              phone: input.phone,
              memberId: input.memberId ?? null,
              creditLimit: input.creditLimitFen,
              status: input.status,
              remark: input.remark,
              updatedAt: now,
            })
            .where(eq(schema.creditAccount.id, input.id))
            .run();
          return input.id;
        }

        const ins = txCtx.db
          .insert(schema.creditAccount)
          .values({
            name: input.name,
            phone: input.phone,
            memberId: input.memberId ?? null,
            creditLimit: input.creditLimitFen,
            balance: 0,
            status: input.status,
            remark: input.remark,
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.creditAccount.id })
          .get();

        new AuditRepository(txCtx.db).insert({
          action: 'credit.account.create',
          module: 'member',
          targetType: 'credit_account',
          targetId: ins.id,
          afterValue: { name: input.name, phone: input.phone, creditLimitFen: input.creditLimitFen },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return ins.id;
      },
      { ctx: this.ctx },
    );

    return this.listAccounts({ keyword: '', onlyWithDebt: false }).find((a) => a.id === savedId)!;
  }

  /** 查看挂账客户欠款与还款往来流水 */
  listLedgers(creditAccountId?: number): CreditLedgerDTO[] {
    sessionManager.requirePermission('member.view');
    const whereClause = creditAccountId
      ? eq(schema.creditLedger.creditAccountId, creditAccountId)
      : undefined;

    const rows = this.ctx.db
      .select({
        cl: schema.creditLedger,
        accountName: schema.creditAccount.name,
      })
      .from(schema.creditLedger)
      .innerJoin(
        schema.creditAccount,
        eq(schema.creditLedger.creditAccountId, schema.creditAccount.id),
      )
      .where(whereClause)
      .orderBy(desc(schema.creditLedger.id))
      .limit(100)
      .all();

    const empIds = Array.from(
      new Set(rows.map((r) => r.cl.createdBy).filter((x): x is number => x !== null)),
    );
    const empMap = new Map<number, string>();
    if (empIds.length > 0) {
      const emps = this.ctx.db
        .select({ id: schema.employee.id, name: schema.employee.name })
        .from(schema.employee)
        .where(inArray(schema.employee.id, empIds))
        .all();
      for (const e of emps) empMap.set(e.id, e.name);
    }

    return rows.map((r) => ({
      id: r.cl.id,
      creditAccountId: r.cl.creditAccountId,
      accountName: r.accountName,
      bizType: r.cl.bizType as CreditLedgerDTO['bizType'],
      bizTypeLabel: CREDIT_BIZ_LABELS[r.cl.bizType as CreditLedgerDTO['bizType']] ?? r.cl.bizType,
      bizNo: r.cl.bizNo,
      amountChangeFen: r.cl.amountChange,
      balanceAfterFen: r.cl.balanceAfter,
      payMethod: r.cl.payMethod,
      remark: r.cl.remark,
      operatorName: r.cl.createdBy ? (empMap.get(r.cl.createdBy) ?? null) : null,
      createdAt: r.cl.createdAt,
    }));
  }

  /** 登记赊账客户还款核销 */
  repayAccount(input: RepayCreditAccountInput): CreditAccountDTO {
    const { session } = sessionManager.requirePermission('member.update');

    runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const posRepo = new PosRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const acc = txCtx.db
          .select()
          .from(schema.creditAccount)
          .where(eq(schema.creditAccount.id, input.creditAccountId))
          .get();
        if (!acc) {
          throw new AppError({ code: 'NOT_FOUND', message: '挂账客户不存在' });
        }
        if (input.amountFen > acc.balance) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: '还款金额不能大于该客户当前欠款余额',
          });
        }

        const bizDate = computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);
        const seq = catRepo.nextSequence(`HK:${bizDate}`, 1);
        const bizNo = formatBizDocNo('HK', bizDate, seq);
        const activeShift = posRepo.getActiveShift(session.terminal.id);
        const balanceAfter = acc.balance - input.amountFen;

        txCtx.db
          .update(schema.creditAccount)
          .set({ balance: balanceAfter, updatedAt: now })
          .where(eq(schema.creditAccount.id, acc.id))
          .run();

        txCtx.db
          .insert(schema.creditLedger)
          .values({
            creditAccountId: acc.id,
            bizType: 'repay',
            bizId: generateUuidV7(),
            bizNo,
            amountChange: -input.amountFen,
            balanceAfter,
            payMethod: input.payMethod,
            shiftId: activeShift?.id ?? null,
            remark: input.remark || '挂账客户还款核销',
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        auditRepo.insert({
          action: 'credit.account.repay',
          module: 'member',
          targetType: 'credit_account',
          targetId: bizNo,
          beforeValue: { balanceBeforeFen: acc.balance },
          afterValue: { repayFen: input.amountFen, balanceAfterFen: balanceAfter },
          reason: input.remark,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
      },
      { ctx: this.ctx, fullSync: true },
    );

    return this.listAccounts({ keyword: '', onlyWithDebt: false }).find(
      (a) => a.id === input.creditAccountId,
    )!;
  }
}
