/**
 * 第 6 阶段：会员档案、会员等级、积分兑换/调整、储值充值/退储值（本金与赠送金严格分账）、充值规则及 Excel 导入导出 Service
 */

import bcrypt from 'bcryptjs';
import { and, asc, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { AppError } from '@shared/errors';
import { fenToYuanString, yuanToFen } from '@shared/money';
import {
  isMemberBirthdayToday,
  matchBestRechargeRule,
} from '@shared/pricing/member-calc';
import type { PaginatedResult } from '@shared/types/domain';
import {
  BALANCE_BIZ_LABELS,
  MemberBalanceLedgerDTO,
  MemberDetailDTO,
  MemberImportResultDTO,
  MemberLevelDTO,
  MemberListItemDTO,
  MemberPointsLedgerDTO,
  MemberRechargeDTO,
  POINTS_BIZ_LABELS,
  RechargeRuleDTO,
} from '@shared/types/member';
import { computeBizDate, formatBizDocNo } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import type {
  MemberPointsAdjustInput,
  MemberRechargeInput,
  MemberRechargeRefundInput,
  QueryMembersInput,
  SaveMemberInput,
  SaveMemberLevelInput,
  SaveRechargeRuleInput,
} from '@shared/validation/member-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, DrizzleDb, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { PosRepository } from '../db/repositories/pos-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';

export class MemberService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  // ==================== 1. 会员等级管理 ====================

  listLevels(): MemberLevelDTO[] {
    sessionManager.requirePermission('member.view');
    const levels = this.ctx.db
      .select()
      .from(schema.memberLevel)
      .orderBy(asc(schema.memberLevel.sort), asc(schema.memberLevel.id))
      .all();

    const cntRows = this.ctx.db
      .select({
        levelId: schema.member.levelId,
        cnt: sql<number>`count(*)`,
      })
      .from(schema.member)
      .where(isNull(schema.member.deletedAt))
      .groupBy(schema.member.levelId)
      .all();
    const cntMap = new Map(cntRows.map((r) => [r.levelId, Number(r.cnt ?? 0)]));

    return levels.map((lv) => ({
      id: lv.id,
      name: lv.name,
      sort: lv.sort,
      upgradeSpentFen: lv.upgradeSpent,
      upgradePoints: lv.upgradePoints,
      discountBp: lv.discountBp,
      useMemberPrice: lv.useMemberPrice === 1,
      birthdayDiscountBp: lv.birthdayDiscountBp,
      memberCount: cntMap.get(lv.id) ?? 0,
    }));
  }

  saveLevel(input: SaveMemberLevelInput): MemberLevelDTO {
    const { session } = sessionManager.requirePermission('member.level.manage');
    const now = Date.now();

    const savedId = runInTransaction(
      (txCtx) => {
        const dup = txCtx.db
          .select()
          .from(schema.memberLevel)
          .where(eq(schema.memberLevel.name, input.name))
          .get();
        if (dup && dup.id !== input.id) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `会员等级名称「${input.name}」已存在`,
          });
        }

        if (input.id) {
          txCtx.db
            .update(schema.memberLevel)
            .set({
              name: input.name,
              sort: input.sort,
              upgradeSpent: input.upgradeSpentFen,
              upgradePoints: input.upgradePoints,
              discountBp: input.discountBp,
              useMemberPrice: input.useMemberPrice ? 1 : 0,
              birthdayDiscountBp: input.birthdayDiscountBp,
              updatedAt: now,
            })
            .where(eq(schema.memberLevel.id, input.id))
            .run();
          return input.id;
        }

        const inserted = txCtx.db
          .insert(schema.memberLevel)
          .values({
            name: input.name,
            sort: input.sort,
            upgradeSpent: input.upgradeSpentFen,
            upgradePoints: input.upgradePoints,
            discountBp: input.discountBp,
            useMemberPrice: input.useMemberPrice ? 1 : 0,
            birthdayDiscountBp: input.birthdayDiscountBp,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.memberLevel.id })
          .get();

        new AuditRepository(txCtx.db).insert({
          action: 'member.level.save',
          module: 'member',
          targetType: 'member_level',
          targetId: inserted.id,
          afterValue: input,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
        return inserted.id;
      },
      { ctx: this.ctx },
    );

    return this.listLevels().find((l) => l.id === savedId)!;
  }

  deleteLevel(id: number): { deleted: true } {
    sessionManager.requirePermission('member.level.manage');
    const used = this.ctx.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.member)
      .where(and(eq(schema.member.levelId, id), isNull(schema.member.deletedAt)))
      .get();
    if (Number(used?.cnt ?? 0) > 0) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '该等级下仍有会员，请先调整会员等级后再删除',
      });
    }
    this.ctx.db.delete(schema.memberLevel).where(eq(schema.memberLevel.id, id)).run();
    return { deleted: true };
  }

  // ==================== 2. 储值充值赠送规则管理 ====================

  listRechargeRules(): RechargeRuleDTO[] {
    sessionManager.requirePermission('member.view');
    const rows = this.ctx.db
      .select()
      .from(schema.rechargeRule)
      .orderBy(asc(schema.rechargeRule.minAmount), asc(schema.rechargeRule.id))
      .all();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      minAmountFen: r.minAmount,
      giftAmountFen: r.giftAmount,
      giftPoints: r.giftPoints,
      status: r.status,
    }));
  }

  saveRechargeRule(input: SaveRechargeRuleInput): RechargeRuleDTO {
    sessionManager.requirePermission('member.level.manage');
    const now = Date.now();
    if (input.id) {
      this.ctx.db
        .update(schema.rechargeRule)
        .set({
          name: input.name,
          minAmount: input.minAmountFen,
          giftAmount: input.giftAmountFen,
          giftPoints: input.giftPoints,
          status: input.status,
          updatedAt: now,
        })
        .where(eq(schema.rechargeRule.id, input.id))
        .run();
      return this.listRechargeRules().find((r) => r.id === input.id)!;
    }

    const ins = this.ctx.db
      .insert(schema.rechargeRule)
      .values({
        name: input.name,
        minAmount: input.minAmountFen,
        giftAmount: input.giftAmountFen,
        giftPoints: input.giftPoints,
        status: input.status,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.rechargeRule.id })
      .get();
    return this.listRechargeRules().find((r) => r.id === ins.id)!;
  }

  deleteRechargeRule(id: number): { deleted: true } {
    sessionManager.requirePermission('member.level.manage');
    this.ctx.db.delete(schema.rechargeRule).where(eq(schema.rechargeRule.id, id)).run();
    return { deleted: true };
  }

  // ==================== 3. 会员档案查询、详情与增改 ====================

  queryMembers(input: QueryMembersInput): PaginatedResult<MemberListItemDTO> {
    sessionManager.requirePermission('member.view');
    const settingRepo = new SettingRepository(this.ctx.db);
    const bizDate = computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);
    const todayMd = bizDate.slice(5, 10);

    const conds = [isNull(schema.member.deletedAt)];
    if (!input.includeDisabled) {
      conds.push(eq(schema.member.status, 1));
    }
    if (input.levelId) {
      conds.push(eq(schema.member.levelId, input.levelId));
    }
    if (input.birthdayTodayOnly) {
      conds.push(eq(schema.member.birthdayMd, todayMd));
    }
    if (input.keyword) {
      const kw = `%${input.keyword}%`;
      conds.push(
        or(
          like(schema.member.phone, kw),
          like(schema.member.cardNo, kw),
          like(schema.member.name, kw),
          eq(schema.member.phoneLast4, input.keyword),
        )!,
      );
    }

    const whereClause = and(...conds);
    const cntRow = this.ctx.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.member)
      .where(whereClause)
      .get();
    const total = Number(cntRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.ctx.db
      .select({
        m: schema.member,
        lv: schema.memberLevel,
      })
      .from(schema.member)
      .innerJoin(schema.memberLevel, eq(schema.member.levelId, schema.memberLevel.id))
      .where(whereClause)
      .orderBy(desc(schema.member.createdAt), desc(schema.member.id))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    return {
      items: rows.map((r) => this.mapMemberListItem(r.m, r.lv, bizDate)),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  getMemberDetail(memberId: number): MemberDetailDTO {
    sessionManager.requirePermission('member.view');
    const settingRepo = new SettingRepository(this.ctx.db);
    const bizDate = computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);

    const row = this.ctx.db
      .select({
        m: schema.member,
        lv: schema.memberLevel,
      })
      .from(schema.member)
      .innerJoin(schema.memberLevel, eq(schema.member.levelId, schema.memberLevel.id))
      .where(and(eq(schema.member.id, memberId), isNull(schema.member.deletedAt)))
      .get();
    if (!row) {
      throw new AppError({ code: 'NOT_FOUND', message: '未找到指定会员档案' });
    }

    const recentOrders = this.ctx.db
      .select()
      .from(schema.salesOrder)
      .where(and(eq(schema.salesOrder.memberId, memberId), eq(schema.salesOrder.isPractice, 0)))
      .orderBy(desc(schema.salesOrder.createdAt))
      .limit(20)
      .all();

    const ptsRows = this.ctx.db
      .select()
      .from(schema.memberPointsLedger)
      .where(eq(schema.memberPointsLedger.memberId, memberId))
      .orderBy(desc(schema.memberPointsLedger.id))
      .limit(40)
      .all();

    const balRows = this.ctx.db
      .select()
      .from(schema.memberBalanceLedger)
      .where(eq(schema.memberBalanceLedger.memberId, memberId))
      .orderBy(desc(schema.memberBalanceLedger.id))
      .limit(40)
      .all();

    const rcRows = this.ctx.db
      .select({
        rc: schema.memberRecharge,
        methodName: schema.payMethod.name,
      })
      .from(schema.memberRecharge)
      .leftJoin(schema.payMethod, eq(schema.memberRecharge.payMethod, schema.payMethod.code))
      .where(eq(schema.memberRecharge.memberId, memberId))
      .orderBy(desc(schema.memberRecharge.createdAt))
      .limit(30)
      .all();

    const empMap = this.loadEmployeeNameMap([
      ...ptsRows.map((p) => p.operatorId),
      ...balRows.map((b) => b.operatorId),
      ...rcRows.flatMap((r) => [r.rc.createdBy, r.rc.authorizerId]),
    ]);

    return {
      ...this.mapMemberListItem(row.m, row.lv, bizDate),
      recentOrders: recentOrders.map((o) => ({
        orderId: o.id,
        orderNo: o.orderNo,
        payableAmountFen: o.payableAmount,
        pointsEarned: o.pointsEarned,
        status: o.status,
        createdAt: o.createdAt,
      })),
      pointsLedgers: ptsRows.map((p) => ({
        id: p.id,
        memberId: p.memberId,
        bizType: p.bizType as MemberPointsLedgerDTO['bizType'],
        bizTypeLabel: POINTS_BIZ_LABELS[p.bizType as MemberPointsLedgerDTO['bizType']] ?? p.bizType,
        bizNo: p.bizNo,
        pointsChange: p.pointsChange,
        pointsAfter: p.pointsAfter,
        remark: p.remark,
        operatorName: p.operatorId ? (empMap.get(p.operatorId) ?? null) : null,
        createdAt: p.createdAt,
      })),
      balanceLedgers: balRows.map((b) => ({
        id: b.id,
        memberId: b.memberId,
        bizType: b.bizType as MemberBalanceLedgerDTO['bizType'],
        bizTypeLabel:
          BALANCE_BIZ_LABELS[b.bizType as MemberBalanceLedgerDTO['bizType']] ?? b.bizType,
        bizNo: b.bizNo,
        principalChangeFen: b.principalChange,
        giftChangeFen: b.giftChange,
        totalChangeFen: b.principalChange + b.giftChange,
        principalAfterFen: b.principalAfter,
        giftAfterFen: b.giftAfter,
        totalAfterFen: b.principalAfter + b.giftAfter,
        remark: b.remark,
        operatorName: b.operatorId ? (empMap.get(b.operatorId) ?? null) : null,
        createdAt: b.createdAt,
      })),
      recharges: rcRows.map((r) => ({
        id: r.rc.id,
        rechargeNo: r.rc.rechargeNo,
        memberId: r.rc.memberId,
        memberName: row.m.name,
        memberCardNo: row.m.cardNo,
        type: r.rc.type as 'recharge' | 'refund',
        principalAmountFen: r.rc.principalAmount,
        giftAmountFen: r.rc.giftAmount,
        payMethod: r.rc.payMethod,
        payMethodName: r.methodName ?? r.rc.payMethod,
        bizDate: r.rc.bizDate,
        remark: r.rc.remark,
        operatorName: r.rc.createdBy ? (empMap.get(r.rc.createdBy) ?? null) : null,
        authorizerName: r.rc.authorizerId ? (empMap.get(r.rc.authorizerId) ?? null) : null,
        createdAt: r.rc.createdAt,
      })),
    };
  }

  saveMember(input: SaveMemberInput): MemberListItemDTO {
    const reqPerm = input.id ? 'member.update' : 'member.create';
    const { session } = sessionManager.requirePermission(reqPerm);

    const savedId = runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const catRepo = new CatalogRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const dupPhone = txCtx.db
          .select()
          .from(schema.member)
          .where(and(eq(schema.member.phone, input.phone), isNull(schema.member.deletedAt)))
          .get();
        if (dupPhone && dupPhone.id !== input.id) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `手机号「${input.phone}」已被会员 ${dupPhone.name} (${dupPhone.cardNo}) 使用`,
          });
        }

        const birthday = input.birthday?.trim() || null;
        const birthdayMd = birthday ? birthday.slice(5, 10) : null;

        let payPasswordHash: string | null | undefined = undefined;
        if (input.payPassword === '__CLEAR__') {
          payPasswordHash = null;
        } else if (input.payPassword && input.payPassword.trim().length > 0) {
          if (input.payPassword.trim().length < 4) {
            throw new AppError({
              code: 'VALIDATION_ERROR',
              message: '储值支付密码长度不能少于 4 位',
            });
          }
          payPasswordHash = bcrypt.hashSync(input.payPassword.trim(), 10);
        }

        if (input.id) {
          const cur = txCtx.db
            .select()
            .from(schema.member)
            .where(eq(schema.member.id, input.id))
            .get();
          if (!cur) {
            throw new AppError({ code: 'NOT_FOUND', message: '会员不存在' });
          }

          const nextCardNo = input.cardNo.trim() || cur.cardNo;
          if (nextCardNo !== cur.cardNo) {
            const dupCard = txCtx.db
              .select()
              .from(schema.member)
              .where(eq(schema.member.cardNo, nextCardNo))
              .get();
            if (dupCard && dupCard.id !== input.id) {
              throw new AppError({
                code: 'DUPLICATE_RECORD',
                message: `会员卡号「${nextCardNo}」已存在`,
              });
            }
          }

          txCtx.db
            .update(schema.member)
            .set({
              cardNo: nextCardNo,
              phone: input.phone,
              phoneLast4: input.phone.slice(-4),
              name: input.name,
              gender: input.gender,
              birthday,
              birthdayMd,
              levelId: input.levelId ?? cur.levelId,
              ...(payPasswordHash !== undefined ? { payPasswordHash } : {}),
              status: input.status,
              remark: input.remark,
              updatedAt: now,
            })
            .where(eq(schema.member.id, input.id))
            .run();

          return input.id;
        }

        const levels = txCtx.db
          .select()
          .from(schema.memberLevel)
          .orderBy(asc(schema.memberLevel.sort))
          .all();
        const levelId = input.levelId ?? levels[0]!.id;

        let cardNo = input.cardNo.trim();
        if (!cardNo) {
          const seq = catRepo.nextSequence('SEQ_MEMBER_CARD', 90001);
          cardNo = `VIP${seq}`;
        } else {
          const dupCard = txCtx.db
            .select()
            .from(schema.member)
            .where(eq(schema.member.cardNo, cardNo))
            .get();
          if (dupCard) {
            throw new AppError({
              code: 'DUPLICATE_RECORD',
              message: `会员卡号「${cardNo}」已存在`,
            });
          }
        }

        const inserted = txCtx.db
          .insert(schema.member)
          .values({
            cardNo,
            phone: input.phone,
            phoneLast4: input.phone.slice(-4),
            name: input.name,
            gender: input.gender,
            birthday,
            birthdayMd,
            levelId,
            points: 0,
            balancePrincipal: 0,
            balanceGift: 0,
            totalSpent: 0,
            totalOrders: 0,
            payPasswordHash: payPasswordHash ?? null,
            status: input.status,
            remark: input.remark,
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.member.id })
          .get();

        auditRepo.insert({
          action: 'member.create',
          module: 'member',
          targetType: 'member',
          targetId: inserted.id,
          afterValue: { cardNo, phone: input.phone, name: input.name },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return inserted.id;
      },
      { ctx: this.ctx },
    );

    const settingRepo = new SettingRepository(this.ctx.db);
    const bizDate = computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);
    const row = this.ctx.db
      .select({ m: schema.member, lv: schema.memberLevel })
      .from(schema.member)
      .innerJoin(schema.memberLevel, eq(schema.member.levelId, schema.memberLevel.id))
      .where(eq(schema.member.id, savedId))
      .get()!;
    return this.mapMemberListItem(row.m, row.lv, bizDate);
  }

  // ==================== 4. 会员储值充值 & 退储值（本金/赠送金独立核算） ====================

  rechargeMember(input: MemberRechargeInput): MemberRechargeDTO {
    const { session } = sessionManager.requirePermission('member.recharge');

    return runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const posRepo = new PosRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const mRow = txCtx.db
          .select()
          .from(schema.member)
          .where(and(eq(schema.member.id, input.memberId), isNull(schema.member.deletedAt)))
          .get();
        if (!mRow || mRow.status !== 1) {
          throw new AppError({ code: 'BUSINESS_RULE_VIOLATION', message: '会员不存在或已停用' });
        }

        const bizDate = computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);
        const activeShift = posRepo.getActiveShift(session.terminal.id);

        // 若未显式传赠送金额且传了 ruleId（或自动匹配），尊重前端确认值，否则校验规则
        let giftAmt = input.giftAmountFen;
        let giftPts = input.giftPoints;
        let usedRuleId = input.ruleId ?? null;
        if (usedRuleId === null && giftAmt === 0 && giftPts === 0) {
          const allRules = txCtx.db.select().from(schema.rechargeRule).all();
          const matched = matchBestRechargeRule(
            input.principalAmountFen,
            allRules.map((r) => ({
              id: r.id,
              name: r.name,
              minAmountFen: r.minAmount,
              giftAmountFen: r.giftAmount,
              giftPoints: r.giftPoints,
              status: r.status,
            })),
          );
          if (matched.ruleId) {
            usedRuleId = matched.ruleId;
            giftAmt = matched.giftAmountFen;
            giftPts = matched.giftPoints;
          }
        }

        const id = generateUuidV7();
        const seq = catRepo.nextSequence(`CZ:${bizDate}`, 1);
        const rechargeNo = formatBizDocNo('CZ', bizDate, seq);

        txCtx.db
          .insert(schema.memberRecharge)
          .values({
            id,
            rechargeNo,
            memberId: mRow.id,
            type: 'recharge',
            principalAmount: input.principalAmountFen,
            giftAmount: giftAmt,
            payMethod: input.payMethod,
            ruleId: usedRuleId,
            shiftId: activeShift?.id ?? null,
            terminalId: session.terminal.id,
            bizDate,
            remark: input.remark || '会员储值充值',
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        const principalAfter = mRow.balancePrincipal + input.principalAmountFen;
        const giftAfter = mRow.balanceGift + giftAmt;
        const pointsAfter = mRow.points + giftPts;

        txCtx.db
          .update(schema.member)
          .set({
            balancePrincipal: principalAfter,
            balanceGift: giftAfter,
            points: pointsAfter,
            updatedAt: now,
          })
          .where(eq(schema.member.id, mRow.id))
          .run();

        txCtx.db
          .insert(schema.memberBalanceLedger)
          .values({
            memberId: mRow.id,
            bizType: 'recharge',
            bizId: id,
            bizNo: rechargeNo,
            principalChange: input.principalAmountFen,
            giftChange: giftAmt,
            principalAfter,
            giftAfter,
            terminalId: session.terminal.id,
            operatorId: session.employee.id,
            remark:
              giftAmt > 0
                ? `储值充值本金 ¥${fenToYuanString(input.principalAmountFen)} + 赠送 ¥${fenToYuanString(giftAmt)}`
                : `储值充值本金 ¥${fenToYuanString(input.principalAmountFen)}`,
            createdAt: now,
          })
          .run();

        if (giftPts > 0) {
          txCtx.db
            .insert(schema.memberPointsLedger)
            .values({
              memberId: mRow.id,
              bizType: 'earn',
              bizId: id,
              bizNo: rechargeNo,
              pointsChange: giftPts,
              pointsAfter,
              remark: `储值充值赠送积分（单号 ${rechargeNo}）`,
              operatorId: session.employee.id,
              createdAt: now,
            })
            .run();
        }

        // 若当前收银机存在活跃班次，同步计入班次充值统计与钱箱现金收入
        if (activeShift) {
          txCtx.db
            .update(schema.shift)
            .set({
              rechargeAmount: sql`${schema.shift.rechargeAmount} + ${input.principalAmountFen}`,
              ...(input.payMethod === 'cash'
                ? { cashIncome: sql`${schema.shift.cashIncome} + ${input.principalAmountFen}` }
                : {}),
              updatedAt: now,
            })
            .where(eq(schema.shift.id, activeShift.id))
            .run();
        }

        auditRepo.insert({
          action: 'member.recharge',
          module: 'member',
          targetType: 'member_recharge',
          targetId: rechargeNo,
          afterValue: {
            memberId: mRow.id,
            principalAmountFen: input.principalAmountFen,
            giftAmountFen: giftAmt,
            payMethod: input.payMethod,
          },
          reason: input.remark,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        const pm = txCtx.db
          .select()
          .from(schema.payMethod)
          .where(eq(schema.payMethod.code, input.payMethod))
          .get();

        return {
          id,
          rechargeNo,
          memberId: mRow.id,
          memberName: mRow.name,
          memberCardNo: mRow.cardNo,
          type: 'recharge',
          principalAmountFen: input.principalAmountFen,
          giftAmountFen: giftAmt,
          payMethod: input.payMethod,
          payMethodName: pm?.name ?? input.payMethod,
          bizDate,
          remark: input.remark,
          operatorName: session.employee.name,
          authorizerName: null,
          createdAt: now,
        };
      },
      { ctx: this.ctx, fullSync: true },
    );
  }

  /** 会员退卡 / 退储值（严格遵循单用途预付卡规范：仅退实付本金，赠送金不退现金） */
  refundMemberRecharge(input: MemberRechargeRefundInput): MemberRechargeDTO {
    const { session, authorizerId } = sessionManager.requirePermission(
      'member.recharge_refund',
      input.grantToken,
    );

    return runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const posRepo = new PosRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const mRow = txCtx.db
          .select()
          .from(schema.member)
          .where(and(eq(schema.member.id, input.memberId), isNull(schema.member.deletedAt)))
          .get();
        if (!mRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '会员不存在' });
        }

        if (input.refundPrincipalFen > mRow.balancePrincipal) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `最多仅可退还储值本金 ¥${fenToYuanString(mRow.balancePrincipal)}（赠送金 ¥${fenToYuanString(mRow.balanceGift)} 不可退现）`,
          });
        }

        const bizDate = computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);
        const activeShift = posRepo.getActiveShift(session.terminal.id);
        const id = generateUuidV7();
        const seq = catRepo.nextSequence(`TC:${bizDate}`, 1);
        const rechargeNo = formatBizDocNo('TC', bizDate, seq);

        const giftClearedFen = input.clearRemainingGift ? mRow.balanceGift : 0;
        const principalAfter = mRow.balancePrincipal - input.refundPrincipalFen;
        const giftAfter = mRow.balanceGift - giftClearedFen;

        txCtx.db
          .insert(schema.memberRecharge)
          .values({
            id,
            rechargeNo,
            memberId: mRow.id,
            type: 'refund',
            principalAmount: input.refundPrincipalFen,
            giftAmount: giftClearedFen,
            payMethod: input.payMethod,
            shiftId: activeShift?.id ?? null,
            terminalId: session.terminal.id,
            bizDate,
            authorizerId,
            remark: input.reason,
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        txCtx.db
          .update(schema.member)
          .set({
            balancePrincipal: principalAfter,
            balanceGift: giftAfter,
            updatedAt: now,
          })
          .where(eq(schema.member.id, mRow.id))
          .run();

        txCtx.db
          .insert(schema.memberBalanceLedger)
          .values({
            memberId: mRow.id,
            bizType: 'recharge_refund',
            bizId: id,
            bizNo: rechargeNo,
            principalChange: -input.refundPrincipalFen,
            giftChange: -giftClearedFen,
            principalAfter,
            giftAfter,
            terminalId: session.terminal.id,
            operatorId: session.employee.id,
            remark: `退储值本金 ¥${fenToYuanString(input.refundPrincipalFen)}${giftClearedFen > 0 ? `（作废赠送金 ¥${fenToYuanString(giftClearedFen)}）` : ''}：${input.reason}`,
            createdAt: now,
          })
          .run();

        auditRepo.insert({
          action: 'member.recharge_refund',
          module: 'member',
          targetType: 'member_recharge',
          targetId: rechargeNo,
          beforeValue: {
            balancePrincipal: mRow.balancePrincipal,
            balanceGift: mRow.balanceGift,
          },
          afterValue: {
            refundPrincipalFen: input.refundPrincipalFen,
            giftClearedFen,
            principalAfter,
            giftAfter,
          },
          reason: input.reason,
          operatorId: session.employee.id,
          authorizerId,
          terminalId: session.terminal.id,
        });

        const pm = txCtx.db
          .select()
          .from(schema.payMethod)
          .where(eq(schema.payMethod.code, input.payMethod))
          .get();

        return {
          id,
          rechargeNo,
          memberId: mRow.id,
          memberName: mRow.name,
          memberCardNo: mRow.cardNo,
          type: 'refund',
          principalAmountFen: input.refundPrincipalFen,
          giftAmountFen: giftClearedFen,
          payMethod: input.payMethod,
          payMethodName: pm?.name ?? input.payMethod,
          bizDate,
          remark: input.reason,
          operatorName: session.employee.name,
          authorizerName: null,
          createdAt: now,
        };
      },
      { ctx: this.ctx, fullSync: true },
    );
  }

  // ==================== 5. 积分手动调整 & 积分兑换礼品 ====================

  adjustOrExchangePoints(input: MemberPointsAdjustInput): { pointsAfter: number } {
    const { session, authorizerId } = sessionManager.requirePermission(
      'member.points_adjust',
      input.grantToken,
    );

    return runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const auditRepo = new AuditRepository(txCtx.db);

        const mRow = txCtx.db
          .select()
          .from(schema.member)
          .where(and(eq(schema.member.id, input.memberId), isNull(schema.member.deletedAt)))
          .get();
        if (!mRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '会员不存在' });
        }

        const delta =
          input.mode === 'exchange' ? -Math.abs(input.pointsDelta) : input.pointsDelta;
        const pointsAfter = mRow.points + delta;
        if (pointsAfter < 0) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `会员当前可用积分（${mRow.points}）不足以扣减 ${Math.abs(delta)} 积分`,
          });
        }

        txCtx.db
          .update(schema.member)
          .set({ points: pointsAfter, updatedAt: now })
          .where(eq(schema.member.id, mRow.id))
          .run();

        txCtx.db
          .insert(schema.memberPointsLedger)
          .values({
            memberId: mRow.id,
            bizType: input.mode,
            bizId: null,
            bizNo: null,
            pointsChange: delta,
            pointsAfter,
            remark: input.reason,
            operatorId: session.employee.id,
            createdAt: now,
          })
          .run();

        auditRepo.insert({
          action: 'member.points_adjust',
          module: 'member',
          targetType: 'member',
          targetId: mRow.cardNo,
          beforeValue: { points: mRow.points },
          afterValue: { mode: input.mode, delta, pointsAfter },
          reason: input.reason,
          operatorId: session.employee.id,
          authorizerId,
          terminalId: session.terminal.id,
        });

        return { pointsAfter };
      },
      { ctx: this.ctx },
    );
  }

  // ==================== 6. 会员 Excel 模板、导入与导出 ====================

  async writeMemberTemplateFile(filePath: string): Promise<void> {
    sessionManager.requirePermission('member.import_export');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('会员导入模板');
    ws.columns = [
      { header: '手机号(必填)', key: 'phone', width: 16 },
      { header: '姓名(必填)', key: 'name', width: 14 },
      { header: '会员卡号(留空自动生成)', key: 'cardNo', width: 20 },
      { header: '性别(男/女/未知)', key: 'gender', width: 14 },
      { header: '生日(YYYY-MM-DD)', key: 'birthday', width: 16 },
      { header: '期初积分', key: 'points', width: 12 },
      { header: '期初储值本金(元)', key: 'principal', width: 18 },
      { header: '备注', key: 'remark', width: 22 },
    ];
    ws.addRow({
      phone: '13900139001',
      name: '示例会员张三',
      cardNo: '',
      gender: '男',
      birthday: '1990-05-20',
      points: 100,
      principal: 50,
      remark: '老店迁移会员',
    });
    await wb.xlsx.writeFile(filePath);
  }

  async importMembersFromFile(filePath: string): Promise<MemberImportResultDTO> {
    const { session } = sessionManager.requirePermission('member.import_export');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(filePath);
    const ws = wb.worksheets[0];
    if (!ws) {
      throw new AppError({ code: 'VALIDATION_ERROR', message: 'Excel 文件中没有工作表' });
    }

    const errors: Array<{ rowNo: number; phone: string; reason: string }> = [];
    let totalRows = 0;
    let importedCount = 0;

    runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const catRepo = new CatalogRepository(txCtx.db);
        const baseLevel = txCtx.db
          .select()
          .from(schema.memberLevel)
          .orderBy(asc(schema.memberLevel.sort))
          .get()!;

        ws.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return; // 表头
          const phone = String(row.getCell(1).text ?? '').trim();
          const name = String(row.getCell(2).text ?? '').trim();
          const rawCard = String(row.getCell(3).text ?? '').trim();
          const genderStr = String(row.getCell(4).text ?? '').trim();
          const birthdayRaw = String(row.getCell(5).text ?? '').trim();
          const pointsRaw = String(row.getCell(6).text ?? '0').trim();
          const principalRaw = String(row.getCell(7).text ?? '0').trim();
          const remark = String(row.getCell(8).text ?? '').trim();

          if (!phone && !name) return;
          totalRows++;

          if (!/^1\d{10}$/.test(phone)) {
            errors.push({ rowNo: rowNumber, phone, reason: '手机号格式不正确（需 11 位数字）' });
            return;
          }
          if (!name) {
            errors.push({ rowNo: rowNumber, phone, reason: '会员姓名不能为空' });
            return;
          }

          const dup = txCtx.db
            .select({ id: schema.member.id })
            .from(schema.member)
            .where(and(eq(schema.member.phone, phone), isNull(schema.member.deletedAt)))
            .get();
          if (dup) {
            errors.push({ rowNo: rowNumber, phone, reason: '手机号已存在，已跳过' });
            return;
          }

          const points = Math.max(0, Number.parseInt(pointsRaw || '0', 10) || 0);
          let principalFen = 0;
          try {
            if (principalRaw && Number(principalRaw) > 0) {
              principalFen = yuanToFen(principalRaw);
            }
          } catch {
            errors.push({ rowNo: rowNumber, phone, reason: '期初储值本金格式无效' });
            return;
          }

          const cardNo = rawCard || `VIP${catRepo.nextSequence('SEQ_MEMBER_CARD', 90001)}`;
          const birthday = /^\d{4}-\d{2}-\d{2}$/.test(birthdayRaw) ? birthdayRaw : null;
          const gender = genderStr === '男' ? 1 : genderStr === '女' ? 2 : 0;

          const ins = txCtx.db
            .insert(schema.member)
            .values({
              cardNo,
              phone,
              phoneLast4: phone.slice(-4),
              name,
              gender,
              birthday,
              birthdayMd: birthday ? birthday.slice(5, 10) : null,
              levelId: baseLevel.id,
              points,
              balancePrincipal: principalFen,
              balanceGift: 0,
              totalSpent: 0,
              totalOrders: 0,
              status: 1,
              remark,
              createdBy: session.employee.id,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: schema.member.id })
            .get();

          if (points > 0) {
            txCtx.db
              .insert(schema.memberPointsLedger)
              .values({
                memberId: ins.id,
                bizType: 'adjust',
                pointsChange: points,
                pointsAfter: points,
                remark: 'Excel 批量导入期初积分',
                operatorId: session.employee.id,
                createdAt: now,
              })
              .run();
          }
          if (principalFen > 0) {
            txCtx.db
              .insert(schema.memberBalanceLedger)
              .values({
                memberId: ins.id,
                bizType: 'adjust',
                bizId: `IMP_${ins.id}`,
                bizNo: cardNo,
                principalChange: principalFen,
                giftChange: 0,
                principalAfter: principalFen,
                giftAfter: 0,
                operatorId: session.employee.id,
                remark: 'Excel 批量导入期初储值本金',
                createdAt: now,
              })
              .run();
          }
          importedCount++;
        });
      },
      { ctx: this.ctx },
    );

    return {
      totalRows,
      importedCount,
      skippedCount: totalRows - importedCount,
      errors,
    };
  }

  async exportMembersToFile(filePath: string): Promise<number> {
    sessionManager.requirePermission('member.import_export');
    const all = this.queryMembers({
      page: 1,
      pageSize: 100,
      keyword: '',
      birthdayTodayOnly: false,
      includeDisabled: true,
    });

    // 读取全量未分页数据用于导出
    const rows = this.ctx.db
      .select({ m: schema.member, lv: schema.memberLevel })
      .from(schema.member)
      .innerJoin(schema.memberLevel, eq(schema.member.levelId, schema.memberLevel.id))
      .where(isNull(schema.member.deletedAt))
      .orderBy(desc(schema.member.createdAt))
      .all();

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('会员档案清单');
    ws.columns = [
      { header: '会员卡号', key: 'cardNo', width: 16 },
      { header: '姓名', key: 'name', width: 14 },
      { header: '手机号', key: 'phone', width: 15 },
      { header: '会员等级', key: 'levelName', width: 12 },
      { header: '生日', key: 'birthday', width: 13 },
      { header: '可用积分', key: 'points', width: 12 },
      { header: '储值本金(元)', key: 'principal', width: 14 },
      { header: '储值赠送金(元)', key: 'gift', width: 14 },
      { header: '累计消费(元)', key: 'spent', width: 14 },
      { header: '消费次数', key: 'orders', width: 10 },
      { header: '备注', key: 'remark', width: 22 },
    ];

    for (const r of rows) {
      ws.addRow({
        cardNo: r.m.cardNo,
        name: r.m.name,
        phone: r.m.phone,
        levelName: r.lv.name,
        birthday: r.m.birthday ?? '',
        points: r.m.points,
        principal: fenToYuanString(r.m.balancePrincipal),
        gift: fenToYuanString(r.m.balanceGift),
        spent: fenToYuanString(r.m.totalSpent),
        orders: r.m.totalOrders,
        remark: r.m.remark,
      });
    }

    await wb.xlsx.writeFile(filePath);
    return Math.max(all.total, rows.length);
  }

  // ==================== 内部辅助 ====================

  private mapMemberListItem(
    m: typeof schema.member.$inferSelect,
    lv: typeof schema.memberLevel.$inferSelect,
    bizDate: string,
  ): MemberListItemDTO {
    const isBday = isMemberBirthdayToday(m.birthdayMd, bizDate);
    const effectiveDiscBp =
      isBday && lv.birthdayDiscountBp !== null
        ? Math.min(lv.discountBp, lv.birthdayDiscountBp)
        : lv.discountBp;

    return {
      id: m.id,
      cardNo: m.cardNo,
      phone: m.phone,
      name: m.name,
      gender: (m.gender as 0 | 1 | 2) ?? 0,
      birthday: m.birthday,
      isBirthdayToday: isBday,
      levelId: lv.id,
      levelName: lv.name,
      discountBp: effectiveDiscBp,
      points: m.points,
      balancePrincipalFen: m.balancePrincipal,
      balanceGiftFen: m.balanceGift,
      totalBalanceFen: m.balancePrincipal + m.balanceGift,
      totalSpentFen: m.totalSpent,
      totalOrders: m.totalOrders,
      hasPayPassword: Boolean(m.payPasswordHash),
      lastVisitAt: m.lastVisitAt,
      status: m.status,
      remark: m.remark,
      createdAt: m.createdAt,
    };
  }

  private loadEmployeeNameMap(
    ids: Array<number | null | undefined>,
    db: DrizzleDb = this.ctx.db,
  ): Map<number, string> {
    const clean = Array.from(new Set(ids.filter((x): x is number => typeof x === 'number')));
    if (clean.length === 0) return new Map();
    const rows = db
      .select({ id: schema.employee.id, name: schema.employee.name })
      .from(schema.employee)
      .where(inArray(schema.employee.id, clean))
      .all();
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}
