/**
 * 商品管理核心业务 Service（SPU/SKU 保存、批量操作、店内码生成、调价历史、高速扫码与搜索）
 */

import { generateInternalBarcode } from '@shared/barcode';
import { AppError } from '@shared/errors';
import { hasPermission } from '@shared/permissions';
import {
  DEFAULT_PRICE_LABEL_TEMPLATE,
  BarcodeLookupResult,
  FastSearchResult,
  PriceHistoryDTO,
  PriceLabelTemplate,
  ProductDetailDTO,
  ProductListItemDTO,
} from '@shared/types/product';
import type { PaginatedResult } from '@shared/types/domain';
import { computeBizDate } from '@shared/utils/biz-date';
import type {
  BatchChangeCategoryInput,
  BatchChangePriceInput,
  BatchChangeStatusInput,
  BarcodeLookupInput,
  FastSearchProductInput,
  QueryPriceHistoryInput,
  QueryProductsInput,
  SaveLabelTemplateInput,
  SaveProductInput,
} from '@shared/validation/product-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { ProductRepository } from '../db/repositories/product-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import { toPinyinInitials } from '../db/seed';
import { productIndexCache } from './product-index-cache';

const KEY_LABEL_TEMPLATE = 'setting.price_label_template';

export class ProductService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /** 分页查询商品列表（自动根据 product.cost_view 控制进价可见性） */
  queryProducts(input: QueryProductsInput): PaginatedResult<ProductListItemDTO> {
    const { session } = sessionManager.requirePermission('product.view');
    const canViewCost = hasPermission(session.permissions, 'product.cost_view', session.isOwner);
    const repo = new ProductRepository(this.ctx.db);
    return repo.queryProductList(input, canViewCost);
  }

  /** 获取商品完整详情 */
  getProductDetail(productId: number): ProductDetailDTO {
    const { session } = sessionManager.requirePermission('product.view');
    const canViewCost = hasPermission(session.permissions, 'product.cost_view', session.isOwner);
    const repo = new ProductRepository(this.ctx.db);
    const detail = repo.getProductDetail(productId, canViewCost);
    if (!detail) {
      throw new AppError({
        code: 'NOT_FOUND',
        message: '未找到该商品档案或已被删除',
      });
    }
    return detail;
  }

  /** 生成唯一店内自编 EAN-13 条码（20 开头） */
  generateInternalBarcode(): { barcode: string } {
    sessionManager.requireActiveSession();
    return runInTransaction(
      (txCtx) => {
        const catRepo = new CatalogRepository(txCtx.db);
        const prodRepo = new ProductRepository(txCtx.db);
        for (let attempt = 0; attempt < 1000; attempt++) {
          const seq = catRepo.nextSequence('SEQ_INTERNAL_BARCODE', 1001);
          const candidate = generateInternalBarcode(seq, '20');
          if (!prodRepo.barcodeExists(candidate)) {
            return { barcode: candidate };
          }
        }
        throw new AppError({
          code: 'INTERNAL_ERROR',
          message: '生成店内码失败，请重试',
        });
      },
      { ctx: this.ctx },
    );
  }

  /** 生成唯一商品编码（如 P00051） */
  generateProductCode(): { code: string } {
    sessionManager.requireActiveSession();
    return runInTransaction(
      (txCtx) => {
        const catRepo = new CatalogRepository(txCtx.db);
        const prodRepo = new ProductRepository(txCtx.db);
        for (let attempt = 0; attempt < 1000; attempt++) {
          const seq = catRepo.nextSequence('SEQ_PRODUCT_CODE', 51);
          const candidate = `P${String(seq).padStart(5, '0')}`;
          if (!prodRepo.productCodeExists(candidate)) {
            return { code: candidate };
          }
        }
        throw new AppError({
          code: 'INTERNAL_ERROR',
          message: '生成商品编码失败，请重试',
        });
      },
      { ctx: this.ctx },
    );
  }

  /** 根据中文品名生成拼音首字母 */
  generatePinyin(name: string): { pinyin: string } {
    sessionManager.requireActiveSession();
    return { pinyin: toPinyinInitials(name) };
  }

  /** 新增或编辑保存商品（保存后实时重建主进程高速内存索引） */
  saveProduct(input: SaveProductInput): ProductDetailDTO {
    const permNeeded = input.id ? 'product.update' : 'product.create';
    const { session } = sessionManager.requirePermission(permNeeded);
    const canEditCost = hasPermission(session.permissions, 'product.cost_view', session.isOwner);

    const savedId = runInTransaction(
      (txCtx) => {
        const prodRepo = new ProductRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        let resolvedCode = input.code.trim();
        if (!resolvedCode) {
          for (let i = 0; i < 1000; i++) {
            const seq = catRepo.nextSequence('SEQ_PRODUCT_CODE', 51);
            const candidate = `P${String(seq).padStart(5, '0')}`;
            if (!prodRepo.productCodeExists(candidate, input.id)) {
              resolvedCode = candidate;
              break;
            }
          }
        } else if (prodRepo.productCodeExists(resolvedCode, input.id)) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `商品编码「${resolvedCode}」已存在`,
            suggestion: '请修改编码，或清空编码框由系统自动生成。',
          });
        }

        const resolvedPinyin = input.pinyin.trim() || toPinyinInitials(input.name);
        const bizSettings = settingRepo.getBusinessSettings();
        const bizDate = computeBizDate(Date.now(), bizSettings.bizDayCutoff);

        const beforeDetail = input.id ? prodRepo.getProductDetail(input.id, true) : null;
        const productId = prodRepo.saveProduct({
          input,
          resolvedCode,
          resolvedPinyin,
          operatorId: session.employee.id,
          canEditCost,
          bizDate,
        });

        auditRepo.insert({
          action: input.id ? 'product.update' : 'product.create',
          module: 'product',
          targetType: 'product',
          targetId: productId,
          beforeValue: beforeDetail ? { code: beforeDetail.code, name: beforeDetail.name } : null,
          afterValue: { code: resolvedCode, name: input.name, skuCount: input.skus.length },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return productId;
      },
      { ctx: this.ctx },
    );

    productIndexCache.rebuild(this.ctx);
    return this.getProductDetail(savedId);
  }

  /** 删除（软删除下架）商品 */
  deleteProduct(productId: number): { deleted: true } {
    const { session } = sessionManager.requirePermission('product.delete');

    runInTransaction(
      (txCtx) => {
        const prodRepo = new ProductRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const before = prodRepo.getProductDetail(productId, true);
        if (!before) {
          throw new AppError({ code: 'NOT_FOUND', message: '商品不存在' });
        }

        prodRepo.softDeleteProduct(productId);
        auditRepo.insert({
          action: 'product.delete',
          module: 'product',
          targetType: 'product',
          targetId: productId,
          beforeValue: { code: before.code, name: before.name },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
      },
      { ctx: this.ctx },
    );

    productIndexCache.rebuild(this.ctx);
    return { deleted: true };
  }

  /** 批量调价 */
  batchChangePrice(input: BatchChangePriceInput): { updatedCount: number } {
    const { session } = sessionManager.requirePermission('product.change_price');

    const updatedCount = runInTransaction(
      (txCtx) => {
        const prodRepo = new ProductRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const cnt = prodRepo.batchChangePrice(input, session.employee.id);

        auditRepo.insert({
          action: 'product.batch_change_price',
          module: 'product',
          targetType: 'product_sku',
          afterValue: { ...input, updatedCount: cnt },
          reason: input.reason,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
        return cnt;
      },
      { ctx: this.ctx },
    );

    productIndexCache.rebuild(this.ctx);
    return { updatedCount };
  }

  /** 批量修改分类 */
  batchChangeCategory(input: BatchChangeCategoryInput): { updatedCount: number } {
    const { session } = sessionManager.requirePermission('product.update');

    const updatedCount = runInTransaction(
      (txCtx) => {
        const catRepo = new CatalogRepository(txCtx.db);
        const prodRepo = new ProductRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const targetCat = catRepo.getCategoryById(input.categoryId);
        if (!targetCat) {
          throw new AppError({ code: 'NOT_FOUND', message: '所选分类不存在' });
        }

        const cnt = prodRepo.batchChangeCategory(input.productIds, input.categoryId);
        auditRepo.insert({
          action: 'product.batch_change_category',
          module: 'product',
          targetType: 'product',
          afterValue: {
            productCount: input.productIds.length,
            categoryId: input.categoryId,
            categoryName: targetCat.name,
          },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
        return cnt;
      },
      { ctx: this.ctx },
    );

    productIndexCache.rebuild(this.ctx);
    return { updatedCount };
  }

  /** 批量启售 / 停售 */
  batchChangeStatus(input: BatchChangeStatusInput): { updatedCount: number } {
    const { session } = sessionManager.requirePermission('product.update');

    const updatedCount = runInTransaction(
      (txCtx) => {
        const prodRepo = new ProductRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const cnt = prodRepo.batchChangeStatus(input.skuIds, input.status);

        auditRepo.insert({
          action: input.status === 1 ? 'product.batch_enable' : 'product.batch_disable',
          module: 'product',
          targetType: 'product_sku',
          afterValue: { skuCount: input.skuIds.length, status: input.status },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
        return cnt;
      },
      { ctx: this.ctx },
    );

    productIndexCache.rebuild(this.ctx);
    return { updatedCount };
  }

  /** 分页查询调价历史 */
  queryPriceHistory(input: QueryPriceHistoryInput): PaginatedResult<PriceHistoryDTO> {
    const { session } = sessionManager.requirePermission('product.view');
    const canViewCost = hasPermission(session.permissions, 'product.cost_view', session.isOwner);
    const repo = new ProductRepository(this.ctx.db);
    const result = repo.queryPriceHistory(input);
    if (!canViewCost) {
      result.items = result.items.filter((i) => i.priceType !== 'purchase');
    }
    return result;
  }

  /** 收银台极速扫码查询（走主进程内存索引） */
  lookupBarcode(input: BarcodeLookupInput): BarcodeLookupResult {
    sessionManager.requireActiveSession();
    return productIndexCache.lookupBarcode(input.barcode, this.ctx);
  }

  /** 收银台与商品选择器极速模糊搜索（走主进程内存索引） */
  fastSearch(input: FastSearchProductInput): FastSearchResult {
    sessionManager.requireActiveSession();
    return productIndexCache.fastSearch(input.keyword, input.limit, this.ctx);
  }

  /** 获取价签打印模板 */
  getLabelTemplate(): PriceLabelTemplate {
    sessionManager.requireActiveSession();
    const settingRepo = new SettingRepository(this.ctx.db);
    return settingRepo.getJson<PriceLabelTemplate>(
      KEY_LABEL_TEMPLATE,
      DEFAULT_PRICE_LABEL_TEMPLATE,
      0,
    );
  }

  /** 保存价签打印模板 */
  saveLabelTemplate(input: SaveLabelTemplateInput): PriceLabelTemplate {
    const { session } = sessionManager.requirePermission('product.print_label');
    const settingRepo = new SettingRepository(this.ctx.db);
    return settingRepo.setJson<PriceLabelTemplate>(
      KEY_LABEL_TEMPLATE,
      input,
      session.employee.id,
      0,
    );
  }
}
