/**
 * 分类（3级物化路径）、品牌、计量单位、供应商及单据流水序列号 Repository
 */

import { and, asc, desc, eq, isNull, like, or, sql } from 'drizzle-orm';
import type {
  BrandDTO,
  CategoryNodeDTO,
  SupplierDTO,
  UnitDTO,
} from '@shared/types/product';
import type { DrizzleDb } from '../client';
import * as schema from '../schema';

export class CatalogRepository {
  constructor(private readonly db: DrizzleDb) {}

  /**
   * 原子获取并递增指定业务键的序列号（与业务处于同一事务时保证无跳号、无冲突）
   */
  nextSequence(seqKey: string, startFrom = 1): number {
    const existing = this.db
      .select()
      .from(schema.docSequence)
      .where(eq(schema.docSequence.seqKey, seqKey))
      .get();

    if (!existing) {
      this.db
        .insert(schema.docSequence)
        .values({ seqKey, currentValue: startFrom })
        .run();
      return startFrom;
    }

    const nextVal = existing.currentValue + 1;
    this.db
      .update(schema.docSequence)
      .set({ currentValue: nextVal })
      .where(eq(schema.docSequence.seqKey, seqKey))
      .run();
    return nextVal;
  }

  // ==================== 1. 分类 (Category) ====================

  listAllCategoriesFlat(): Array<typeof schema.category.$inferSelect & { productCount: number }> {
    const cats = this.db
      .select()
      .from(schema.category)
      .where(isNull(schema.category.deletedAt))
      .orderBy(asc(schema.category.sort), asc(schema.category.id))
      .all();

    const prodCounts = this.db
      .select({
        categoryId: schema.product.categoryId,
        cnt: sql<number>`count(*)`,
      })
      .from(schema.product)
      .where(isNull(schema.product.deletedAt))
      .groupBy(schema.product.categoryId)
      .all();

    const countMap = new Map<number, number>();
    for (const r of prodCounts) {
      if (r.categoryId !== null) {
        countMap.set(r.categoryId, Number(r.cnt));
      }
    }

    return cats.map((c) => ({
      ...c,
      productCount: countMap.get(c.id) ?? 0,
    }));
  }

  /** 构建 3 级商品分类树 */
  getCategoryTree(): CategoryNodeDTO[] {
    const flat = this.listAllCategoriesFlat();
    const nodeMap = new Map<number, CategoryNodeDTO>();

    for (const c of flat) {
      nodeMap.set(c.id, {
        id: c.id,
        parentId: c.parentId,
        code: c.code,
        name: c.name,
        level: (c.level as 1 | 2 | 3) || 1,
        path: c.path,
        sort: c.sort,
        productCount: c.productCount,
        children: [],
      });
    }

    const roots: CategoryNodeDTO[] = [];
    for (const node of nodeMap.values()) {
      if (node.parentId && nodeMap.has(node.parentId)) {
        nodeMap.get(node.parentId)!.children!.push(node);
      } else {
        roots.push(node);
      }
    }

    // 清理空 children 数组，使前端 Tree / Cascader 不展示多余展开箭头
    const cleanEmpty = (nodes: CategoryNodeDTO[]): void => {
      for (const n of nodes) {
        if (n.children && n.children.length > 0) {
          cleanEmpty(n.children);
        } else {
          delete n.children;
        }
      }
    };
    cleanEmpty(roots);
    return roots;
  }

  getCategoryById(id: number): typeof schema.category.$inferSelect | null {
    return (
      this.db
        .select()
        .from(schema.category)
        .where(and(eq(schema.category.id, id), isNull(schema.category.deletedAt)))
        .get() ?? null
    );
  }

  findCategoryByName(name: string, parentId: number | null): typeof schema.category.$inferSelect | null {
    const cond =
      parentId === null
        ? and(eq(schema.category.name, name), isNull(schema.category.parentId), isNull(schema.category.deletedAt))
        : and(eq(schema.category.name, name), eq(schema.category.parentId, parentId), isNull(schema.category.deletedAt));
    return this.db.select().from(schema.category).where(cond).get() ?? null;
  }

