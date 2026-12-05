/**
 * 第 5 阶段：采购入库单、采购退货单（移动加权平均成本自动重算）与供应商应付往来结算 Service
 */

import { and, asc, desc, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { divRound, milliToQtyString } from '@shared/money';
import { hasPermission } from '@shared/permissions';
import {
  calcPurchaseInMovingAverage,
  calcPurchaseReturnCost,
  decodeBatchRemark,
  encodeBatchRemark,
} from '@shared/pricing/inventory-cost';
import type { PaginatedResult } from '@shared/types/domain';
import type {
  InventoryDocStatus,
  PurchaseOrderDTO,
  PurchaseOrderType,
  SupplierLedgerItemDTO,
  SupplierPaymentDTO,
} from '@shared/types/inventory';
import { computeBizDate, formatBizDocNo } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import type {
  CreateSupplierPaymentInput,
  QueryPurchaseOrdersInput,
  QuerySupplierLedgerInput,
  SavePurchaseOrderInput,
} from '@shared/validation/inventory-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, DrizzleDb, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';
import { productIndexCache } from './product-index-cache';

export class PurchaseService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /** 分页查询采购入库单 / 采购退货单列表 */
  queryPurchaseOrders(input: QueryPurchaseOrdersInput): PaginatedResult<PurchaseOrderDTO> {
    this.requireStockReadAccess();
    const conds = [];
    if (input.type !== 'all') {
      conds.push(eq(schema.purchaseOrder.type, input.type));
    }
    if (input.status !== 'all') {
      conds.push(eq(schema.purchaseOrder.status, input.status));
    }
    if (input.supplierId) {
      conds.push(eq(schema.purchaseOrder.supplierId, input.supplierId));
    }
    if (input.keyword) {
      conds.push(like(schema.purchaseOrder.orderNo, `%${input.keyword}%`));
    }

    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const countRow = this.ctx.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.purchaseOrder)
      .where(whereClause)
      .get();
    const total = Number(countRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.ctx.db
      .select({
        po: schema.purchaseOrder,
        supplierName: schema.supplier.name,
      })
      .from(schema.purchaseOrder)
      .innerJoin(schema.supplier, eq(schema.purchaseOrder.supplierId, schema.supplier.id))
      .where(whereClause)
      .orderBy(desc(schema.purchaseOrder.createdAt))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    const empMap = this.loadEmployeeNameMap(
      rows.flatMap((r) => [r.po.createdBy, r.po.approvedBy]),
    );

    return {
      items: rows.map((r) => ({
        id: r.po.id,
        orderNo: r.po.orderNo,
        type: r.po.type as PurchaseOrderType,
        supplierId: r.po.supplierId,
        supplierName: r.supplierName,
        status: r.po.status as InventoryDocStatus,
        totalQtyMilli: r.po.totalQty,
        totalAmountFen: r.po.totalAmount,
        bizDate: r.po.bizDate,
        remark: r.po.remark,
        createdByName: r.po.createdBy ? (empMap.get(r.po.createdBy) ?? null) : null,
        approvedByName: r.po.approvedBy ? (empMap.get(r.po.approvedBy) ?? null) : null,
        approvedAt: r.po.approvedAt,
        createdAt: r.po.createdAt,
      })),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  /** 查看单张采购单及全部明细行 */
  getPurchaseOrderDetail(id: string): PurchaseOrderDTO {
    this.requireStockReadAccess();
    const dto = this.buildPurchaseDetail(this.ctx.db, id);
    if (!dto) {
      throw new AppError({ code: 'NOT_FOUND', message: '未找到指定采购单据' });
    }
    return dto;
  }

  /** 新建或编辑草稿采购入库/退货单（支持一步保存并审核） */
  savePurchaseOrder(input: SavePurchaseOrderInput): PurchaseOrderDTO {
    const reqPerm = input.type === 'in' ? 'stock.purchase.create' : 'stock.return.create';
    const { session } = sessionManager.requirePermission(reqPerm);

    const savedId = runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);

        const supRow = txCtx.db
          .select()
          .from(schema.supplier)
          .where(and(eq(schema.supplier.id, input.supplierId), isNull(schema.supplier.deletedAt)))
          .get();
        if (!supRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '所选供应商不存在或已删除' });
        }

        const bizDate =
          input.bizDate || computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);

        const resolvedLines = input.items.map((it, idx) => {
          const skuMeta = txCtx.db
            .select({
              sku: schema.productSku,
              prod: schema.product,
              unitName: schema.unit.name,
            })
            .from(schema.productSku)
            .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
            .leftJoin(schema.unit, eq(schema.product.unitId, schema.unit.id))
            .where(and(eq(schema.productSku.id, it.skuId), isNull(schema.productSku.deletedAt)))
            .get();

          if (!skuMeta) {
            throw new AppError({
              code: 'NOT_FOUND',
              message: `第 ${idx + 1} 行商品 SKU 不存在或已停用删除`,
            });
          }
          if (skuMeta.prod.productType === 'combo' || skuMeta.prod.productType === 'service') {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: `商品「${skuMeta.prod.name}」为组合套餐或服务项，无需直接采购，请采购其包含的实物单品`,
            });
          }

          const bcRow = txCtx.db
            .select()
            .from(schema.productBarcode)
            .where(eq(schema.productBarcode.skuId, it.skuId))
            .orderBy(desc(schema.productBarcode.isPrimary))
            .get();

          const lineAmountFen = divRound(it.priceFen * it.qtyMilli, 1000);
          return {
            lineNo: idx + 1,
            skuId: it.skuId,
            barcode: bcRow?.barcode ?? skuMeta.sku.skuCode,
            productName: skuMeta.prod.name,
            specText: skuMeta.sku.specText,
            unitName: skuMeta.unitName ?? '',
            qtyMilli: it.qtyMilli,
            priceFen: it.priceFen,
            amountFen: lineAmountFen,
            encodedRemark: encodeBatchRemark(it.productionDate, it.remark ?? ''),
          };
        });

        const totalQty = resolvedLines.reduce((s, l) => s + l.qtyMilli, 0);
        const totalAmount = resolvedLines.reduce((s, l) => s + l.amountFen, 0);

        let poId = input.id;
        if (poId) {
          const existing = txCtx.db
            .select()
            .from(schema.purchaseOrder)
            .where(eq(schema.purchaseOrder.id, poId))
            .get();
          if (!existing) {
            throw new AppError({ code: 'NOT_FOUND', message: '要修改的采购草稿单不存在' });
          }
          if (existing.status !== 'draft') {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: `单据「${existing.orderNo}」已处于 ${existing.status} 状态，禁止修改`,
            });
          }

          txCtx.db
            .update(schema.purchaseOrder)
            .set({
              supplierId: input.supplierId,
              bizDate,
              totalQty,
              totalAmount,
              remark: input.remark,
              updatedAt: now,
            })
            .where(eq(schema.purchaseOrder.id, poId))
            .run();

          txCtx.db
            .delete(schema.purchaseOrderItem)
            .where(eq(schema.purchaseOrderItem.purchaseOrderId, poId))
            .run();
        } else {
          poId = generateUuidV7();
          const prefix = input.type === 'in' ? 'CG' : 'CT';
          const seq = catRepo.nextSequence(`${prefix}:${bizDate}`, 1);
          const orderNo = formatBizDocNo(prefix, bizDate, seq);

          txCtx.db
            .insert(schema.purchaseOrder)
            .values({
              id: poId,
              orderNo,
              type: input.type,
              supplierId: input.supplierId,
              status: 'draft',
              totalQty,
              totalAmount,
              bizDate,
              remark: input.remark,
              createdBy: session.employee.id,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }

        for (const rl of resolvedLines) {
          txCtx.db
            .insert(schema.purchaseOrderItem)
            .values({
              purchaseOrderId: poId,
              lineNo: rl.lineNo,
              skuId: rl.skuId,
              barcode: rl.barcode,
              productName: rl.productName,
              specText: rl.specText,
              unitName: rl.unitName,
              qty: rl.qtyMilli,
              price: rl.priceFen,
              amount: rl.amountFen,
              remark: rl.encodedRemark,
            })
            .run();
        }

        return poId;
      },
      { ctx: this.ctx },
    );

    if (input.autoApprove) {
      return this.approvePurchaseOrder(savedId);
    }
    return this.getPurchaseOrderDetail(savedId);
  }

  /**
   * 审核采购入库单 / 采购退货单：
   * 原子事务内重算移动加权平均成本、更新库存快照、写入库存台账、更新供应商应付款及往来流水
   */
  approvePurchaseOrder(id: string): PurchaseOrderDTO {
    const preRow = this.ctx.db
      .select()
      .from(schema.purchaseOrder)
      .where(eq(schema.purchaseOrder.id, id))
      .get();
    if (!preRow) {
      throw new AppError({ code: 'NOT_FOUND', message: '采购单据不存在' });
    }

    const reqPerm = preRow.type === 'in' ? 'stock.purchase.approve' : 'stock.return.approve';
    const { session } = sessionManager.requirePermission(reqPerm);

    runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const auditRepo = new AuditRepository(txCtx.db);

        const po = txCtx.db
          .select()
          .from(schema.purchaseOrder)
          .where(eq(schema.purchaseOrder.id, id))
          .get()!;
        if (po.status !== 'draft') {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `单据「${po.orderNo}」状态为 ${po.status}，仅草稿单可执行审核`,
          });
        }

        const lines = txCtx.db
          .select()
          .from(schema.purchaseOrderItem)
          .where(eq(schema.purchaseOrderItem.purchaseOrderId, po.id))
          .orderBy(asc(schema.purchaseOrderItem.lineNo))
          .all();

        if (lines.length === 0) {
          throw new AppError({
            code: 'VALIDATION_ERROR',
            message: '采购单没有任何商品明细，无法审核',
          });
        }

        for (const item of lines) {
          const skuMeta = txCtx.db
            .select({
              sku: schema.productSku,
              prodType: schema.product.productType,
            })
            .from(schema.productSku)
            .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
            .where(eq(schema.productSku.id, item.skuId))
            .get();

          if (!skuMeta) {
            throw new AppError({
              code: 'NOT_FOUND',
              message: `商品「${item.productName}」已不存在，无法审核`,
            });
          }

          // 支持整箱采购自动按换算比折算到基础单品库存
          const targetSkuId = skuMeta.sku.stockBaseSkuId ?? skuMeta.sku.id;
          const ratio = skuMeta.sku.stockBaseSkuId ? Math.max(1, skuMeta.sku.stockRatio) : 1;
          const baseQtyMilli = item.qty * ratio;
          const baseUnitPriceFen = ratio > 1 ? divRound(item.price, ratio) : item.price;

          const invRow = txCtx.db
            .select()
            .from(schema.inventory)
            .where(eq(schema.inventory.skuId, targetSkuId))
            .get();

          if (invRow?.frozen === 1) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: `商品「${item.productName}」正在盘点冻结中，暂时无法办理采购出入库`,
              suggestion: '请先完成或作废正在进行中的库存盘点单。',
            });
          }

          const curQty = invRow?.qty ?? 0;
          const curCost = invRow?.costAmount ?? 0;

          if (po.type === 'in') {
            const mv = calcPurchaseInMovingAverage({
              currentQtyMilli: curQty,
              currentCostAmountFen: curCost,
              inQtyMilli: baseQtyMilli,
              inUnitPriceFen: baseUnitPriceFen,
              inLineAmountFen: item.amount,
            });

            txCtx.db
              .insert(schema.inventory)
              .values({
                skuId: targetSkuId,
                qty: mv.qtyAfterMilli,
                costAmount: mv.costAfterFen,
                frozen: 0,
                lastInAt: now,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: schema.inventory.skuId,
                set: {
                  qty: mv.qtyAfterMilli,
                  costAmount: mv.costAfterFen,
                  lastInAt: now,
                  updatedAt: now,
                },
              })
              .run();

            txCtx.db
              .insert(schema.inventoryLedger)
              .values({
                skuId: targetSkuId,
                bizType: 'purchase_in',
                bizId: po.id,
                bizNo: po.orderNo,
                bizLineId: item.id,
                qtyChange: mv.qtyChangeMilli,
                qtyAfter: mv.qtyAfterMilli,
                costChange: mv.costChangeFen,
                costAmountAfter: mv.costAfterFen,
                bizDate: po.bizDate,
                terminalId: session.terminal.id,
                operatorId: session.employee.id,
                remark: item.remark || `采购入库（${po.orderNo}）`,
                createdAt: now,
              })
              .run();

            // 同步更新 SKU 最新参考进价并记录进价变动历史
            if (skuMeta.sku.refPurchasePrice !== item.price) {
              txCtx.db
                .update(schema.productSku)
                .set({ refPurchasePrice: item.price, updatedAt: now })
                .where(eq(schema.productSku.id, skuMeta.sku.id))
                .run();
              txCtx.db
                .insert(schema.priceHistory)
                .values({
                  skuId: skuMeta.sku.id,
                  priceType: 'purchase',
                  oldPrice: skuMeta.sku.refPurchasePrice,
                  newPrice: item.price,
                  source: 'manual',
                  reason: `采购入库单 ${po.orderNo} 审核更新进价`,
                  createdBy: session.employee.id,
                  createdAt: now,
                  updatedAt: now,
                })
                .run();
            }
          } else {
            const isWeighted = skuMeta.prodType === 'weighted';
            if (curQty < baseQtyMilli) {
              throw new AppError({
                code: 'BUSINESS_RULE_VIOLATION',
                message: `商品「${item.productName}」当前库存（${milliToQtyString(curQty, isWeighted)}）不足以执行采购退货（需退 ${milliToQtyString(baseQtyMilli, isWeighted)}）`,
              });
            }

            const mv = calcPurchaseReturnCost({
              currentQtyMilli: curQty,
              currentCostAmountFen: curCost,
              returnQtyMilli: baseQtyMilli,
              returnUnitPriceFen: baseUnitPriceFen,
              returnLineAmountFen: item.amount,
            });

            txCtx.db
              .update(schema.inventory)
              .set({
                qty: mv.qtyAfterMilli,
                costAmount: mv.costAfterFen,
                lastOutAt: now,
                updatedAt: now,
              })
              .where(eq(schema.inventory.skuId, targetSkuId))
              .run();

            txCtx.db
              .insert(schema.inventoryLedger)
              .values({
                skuId: targetSkuId,
                bizType: 'purchase_return',
                bizId: po.id,
                bizNo: po.orderNo,
                bizLineId: item.id,
                qtyChange: mv.qtyChangeMilli,
                qtyAfter: mv.qtyAfterMilli,
                costChange: mv.costChangeFen,
                costAmountAfter: mv.costAfterFen,
                bizDate: po.bizDate,
                terminalId: session.terminal.id,
                operatorId: session.employee.id,
                remark: item.remark || `采购退货出库（${po.orderNo}）`,
                createdAt: now,
              })
              .run();
          }
        }

        // 同步更新供应商应付款余额与供应商往来台账
        const supRow = txCtx.db
          .select()
          .from(schema.supplier)
          .where(eq(schema.supplier.id, po.supplierId))
          .get()!;
        const amountDelta = po.type === 'in' ? po.totalAmount : -po.totalAmount;
        const balanceAfter = supRow.payableAmount + amountDelta;

        txCtx.db
          .update(schema.supplier)
          .set({ payableAmount: balanceAfter, updatedAt: now })
          .where(eq(schema.supplier.id, supRow.id))
          .run();

        txCtx.db
          .insert(schema.supplierLedger)
          .values({
            supplierId: supRow.id,
            bizType: po.type === 'in' ? 'purchase_in' : 'purchase_return',
            bizId: po.id,
            bizNo: po.orderNo,
            amountChange: amountDelta,
            balanceAfter,
            remark: po.remark || (po.type === 'in' ? '采购入库挂应付账' : '采购退货冲减应付账'),
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        txCtx.db
          .update(schema.purchaseOrder)
          .set({
            status: 'approved',
            approvedBy: session.employee.id,
            approvedAt: now,
            updatedAt: now,
          })
          .where(eq(schema.purchaseOrder.id, po.id))
          .run();

        auditRepo.insert({
          action: po.type === 'in' ? 'stock.purchase.approve' : 'stock.return.approve',
          module: 'stock',
          targetType: 'purchase_order',
          targetId: po.orderNo,
          afterValue: {
            orderNo: po.orderNo,
            type: po.type,
            supplierId: po.supplierId,
            totalQty: po.totalQty,
            totalAmountFen: po.totalAmount,
          },
          reason: po.remark,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
      },
      { ctx: this.ctx, fullSync: true },
    );

    productIndexCache.rebuild(this.ctx);
    return this.getPurchaseOrderDetail(id);
  }

  /** 作废草稿态采购单 */
  voidPurchaseOrder(id: string): { voided: true } {
    const preRow = this.ctx.db
      .select()
      .from(schema.purchaseOrder)
      .where(eq(schema.purchaseOrder.id, id))
      .get();
    if (!preRow) {
      throw new AppError({ code: 'NOT_FOUND', message: '采购单据不存在' });
    }
    const reqPerm = preRow.type === 'in' ? 'stock.purchase.create' : 'stock.return.create';
    const { session } = sessionManager.requirePermission(reqPerm);

    if (preRow.status !== 'draft') {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '仅草稿状态的采购单允许作废，已审核单据请通过采购退货单冲减',
      });
    }

    const now = Date.now();
    this.ctx.db
      .update(schema.purchaseOrder)
      .set({ status: 'void', updatedAt: now })
      .where(eq(schema.purchaseOrder.id, id))
      .run();

    new AuditRepository(this.ctx.db).insert({
      action: 'stock.purchase.void',
      module: 'stock',
      targetType: 'purchase_order',
      targetId: preRow.orderNo,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return { voided: true };
  }

  // ==================== 供应商往来账与结算付款 ====================

  querySupplierLedger(input: QuerySupplierLedgerInput): PaginatedResult<SupplierLedgerItemDTO> {
    this.requireStockReadAccess();
    const whereClause = input.supplierId
      ? eq(schema.supplierLedger.supplierId, input.supplierId)
      : undefined;

    const cntRow = this.ctx.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.supplierLedger)
      .where(whereClause)
      .get();
    const total = Number(cntRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.ctx.db
      .select({
        sl: schema.supplierLedger,
        supplierName: schema.supplier.name,
      })
      .from(schema.supplierLedger)
      .innerJoin(schema.supplier, eq(schema.supplierLedger.supplierId, schema.supplier.id))
      .where(whereClause)
      .orderBy(desc(schema.supplierLedger.createdAt), desc(schema.supplierLedger.id))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    const empMap = this.loadEmployeeNameMap(rows.map((r) => r.sl.createdBy));

    return {
      items: rows.map((r) => ({
        id: r.sl.id,
        supplierId: r.sl.supplierId,
        supplierName: r.supplierName,
        bizType: r.sl.bizType as SupplierLedgerItemDTO['bizType'],
        bizNo: r.sl.bizNo,
        amountChangeFen: r.sl.amountChange,
        balanceAfterFen: r.sl.balanceAfter,
        remark: r.sl.remark,
        operatorName: r.sl.createdBy ? (empMap.get(r.sl.createdBy) ?? null) : null,
        createdAt: r.sl.createdAt,
      })),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  querySupplierPayments(input: QuerySupplierLedgerInput): PaginatedResult<SupplierPaymentDTO> {
    this.requireStockReadAccess();
    const whereClause = input.supplierId
      ? eq(schema.supplierPayment.supplierId, input.supplierId)
      : undefined;

    const cntRow = this.ctx.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.supplierPayment)
      .where(whereClause)
      .get();
    const total = Number(cntRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.ctx.db
      .select({
        sp: schema.supplierPayment,
        supplierName: schema.supplier.name,
        methodName: schema.payMethod.name,
      })
      .from(schema.supplierPayment)
      .innerJoin(schema.supplier, eq(schema.supplierPayment.supplierId, schema.supplier.id))
      .leftJoin(schema.payMethod, eq(schema.supplierPayment.payMethod, schema.payMethod.code))
      .where(whereClause)
      .orderBy(desc(schema.supplierPayment.createdAt))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    const empMap = this.loadEmployeeNameMap(rows.map((r) => r.sp.createdBy));

    return {
      items: rows.map((r) => ({
        id: r.sp.id,
        paymentNo: r.sp.paymentNo,
        supplierId: r.sp.supplierId,
        supplierName: r.supplierName,
        amountFen: r.sp.amount,
        payMethod: r.sp.payMethod,
        payMethodName: r.methodName ?? r.sp.payMethod,
        remark: r.sp.remark,
        operatorName: r.sp.createdBy ? (empMap.get(r.sp.createdBy) ?? null) : null,
        createdAt: r.sp.createdAt,
      })),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  /** 登记供应商货款结算付款单并扣减应付余额 */
  createSupplierPayment(input: CreateSupplierPaymentInput): SupplierPaymentDTO {
    const { session } = sessionManager.requirePermission('stock.supplier_payment');

    return runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const supRow = txCtx.db
          .select()
          .from(schema.supplier)
          .where(and(eq(schema.supplier.id, input.supplierId), isNull(schema.supplier.deletedAt)))
          .get();
        if (!supRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '供应商不存在' });
        }

        const bizDate = computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);
        const seq = catRepo.nextSequence(`FK:${bizDate}`, 1);
        const paymentNo = formatBizDocNo('FK', bizDate, seq);
        const id = generateUuidV7();

        txCtx.db
          .insert(schema.supplierPayment)
          .values({
            id,
            paymentNo,
            supplierId: supRow.id,
            amount: input.amountFen,
            payMethod: input.payMethod,
            remark: input.remark,
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        const balanceAfter = supRow.payableAmount - input.amountFen;
        txCtx.db
          .update(schema.supplier)
          .set({ payableAmount: balanceAfter, updatedAt: now })
          .where(eq(schema.supplier.id, supRow.id))
          .run();

        txCtx.db
          .insert(schema.supplierLedger)
          .values({
            supplierId: supRow.id,
            bizType: 'payment',
            bizId: id,
            bizNo: paymentNo,
            amountChange: -input.amountFen,
            balanceAfter,
            remark: input.remark || '供应商货款结算付款',
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        auditRepo.insert({
          action: 'stock.supplier_payment',
          module: 'stock',
          targetType: 'supplier_payment',
          targetId: paymentNo,
          beforeValue: { payableBeforeFen: supRow.payableAmount },
          afterValue: { amountFen: input.amountFen, payableAfterFen: balanceAfter },
          reason: input.remark,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        const methodRow = txCtx.db
          .select()
          .from(schema.payMethod)
          .where(eq(schema.payMethod.code, input.payMethod))
          .get();

        return {
          id,
          paymentNo,
          supplierId: supRow.id,
          supplierName: supRow.name,
          amountFen: input.amountFen,
          payMethod: input.payMethod,
          payMethodName: methodRow?.name ?? input.payMethod,
          remark: input.remark,
          operatorName: session.employee.name,
          createdAt: now,
        };
      },
      { ctx: this.ctx, fullSync: true },
    );
  }

  // ==================== 内部组装辅助 ====================

  private buildPurchaseDetail(db: DrizzleDb, id: string): PurchaseOrderDTO | null {
    const row = db
      .select({
        po: schema.purchaseOrder,
        supplierName: schema.supplier.name,
      })
      .from(schema.purchaseOrder)
      .innerJoin(schema.supplier, eq(schema.purchaseOrder.supplierId, schema.supplier.id))
      .where(eq(schema.purchaseOrder.id, id))
      .get();
    if (!row) return null;

    const items = db
      .select({
        poi: schema.purchaseOrderItem,
        prodType: schema.product.productType,
      })
      .from(schema.purchaseOrderItem)
      .leftJoin(schema.productSku, eq(schema.purchaseOrderItem.skuId, schema.productSku.id))
      .leftJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(eq(schema.purchaseOrderItem.purchaseOrderId, id))
      .orderBy(asc(schema.purchaseOrderItem.lineNo))
      .all();

    const empMap = this.loadEmployeeNameMap([row.po.createdBy, row.po.approvedBy], db);

    return {
      id: row.po.id,
      orderNo: row.po.orderNo,
      type: row.po.type as PurchaseOrderType,
      supplierId: row.po.supplierId,
      supplierName: row.supplierName,
      status: row.po.status as InventoryDocStatus,
      totalQtyMilli: row.po.totalQty,
      totalAmountFen: row.po.totalAmount,
      bizDate: row.po.bizDate,
      remark: row.po.remark,
      createdByName: row.po.createdBy ? (empMap.get(row.po.createdBy) ?? null) : null,
      approvedByName: row.po.approvedBy ? (empMap.get(row.po.approvedBy) ?? null) : null,
      approvedAt: row.po.approvedAt,
      createdAt: row.po.createdAt,
      items: items.map((it) => {
        const decoded = decodeBatchRemark(it.poi.remark);
        return {
          id: it.poi.id,
          lineNo: it.poi.lineNo,
          skuId: it.poi.skuId,
          barcode: it.poi.barcode,
          productName: it.poi.productName,
          specText: it.poi.specText,
          unitName: it.poi.unitName,
          isWeighted: it.prodType === 'weighted',
          qtyMilli: it.poi.qty,
          priceFen: it.poi.price,
          amountFen: it.poi.amount,
          productionDate: decoded.productionDate,
          remark: decoded.remark,
        };
      }),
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

  private requireStockReadAccess(): void {
    const session = sessionManager.requireActiveSession();
    const ok =
      hasPermission(session.permissions, 'stock.view', session.isOwner) ||
      hasPermission(session.permissions, 'stock.purchase.create', session.isOwner) ||
      hasPermission(session.permissions, 'product.supplier.manage', session.isOwner);
    if (!ok) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权访问采购与库存数据' });
    }
  }
}
