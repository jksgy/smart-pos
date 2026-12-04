/**
 * 分类（支持 3 级树）、品牌、计量单位与供应商管理 Service
 */

import { AppError } from '@shared/errors';
import type {
  BrandDTO,
  CategoryNodeDTO,
  SupplierDTO,
  UnitDTO,
} from '@shared/types/product';
import type {
  QuerySuppliersInput,
  SaveBrandInput,
  SaveCategoryInput,
  SaveSupplierInput,
  SaveUnitInput,
} from '@shared/validation/product-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { productIndexCache } from './product-index-cache';

export class CatalogService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  // ==================== 1. 分类树管理 ====================

  getCategoryTree(): CategoryNodeDTO[] {
    sessionManager.requireActiveSession();
    const repo = new CatalogRepository(this.ctx.db);
    return repo.getCategoryTree();
  }

  saveCategory(input: SaveCategoryInput): CategoryNodeDTO[] {
    const { session } = sessionManager.requirePermission('product.category.manage');

    const tree = runInTransaction(
      (txCtx) => {
        const repo = new CatalogRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        let parentPath = '/';
        let level = 1;
        if (input.parentId) {
          const parent = repo.getCategoryById(input.parentId);
          if (!parent) {
            throw new AppError({
              code: 'NOT_FOUND',
              message: '所选上级分类不存在',
            });
          }
          if (parent.level >= 3) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: '商品分类最多支持 3 级',
              suggestion: '请选择 1 级或 2 级分类作为上级分类。',
            });
          }
          parentPath = parent.path;
          level = parent.level + 1;
        }

        // 同级重名检查
        const sameName = repo.findCategoryByName(input.name, input.parentId ?? null);
        if (sameName && sameName.id !== input.id) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `同一上级分类下已存在「${input.name}」`,
          });
        }

        if (input.id) {
          const existing = repo.getCategoryById(input.id);
          if (!existing) {
            throw new AppError({ code: 'NOT_FOUND', message: '分类不存在' });
          }
          if (input.parentId === input.id) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: '不能将自身设为上级分类',
            });
          }
          if (parentPath.startsWith(existing.path)) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: '不能将当前分类移动到其子分类下',
            });
          }

          // 检查子树深度是否会超过 3 级
          const allFlat = repo.listAllCategoriesFlat();
          const descendants = allFlat.filter(
            (c) => c.id !== existing.id && c.path.startsWith(existing.path),
          );
          const maxChildOffset = descendants.reduce(
            (max, c) => Math.max(max, c.level - existing.level),
            0,
          );
          if (level + maxChildOffset > 3) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: '移动后子分类层级将超过 3 级上限',
            });
          }

          const newPath = `${parentPath}${existing.id}/`;
          repo.updateCategory({
            id: existing.id,
            parentId: input.parentId ?? null,
            code: input.code ?? null,
            name: input.name,
            level,
            newPath,
            oldPath: existing.path,
            levelDelta: level - existing.level,
            sort: input.sort,
          });

          auditRepo.insert({
            action: 'category.update',
            module: 'product',
            targetType: 'category',
            targetId: existing.id,
            beforeValue: existing,
            afterValue: { ...input, level, newPath },
            operatorId: session.employee.id,
            terminalId: session.terminal.id,
          });
        } else {
          const newId = repo.createCategory({
            parentId: input.parentId ?? null,
            code: input.code ?? null,
            name: input.name,
            level,
            parentPath,
            sort: input.sort,
          });
          auditRepo.insert({
            action: 'category.create',
            module: 'product',
            targetType: 'category',
            targetId: newId,
            afterValue: { id: newId, ...input, level },
            operatorId: session.employee.id,
            terminalId: session.terminal.id,
          });
        }

        return repo.getCategoryTree();
      },
      { ctx: this.ctx },
    );

    productIndexCache.rebuild(this.ctx);
    return tree;
  }

  deleteCategory(id: number): CategoryNodeDTO[] {
    const { session } = sessionManager.requirePermission('product.category.manage');

    return runInTransaction(
      (txCtx) => {
        const repo = new CatalogRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const existing = repo.getCategoryById(id);
        if (!existing) {
          throw new AppError({ code: 'NOT_FOUND', message: '分类不存在' });
        }
        const childCnt = repo.countActiveChildCategories(id);
        if (childCnt > 0) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `该分类下仍有 ${childCnt} 个子分类，无法直接删除`,
            suggestion: '请先移除或迁移下级子分类。',
          });
        }
        const prodCnt = repo.countActiveProductsInCategory(id);
        if (prodCnt > 0) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `该分类下关联了 ${prodCnt} 个商品，无法删除`,
            suggestion: '请在商品管理中通过「批量改分类」将这些商品转移后再删除。',
          });
        }

        repo.softDeleteCategory(id);
        auditRepo.insert({
          action: 'category.delete',
          module: 'product',
          targetType: 'category',
          targetId: id,
          beforeValue: existing,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return repo.getCategoryTree();
      },
      { ctx: this.ctx },
    );
  }

  // ==================== 2. 品牌与计量单位 ====================

  listBrands(): BrandDTO[] {
    sessionManager.requireActiveSession();
    return new CatalogRepository(this.ctx.db).listBrands();
  }

  saveBrand(input: SaveBrandInput): BrandDTO {
    sessionManager.requirePermission('product.category.manage');
    const repo = new CatalogRepository(this.ctx.db);
    const all = repo.listBrands();
    const dup = all.find((b) => b.name === input.name && b.id !== input.id);
    if (dup) {
      throw new AppError({
        code: 'DUPLICATE_RECORD',
        message: `品牌「${input.name}」已存在`,
      });
    }
    return repo.upsertBrand(input.id, input.name);
  }

  deleteBrand(id: number): { deleted: true } {
    sessionManager.requirePermission('product.category.manage');
    const repo = new CatalogRepository(this.ctx.db);
    const target = repo.listBrands().find((b) => b.id === id);
    if (target && target.productCount > 0) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `该品牌下仍有 ${target.productCount} 个商品，不能删除`,
      });
    }
    repo.softDeleteBrand(id);
    return { deleted: true };
  }

  listUnits(): UnitDTO[] {
    sessionManager.requireActiveSession();
    return new CatalogRepository(this.ctx.db).listUnits();
  }

  saveUnit(input: SaveUnitInput): UnitDTO {
    sessionManager.requirePermission('product.category.manage');
    const repo = new CatalogRepository(this.ctx.db);
    const dup = repo.listUnits().find((u) => u.name === input.name && u.id !== input.id);
    if (dup) {
      throw new AppError({
        code: 'DUPLICATE_RECORD',
        message: `计量单位「${input.name}」已存在`,
      });
    }
    const saved = repo.saveUnit(input.id, input.name);
    productIndexCache.rebuild(this.ctx);
    return saved;
  }

  deleteUnit(id: number): { deleted: true } {
    sessionManager.requirePermission('product.category.manage');
    const repo = new CatalogRepository(this.ctx.db);
    const used = repo.countProductsUsingUnit(id);
    if (used > 0) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `该单位已被 ${used} 个商品使用，不能删除`,
      });
    }
    repo.deleteUnit(id);
    return { deleted: true };
  }

  // ==================== 3. 供应商档案管理 ====================

  listSuppliers(input: QuerySuppliersInput): SupplierDTO[] {
    sessionManager.requireActiveSession();
    return new CatalogRepository(this.ctx.db).listSuppliers(input);
  }

  saveSupplier(input: SaveSupplierInput): SupplierDTO {
    const { session } = sessionManager.requirePermission('product.supplier.manage');

    return runInTransaction(
      (txCtx) => {
        const repo = new CatalogRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        let code = input.code.trim();
        if (!code) {
          const seq = repo.nextSequence('SEQ_SUPPLIER', 10);
          code = `SUP${String(seq).padStart(4, '0')}`;
        }

        const existingByCode = repo.findSupplierByCode(code);
        if (existingByCode && existingByCode.id !== input.id) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `供应商编码「${code}」已存在`,
            suggestion: '请更换编码或留空由系统自动生成。',
          });
        }

        const before = input.id ? repo.getSupplierById(input.id) : null;
        const saved = repo.saveSupplier({ ...input, code }, session.employee.id);

        auditRepo.insert({
          action: input.id ? 'supplier.update' : 'supplier.create',
          module: 'product',
          targetType: 'supplier',
          targetId: saved.id,
          beforeValue: before,
          afterValue: saved,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return saved;
      },
      { ctx: this.ctx },
    );
  }

  deleteSupplier(id: number): { deleted: true } {
    const { session } = sessionManager.requirePermission('product.supplier.manage');
    const repo = new CatalogRepository(this.ctx.db);
    const auditRepo = new AuditRepository(this.ctx.db);

    const existing = repo.getSupplierById(id);
    if (!existing) {
      throw new AppError({ code: 'NOT_FOUND', message: '供应商不存在' });
    }
    if (existing.payableAmount !== 0) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '该供应商尚有未结清的往来应付款余额，禁止删除',
        suggestion: '您可以先将其状态设为「停用」。',
      });
    }

    repo.softDeleteSupplier(id);
    auditRepo.insert({
      action: 'supplier.delete',
      module: 'product',
      targetType: 'supplier',
      targetId: id,
      beforeValue: existing,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return { deleted: true };
  }
}