  createCategory(data: {
    parentId: number | null;
    code: string | null;
    name: string;
    level: number;
    parentPath: string;
    sort: number;
  }): number {
    const now = Date.now();
    const res = this.db
      .insert(schema.category)
      .values({
        parentId: data.parentId,
        code: data.code || null,
        name: data.name,
        level: data.level,
        path: '/',
        sort: data.sort,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.category.id })
      .get();

    const fullPath = `${data.parentPath}${res.id}/`;
    this.db
      .update(schema.category)
      .set({ path: fullPath })
      .where(eq(schema.category.id, res.id))
      .run();
    return res.id;
  }

  updateCategory(data: {
    id: number;
    parentId: number | null;
    code: string | null;
    name: string;
    level: number;
    newPath: string;
    oldPath: string;
    levelDelta: number;
    sort: number;
  }): void {
    const now = Date.now();
    this.db
      .update(schema.category)
      .set({
        parentId: data.parentId,
        code: data.code || null,
        name: data.name,
        level: data.level,
        path: data.newPath,
        sort: data.sort,
        updatedAt: now,
      })
      .where(eq(schema.category.id, data.id))
      .run();

    // 若移动了父分类，级联更新所有子孙分类的物化路径与层级
    if (data.newPath !== data.oldPath) {
      const descendants = this.db
        .select()
        .from(schema.category)
        .where(
          and(
            like(schema.category.path, `${data.oldPath}%`),
            isNull(schema.category.deletedAt),
          ),
        )
        .all();

      for (const child of descendants) {
        if (child.id === data.id) continue;
        const replacedPath = data.newPath + child.path.slice(data.oldPath.length);
        this.db
          .update(schema.category)
          .set({
            path: replacedPath,
            level: child.level + data.levelDelta,
            updatedAt: now,
          })
          .where(eq(schema.category.id, child.id))
          .run();
      }
    }
  }

  softDeleteCategory(id: number): void {
    const now = Date.now();
    this.db
      .update(schema.category)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.category.id, id))
      .run();
  }

  countActiveChildCategories(parentId: number): number {
    const row = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.category)
      .where(and(eq(schema.category.parentId, parentId), isNull(schema.category.deletedAt)))
      .get();
    return Number(row?.cnt ?? 0);
  }

  countActiveProductsInCategory(categoryId: number): number {
    const row = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.product)
      .where(and(eq(schema.product.categoryId, categoryId), isNull(schema.product.deletedAt)))
      .get();
    return Number(row?.cnt ?? 0);
  }

  // ==================== 2. 品牌 (Brand) ====================

  listBrands(): BrandDTO[] {
    const rows = this.db
      .select()
      .from(schema.brand)
      .where(isNull(schema.brand.deletedAt))
      .orderBy(asc(schema.brand.id))
      .all();

    const prodCounts = this.db
      .select({
        brandId: schema.product.brandId,
        cnt: sql<number>`count(*)`,
      })
      .from(schema.product)
      .where(isNull(schema.product.deletedAt))
      .groupBy(schema.product.brandId)
      .all();

    const countMap = new Map<number, number>();
    for (const r of prodCounts) {
      if (r.brandId !== null) countMap.set(r.brandId, Number(r.cnt));
    }

    return rows.map((b) => ({
      id: b.id,
      name: b.name,
      productCount: countMap.get(b.id) ?? 0,
    }));
  }

  upsertBrand(id: number | undefined, name: string): BrandDTO {
    const now = Date.now();
    if (id) {
      this.db
        .update(schema.brand)
        .set({ name, updatedAt: now })
        .where(eq(schema.brand.id, id))
        .run();
      return this.listBrands().find((b) => b.id === id)!;
    }

    const existingDeleted = this.db
      .select()
      .from(schema.brand)
      .where(eq(schema.brand.name, name))
      .get();

    if (existingDeleted) {
      this.db
        .update(schema.brand)
        .set({ deletedAt: null, updatedAt: now })
        .where(eq(schema.brand.id, existingDeleted.id))
        .run();
      return { id: existingDeleted.id, name, productCount: 0 };
    }

    const res = this.db
      .insert(schema.brand)
      .values({ name, createdAt: now, updatedAt: now })
      .returning({ id: schema.brand.id })
      .get();
    return { id: res.id, name, productCount: 0 };
  }

  softDeleteBrand(id: number): void {
    const now = Date.now();
    this.db
      .update(schema.brand)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.brand.id, id))
      .run();
  }

  // ==================== 3. 计量单位 (Unit) ====================

  listUnits(): UnitDTO[] {
    return this.db
      .select({ id: schema.unit.id, name: schema.unit.name })
      .from(schema.unit)
      .orderBy(asc(schema.unit.id))
      .all();
  }

  saveUnit(id: number | undefined, name: string): UnitDTO {
    const now = Date.now();
    if (id) {
      this.db.update(schema.unit).set({ name, updatedAt: now }).where(eq(schema.unit.id, id)).run();
      return { id, name };
    }
    const existing = this.db.select().from(schema.unit).where(eq(schema.unit.name, name)).get();
    if (existing) {
      return { id: existing.id, name: existing.name };
    }
    const res = this.db
      .insert(schema.unit)
      .values({ name, createdAt: now, updatedAt: now })
      .returning({ id: schema.unit.id })
      .get();
    return { id: res.id, name };
  }

  deleteUnit(id: number): void {
    this.db.delete(schema.unit).where(eq(schema.unit.id, id)).run();
  }

  countProductsUsingUnit(unitId: number): number {
    const row = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.product)
      .where(and(eq(schema.product.unitId, unitId), isNull(schema.product.deletedAt)))
      .get();
    return Number(row?.cnt ?? 0);
  }

  // ==================== 4. 供应商 (Supplier) ====================

  listSuppliers(params: { keyword?: string; includeDisabled?: boolean }): SupplierDTO[] {
    const conds = [isNull(schema.supplier.deletedAt)];
    if (!params.includeDisabled) {
      conds.push(eq(schema.supplier.status, 1));
    }
    if (params.keyword?.trim()) {
      const kw = `%${params.keyword.trim()}%`;
      conds.push(
        or(
          like(schema.supplier.name, kw),
          like(schema.supplier.code, kw),
          like(schema.supplier.contact, kw),
          like(schema.supplier.phone, kw),
        )!,
      );
    }

    const rows = this.db
      .select()
      .from(schema.supplier)
      .where(and(...conds))
      .orderBy(desc(schema.supplier.id))
      .all();

    return rows.map((s) => ({
      id: s.id,
      code: s.code ?? '',
      name: s.name,
      contact: s.contact,
      phone: s.phone,
      address: s.address,
      bankInfo: s.bankInfo,
      payableAmount: s.payableAmount,
      status: s.status,
      remark: s.remark,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    }));
  }

  getSupplierById(id: number): SupplierDTO | null {
    const s = this.db
      .select()
      .from(schema.supplier)
      .where(and(eq(schema.supplier.id, id), isNull(schema.supplier.deletedAt)))
      .get();
    if (!s) return null;
    return {
      id: s.id,
      code: s.code ?? '',
      name: s.name,
      contact: s.contact,
      phone: s.phone,
      address: s.address,
      bankInfo: s.bankInfo,
      payableAmount: s.payableAmount,
      status: s.status,
      remark: s.remark,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    };
  }

  findSupplierByCode(code: string): typeof schema.supplier.$inferSelect | null {
    return (
      this.db
        .select()
        .from(schema.supplier)
        .where(and(eq(schema.supplier.code, code), isNull(schema.supplier.deletedAt)))
        .get() ?? null
    );
  }

  saveSupplier(
    data: {
      id?: number;
      code: string;
      name: string;
      contact: string;
      phone: string;
      address: string;
      bankInfo: string;
      status: number;
      remark: string;
    },
    operatorId: number,
  ): SupplierDTO {
    const now = Date.now();
    if (data.id) {
      this.db
        .update(schema.supplier)
        .set({
          code: data.code,
          name: data.name,
          contact: data.contact,
          phone: data.phone,
          address: data.address,
          bankInfo: data.bankInfo,
          status: data.status,
          remark: data.remark,
          updatedAt: now,
        })
        .where(eq(schema.supplier.id, data.id))
        .run();
      return this.getSupplierById(data.id)!;
    }

    const res = this.db
      .insert(schema.supplier)
      .values({
        code: data.code,
        name: data.name,
        contact: data.contact,
        phone: data.phone,
        address: data.address,
        bankInfo: data.bankInfo,
        status: data.status,
        remark: data.remark,
        createdBy: operatorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.supplier.id })
      .get();
    return this.getSupplierById(res.id)!;
  }

  softDeleteSupplier(id: number): void {
    const now = Date.now();
    this.db
      .update(schema.supplier)
      .set({ deletedAt: now, status: 0, updatedAt: now })
      .where(eq(schema.supplier.id, id))
      .run();
  }
}
