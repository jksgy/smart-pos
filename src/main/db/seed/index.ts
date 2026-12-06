/**
 * 数据库种子数据模块：
 * 1. ensureBaseDictionaries: 幂等写入 73 个权限点、4 个系统角色与默认授权、支付方式、会员等级、常用单位；
 * 2. seedDemoData: 生成 50 个便利店演示商品（含普通/称重/组合/拆零）、3 级分类、供应商、快捷面板、10 个演示会员；
 * 3. clearDemoData: 一键清除演示数据（已被业务单据引用的自动降级为停用，保证外键与历史完整）。
 */

import { eq, inArray } from 'drizzle-orm';
import { pinyin } from 'pinyin-pro';
import { DEFAULT_ROLE_TEMPLATES, PERMISSION_DEFINITIONS } from '@shared/permissions';
import { generateInternalBarcode } from '@shared/barcode';
import type { DbContext } from '../client';
import { runInTransaction } from '../client';
import * as schema from '../schema';

export const DEMO_DATA_SETTING_KEY = 'demo.data_ids';

export interface DemoDataRegistry {
  categoryIds: number[];
  brandIds: number[];
  supplierIds: number[];
  productIds: number[];
  skuIds: number[];
  memberIds: number[];
  quickGroupIds: number[];
  promotionIds?: number[];
  couponIds?: number[];
}

/** 根据商品中文名称自动生成拼音首字母助记码（如“可口可乐 500ml” -> "kkkl500ml"） */
export function toPinyinInitials(text: string): string {
  const initials = pinyin(text, { pattern: 'first', toneType: 'none', type: 'array' }).join('');
  return initials.replace(/\s+/g, '').toLowerCase();
}

/**
 * 幂等确保系统核心字典（权限点、内置角色、支付方式、会员等级、基础计量单位）完整存在
 */
export function ensureBaseDictionaries(ctx: DbContext): void {
  runInTransaction(
    ({ db }) => {
      const now = Date.now();

      // 1. 同步全部权限点定义
      for (const perm of PERMISSION_DEFINITIONS) {
        db.insert(schema.permission)
          .values({
            code: perm.code,
            name: perm.name,
            module: perm.module,
            sort: perm.sort,
          })
          .onConflictDoUpdate({
            target: schema.permission.code,
            set: {
              name: perm.name,
              module: perm.module,
              sort: perm.sort,
            },
          })
          .run();
      }

      // 2. 初始化 4 个系统内置角色（仅当角色尚不存在时插入并写入默认权限点，避免覆盖店主后续手工微调）
      for (const tpl of DEFAULT_ROLE_TEMPLATES) {
        const existing = db
          .select()
          .from(schema.role)
          .where(eq(schema.role.code, tpl.code))
          .get();

        if (!existing) {
          const inserted = db
            .insert(schema.role)
            .values({
              code: tpl.code,
              name: tpl.name,
              isSystem: 1,
              maxDiscountBp: tpl.maxDiscountBp,
              remark: tpl.remark,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: schema.role.id })
            .get();

          for (const permCode of tpl.permissions) {
            db.insert(schema.rolePermission)
              .values({
                roleId: inserted.id,
                permissionCode: permCode,
              })
              .onConflictDoNothing()
              .run();
          }
        } else if (tpl.code === 'owner') {
          // 店主始终补齐所有新增权限点
          for (const permCode of tpl.permissions) {
            db.insert(schema.rolePermission)
              .values({
                roleId: existing.id,
                permissionCode: permCode,
              })
              .onConflictDoNothing()
              .run();
          }
        }
      }

      // 3. 初始化默认支付方式
      const defaultPayMethods: Array<{
        code: string;
        name: string;
        kind: string;
        openDrawer: number;
        allowChange: number;
        sort: number;
      }> = [
        { code: 'cash', name: '现金', kind: 'cash', openDrawer: 1, allowChange: 1, sort: 10 },
        { code: 'wechat', name: '微信收款码', kind: 'record', openDrawer: 0, allowChange: 0, sort: 20 },
        { code: 'alipay', name: '支付宝收款码', kind: 'record', openDrawer: 0, allowChange: 0, sort: 30 },
        { code: 'bankcard', name: '银行卡/POS机', kind: 'record', openDrawer: 0, allowChange: 0, sort: 40 },
        { code: 'balance', name: '会员储值', kind: 'balance', openDrawer: 0, allowChange: 0, sort: 50 },
        { code: 'points', name: '积分抵现', kind: 'points', openDrawer: 0, allowChange: 0, sort: 60 },
        { code: 'coupon', name: '代金券/购物券', kind: 'coupon', openDrawer: 0, allowChange: 0, sort: 70 },
        { code: 'credit', name: '挂账/赊账', kind: 'credit', openDrawer: 0, allowChange: 0, sort: 80 },
      ];

      for (const pm of defaultPayMethods) {
        db.insert(schema.payMethod)
          .values({
            ...pm,
            enabled: 1,
            isSystem: 1,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .run();
      }

      // 4. 初始化默认会员等级
      const existingLevels = db.select().from(schema.memberLevel).all();
      if (existingLevels.length === 0) {
        const levels = [
          { name: '普通会员', sort: 1, upgradeSpent: 0, discountBp: 10000, birthdayDiscountBp: 9500 },
          { name: '银卡会员', sort: 2, upgradeSpent: 100000, discountBp: 9800, birthdayDiscountBp: 9200 },
          { name: '金卡会员', sort: 3, upgradeSpent: 500000, discountBp: 9500, birthdayDiscountBp: 8800 },
        ];
        for (const lv of levels) {
          db.insert(schema.memberLevel)
            .values({
              ...lv,
              useMemberPrice: 1,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }
      }

      // 5. 初始化常用计量单位
      const defaultUnits = ['瓶', '听', '袋', '盒', '包', '个', '桶', '箱', '条', '千克', '份'];
      for (const unitName of defaultUnits) {
        db.insert(schema.unit)
          .values({ name: unitName, createdAt: now, updatedAt: now })
          .onConflictDoNothing()
          .run();
      }
    },
    { ctx },
  );
}

interface DemoItemSeed {
  barcode: string;
  name: string;
  catKey: string;
  unitName: string;
  spec: string;
  purchaseFen: number;
  retailFen: number;
  memberFen?: number;
  type?: 'normal' | 'weighted';
  stockQtyMilli: number;
}

const DEMO_PRODUCTS_RAW: readonly DemoItemSeed[] = [
  // 酒水饮料 (12)
  { barcode: '6901939621257', name: '可口可乐 汽水', catKey: 'drink_carb', unitName: '瓶', spec: '500ml', purchaseFen: 220, retailFen: 350, memberFen: 320, stockQtyMilli: 120000 },
  { barcode: '6928804011142', name: '百事可乐 原味汽水', catKey: 'drink_carb', unitName: '瓶', spec: '500ml', purchaseFen: 210, retailFen: 350, memberFen: 320, stockQtyMilli: 96000 },
  { barcode: '6901939621318', name: '雪碧 柠檬味汽水', catKey: 'drink_carb', unitName: '瓶', spec: '500ml', purchaseFen: 220, retailFen: 350, stockQtyMilli: 80000 },
  { barcode: '6921168509256', name: '农夫山泉 饮用天然水', catKey: 'drink_water', unitName: '瓶', spec: '550ml', purchaseFen: 110, retailFen: 200, stockQtyMilli: 240000 },
  { barcode: '6922255451427', name: '怡宝 饮用纯净水', catKey: 'drink_water', unitName: '瓶', spec: '555ml', purchaseFen: 105, retailFen: 200, stockQtyMilli: 200000 },
  { barcode: '6921168593910', name: '东方树叶 茉莉花茶', catKey: 'drink_tea', unitName: '瓶', spec: '500ml', purchaseFen: 360, retailFen: 550, memberFen: 500, stockQtyMilli: 72000 },
  { barcode: '6921168593927', name: '东方树叶 乌龙茶', catKey: 'drink_tea', unitName: '瓶', spec: '500ml', purchaseFen: 360, retailFen: 550, memberFen: 500, stockQtyMilli: 65000 },
  { barcode: '6925303721367', name: '统一 阿萨姆奶茶', catKey: 'drink_tea', unitName: '瓶', spec: '500ml', purchaseFen: 310, retailFen: 500, stockQtyMilli: 60000 },
  { barcode: '6920702221012', name: '红牛 维生素功能饮料', catKey: 'drink_carb', unitName: '听', spec: '250ml', purchaseFen: 460, retailFen: 600, stockQtyMilli: 96000 },
  { barcode: '6937748300018', name: '东鹏特饮 维生素饮料', catKey: 'drink_carb', unitName: '瓶', spec: '500ml', purchaseFen: 330, retailFen: 500, memberFen: 480, stockQtyMilli: 88000 },
  { barcode: '6907992512556', name: '伊利 纯牛奶', catKey: 'drink_milk', unitName: '盒', spec: '250ml', purchaseFen: 230, retailFen: 350, stockQtyMilli: 120000 },
  { barcode: '6907992500195', name: '蒙牛 特仑苏纯牛奶', catKey: 'drink_milk', unitName: '盒', spec: '250ml', purchaseFen: 420, retailFen: 600, memberFen: 550, stockQtyMilli: 72000 },

  // 休闲零食 (12)
  { barcode: '6924743910018', name: '乐事 原味薯片', catKey: 'snack_puff', unitName: '袋', spec: '70g', purchaseFen: 480, retailFen: 750, memberFen: 690, stockQtyMilli: 50000 },
  { barcode: '6924743910025', name: '乐事 黄瓜味薯片', catKey: 'snack_puff', unitName: '袋', spec: '70g', purchaseFen: 480, retailFen: 750, memberFen: 690, stockQtyMilli: 48000 },
  { barcode: '6901668001016', name: '奥利奥 原味夹心饼干', catKey: 'snack_biscuit', unitName: '盒', spec: '116g', purchaseFen: 560, retailFen: 890, memberFen: 820, stockQtyMilli: 40000 },
  { barcode: '6920459905127', name: '旺旺 仙贝', catKey: 'snack_puff', unitName: '袋', spec: '112g', purchaseFen: 450, retailFen: 700, stockQtyMilli: 45000 },
  { barcode: '6926265300112', name: '卫龙 大面筋辣条', catKey: 'snack_meat', unitName: '袋', spec: '106g', purchaseFen: 320, retailFen: 500, stockQtyMilli: 85000 },
  { barcode: '6921804700216', name: '洽洽 香瓜子', catKey: 'snack_nut', unitName: '袋', spec: '160g', purchaseFen: 620, retailFen: 950, memberFen: 880, stockQtyMilli: 55000 },
  { barcode: '6921804700889', name: '洽洽 每日坚果', catKey: 'snack_nut', unitName: '袋', spec: '25g', purchaseFen: 330, retailFen: 550, stockQtyMilli: 60000 },
  { barcode: '6914973604017', name: '德芙 丝滑牛奶巧克力', catKey: 'snack_candy', unitName: '盒', spec: '43g', purchaseFen: 590, retailFen: 890, stockQtyMilli: 42000 },
  { barcode: '6914973601122', name: '绿箭 薄荷无糖口香糖', catKey: 'snack_candy', unitName: '瓶', spec: '56g', purchaseFen: 680, retailFen: 1090, stockQtyMilli: 36000 },
  { barcode: '6932589100315', name: '三只松鼠 猪肉脯', catKey: 'snack_meat', unitName: '袋', spec: '100g', purchaseFen: 950, retailFen: 1490, memberFen: 1350, stockQtyMilli: 30000 },
  { barcode: '6920238011223', name: '无穷 盐焗鸡腿', catKey: 'snack_meat', unitName: '袋', spec: '40g', purchaseFen: 380, retailFen: 600, stockQtyMilli: 64000 },
  { barcode: '6902538005519', name: '好丽友 巧克力派', catKey: 'snack_biscuit', unitName: '盒', spec: '6枚204g', purchaseFen: 780, retailFen: 1190, stockQtyMilli: 35000 },

  // 方便速食 & 粮油调味 (10)
  { barcode: '6920152411011', name: '康师傅 红烧牛肉面桶装', catKey: 'food_instant', unitName: '桶', spec: '105g', purchaseFen: 330, retailFen: 500, stockQtyMilli: 90000 },
  { barcode: '6920152411080', name: '康师傅 老坛酸菜牛肉面', catKey: 'food_instant', unitName: '桶', spec: '120g', purchaseFen: 330, retailFen: 500, stockQtyMilli: 75000 },
  { barcode: '6925303710552', name: '统一 汤达人日式豚骨拉面', catKey: 'food_instant', unitName: '桶', spec: '83g', purchaseFen: 480, retailFen: 750, memberFen: 690, stockQtyMilli: 60000 },
  { barcode: '6900873011229', name: '双汇 王中王火腿肠', catKey: 'food_instant', unitName: '袋', spec: '8支240g', purchaseFen: 780, retailFen: 1150, stockQtyMilli: 50000 },
  { barcode: '6921294305012', name: '桃李 醇熟切片面包', catKey: 'food_bakery', unitName: '袋', spec: '400g', purchaseFen: 620, retailFen: 950, memberFen: 890, stockQtyMilli: 25000 },
  { barcode: '6921294305227', name: '达利园 法式软面包', catKey: 'food_bakery', unitName: '袋', spec: '360g', purchaseFen: 680, retailFen: 1050, stockQtyMilli: 30000 },
  { barcode: '6901073810018', name: '海天 金标生抽酱油', catKey: 'food_condiment', unitName: '瓶', spec: '500ml', purchaseFen: 650, retailFen: 990, stockQtyMilli: 36000 },
  { barcode: '6901073820154', name: '海天 上等蚝油', catKey: 'food_condiment', unitName: '瓶', spec: '700g', purchaseFen: 720, retailFen: 1090, stockQtyMilli: 28000 },
  { barcode: '6920174700889', name: '老干妈 风味豆豉油制辣椒', catKey: 'food_condiment', unitName: '瓶', spec: '280g', purchaseFen: 760, retailFen: 1150, stockQtyMilli: 32000 },
  { barcode: '6901236341582', name: '太太乐 鸡精调味料', catKey: 'food_condiment', unitName: '袋', spec: '200g', purchaseFen: 620, retailFen: 950, stockQtyMilli: 30000 },

  // 日用百货 (8)
  { barcode: '6903148188019', name: '维达 超韧抽纸3层', catKey: 'daily_paper', unitName: '包', spec: '130抽', purchaseFen: 250, retailFen: 450, memberFen: 390, stockQtyMilli: 100000 },
  { barcode: '6903148188057', name: '心相印 茶语手帕纸', catKey: 'daily_paper', unitName: '包', spec: '10小包', purchaseFen: 380, retailFen: 650, stockQtyMilli: 60000 },
  { barcode: '6901028055116', name: '黑人 超白牙膏', catKey: 'daily_clean', unitName: '盒', spec: '190g', purchaseFen: 980, retailFen: 1590, memberFen: 1450, stockQtyMilli: 24000 },
  { barcode: '6903148011225', name: '舒肤佳 纯白清香沐浴露', catKey: 'daily_clean', unitName: '瓶', spec: '400ml', purchaseFen: 1580, retailFen: 2390, stockQtyMilli: 18000 },
  { barcode: '6920178905012', name: '蓝月亮 深层洁净洗衣液', catKey: 'daily_clean', unitName: '瓶', spec: '1kg', purchaseFen: 1350, retailFen: 1990, memberFen: 1850, stockQtyMilli: 22000 },
  { barcode: '6902088001015', name: '南孚 聚能环5号碱性电池', catKey: 'daily_misc', unitName: '包', spec: '2粒装', purchaseFen: 350, retailFen: 550, stockQtyMilli: 80000 },
  { barcode: '6902088001022', name: '南孚 聚能环7号碱性电池', catKey: 'daily_misc', unitName: '包', spec: '2粒装', purchaseFen: 350, retailFen: 550, stockQtyMilli: 80000 },
  { barcode: '6931122300991', name: '妙洁 加厚背心垃圾袋', catKey: 'daily_misc', unitName: '袋', spec: '30只', purchaseFen: 420, retailFen: 750, stockQtyMilli: 45000 },

  // 生鲜称重 (4) - PLU 编码存为 5 位条码/商品编码，零售价为每千克分
  { barcode: '10001', name: '红富士苹果（称重）', catKey: 'fresh_fruit', unitName: '千克', spec: '散装称重', purchaseFen: 780, retailFen: 1196, memberFen: 1080, type: 'weighted', stockQtyMilli: 50000 },
  { barcode: '10002', name: '海南香蕉（称重）', catKey: 'fresh_fruit', unitName: '千克', spec: '散装称重', purchaseFen: 460, retailFen: 796, memberFen: 696, type: 'weighted', stockQtyMilli: 40000 },
  { barcode: '10003', name: '赣南脐橙（称重）', catKey: 'fresh_fruit', unitName: '千克', spec: '散装称重', purchaseFen: 650, retailFen: 996, type: 'weighted', stockQtyMilli: 45000 },
  { barcode: '10004', name: '散装什锦糖果（称重）', catKey: 'snack_candy', unitName: '千克', spec: '散装称重', purchaseFen: 1980, retailFen: 3180, memberFen: 2880, type: 'weighted', stockQtyMilli: 20000 },

  // 店内快捷鲜食/耗材 (2)
  { barcode: generateInternalBarcode(1, '20'), name: '大号环保购物袋', catKey: 'daily_misc', unitName: '个', spec: '加厚大号', purchaseFen: 15, retailFen: 50, stockQtyMilli: 500000 },
  { barcode: generateInternalBarcode(2, '20'), name: '招牌茶叶蛋', catKey: 'food_bakery', unitName: '个', spec: '现煮热食', purchaseFen: 95, retailFen: 200, stockQtyMilli: 60000 },
];

/**
 * 写入 50 个演示商品（48 常规/称重 + 1 整箱拆零装 + 1 组合礼盒装）与 10 个演示会员
 */
export function seedDemoData(ctx: DbContext, operatorId: number): DemoDataRegistry {
  return runInTransaction(
    ({ db }) => {
      const now = Date.now();
      const bizDate = new Date(now).toISOString().slice(0, 10);
      const registry: DemoDataRegistry = {
        categoryIds: [],
        brandIds: [],
        supplierIds: [],
        productIds: [],
        skuIds: [],
        memberIds: [],
        quickGroupIds: [],
      };

      // 1. 建立 2~3 级商品分类树
      const insertCat = (name: string, parentId: number | null, level: number, parentPath: string, sort: number): number => {
        const res = db
          .insert(schema.category)
          .values({
            parentId,
            name,
            level,
            path: '/',
            sort,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.category.id })
          .get();
        const fullPath = `${parentPath}${res.id}/`;
        db.update(schema.category)
          .set({ path: fullPath })
          .where(eq(schema.category.id, res.id))
          .run();
        registry.categoryIds.push(res.id);
        return res.id;
      };

      const catDrink = insertCat('酒水饮料', null, 1, '/', 10);
      const catSnack = insertCat('休闲零食', null, 1, '/', 20);
      const catFood = insertCat('速食粮油', null, 1, '/', 30);
      const catDaily = insertCat('日用百货', null, 1, '/', 40);
      const catFresh = insertCat('果蔬生鲜', null, 1, '/', 50);

      const subCats: Record<string, number> = {
        drink_carb: insertCat('碳酸功能饮料', catDrink, 2, `/${catDrink}/`, 11),
        drink_water: insertCat('包装饮用水', catDrink, 2, `/${catDrink}/`, 12),
        drink_tea: insertCat('茶饮果汁', catDrink, 2, `/${catDrink}/`, 13),
        drink_milk: insertCat('乳品牛奶', catDrink, 2, `/${catDrink}/`, 14),
        snack_puff: insertCat('膨化薯片', catSnack, 2, `/${catSnack}/`, 21),
        snack_biscuit: insertCat('饼干糕点', catSnack, 2, `/${catSnack}/`, 22),
        snack_candy: insertCat('糖果巧克力', catSnack, 2, `/${catSnack}/`, 23),
        snack_nut: insertCat('坚果炒货', catSnack, 2, `/${catSnack}/`, 24),
        snack_meat: insertCat('卤味肉脯辣条', catSnack, 2, `/${catSnack}/`, 25),
        food_instant: insertCat('方便速食', catFood, 2, `/${catFood}/`, 31),
        food_bakery: insertCat('烘焙鲜食', catFood, 2, `/${catFood}/`, 32),
        food_condiment: insertCat('调味粮油', catFood, 2, `/${catFood}/`, 33),
        daily_paper: insertCat('纸品湿巾', catDaily, 2, `/${catDaily}/`, 41),
        daily_clean: insertCat('个人洗护清洁', catDaily, 2, `/${catDaily}/`, 42),
        daily_misc: insertCat('家居杂百', catDaily, 2, `/${catDaily}/`, 43),
        fresh_fruit: insertCat('时令水果', catFresh, 2, `/${catFresh}/`, 51),
      };

      // 2. 单位映射
      const unitRows = db.select().from(schema.unit).all();
      const unitMap = new Map(unitRows.map((u) => [u.name, u.id]));

      // 3. 演示供应商
      const suppliersData = [
        { code: 'SUP001', name: '城东副食酒水批发行', contact: '张经理', phone: '13800138101' },
        { code: 'SUP002', name: '鲜农果蔬直供中心', contact: '李总', phone: '13800138102' },
        { code: 'SUP003', name: '日化百货联合供应链', contact: '王主管', phone: '13800138103' },
      ];
      for (const s of suppliersData) {
        const sr = db
          .insert(schema.supplier)
          .values({
            ...s,
            createdBy: operatorId,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.supplier.id })
          .get();
        registry.supplierIds.push(sr.id);
      }

      // 4. 插入 48 个常规/称重商品
      let seq = 1;
      let colaSkuId = 0;
      let laysSkuId = 0;
      let bagSkuId = 0;
      let eggSkuId = 0;

      for (const item of DEMO_PRODUCTS_RAW) {
        const prodCode = item.type === 'weighted' ? item.barcode : `P${String(seq).padStart(5, '0')}`;
        const pRes = db
          .insert(schema.product)
          .values({
            code: prodCode,
            name: item.name,
            shortName: item.name.slice(0, 14),
            pinyin: toPinyinInitials(item.name),
            categoryId: subCats[item.catKey] ?? catDrink,
            unitId: unitMap.get(item.unitName) ?? null,
            supplierId: registry.supplierIds[seq % registry.supplierIds.length] ?? null,
            productType: item.type ?? 'normal',
            specMode: 'single',
            allowDiscount: 1,
            earnPoints: 1,
            status: 1,
            createdBy: operatorId,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.product.id })
          .get();
        registry.productIds.push(pRes.id);

        const skuRes = db
          .insert(schema.productSku)
          .values({
            productId: pRes.id,
            skuCode: `${prodCode}-01`,
            specText: item.spec,
            retailPrice: item.retailFen,
            memberPrice: item.memberFen ?? null,
            refPurchasePrice: item.purchaseFen,
            minStock: 10000,
            isDefault: 1,
            status: 1,
            createdBy: operatorId,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.productSku.id })
          .get();
        registry.skuIds.push(skuRes.id);

        db.insert(schema.productBarcode)
          .values({
            barcode: item.barcode,
            skuId: skuRes.id,
            isPrimary: 1,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        // 期初库存快照 + 流水
        const initCostAmount = Math.round((item.purchaseFen * item.stockQtyMilli) / 1000);
        db.insert(schema.inventory)
          .values({
            skuId: skuRes.id,
            qty: item.stockQtyMilli,
            costAmount: initCostAmount,
            frozen: 0,
            lastInAt: now,
            updatedAt: now,
          })
          .run();

        db.insert(schema.inventoryLedger)
          .values({
            skuId: skuRes.id,
            bizType: 'init',
            bizId: 'DEMO_INIT',
            bizNo: 'INIT0001',
            qtyChange: item.stockQtyMilli,
            qtyAfter: item.stockQtyMilli,
            costChange: initCostAmount,
            costAmountAfter: initCostAmount,
            bizDate,
            operatorId,
            remark: '演示商品期初库存',
            createdAt: now,
          })
          .run();

        if (seq === 1) colaSkuId = skuRes.id;
        if (seq === 13) laysSkuId = skuRes.id;
        if (seq === 47) bagSkuId = skuRes.id;
        if (seq === 48) eggSkuId = skuRes.id;
        seq++;
      }

      // 5. 第 49 个演示商品：整箱拆零商品（可口可乐 500ml 整箱 24 瓶装，关联单瓶库存）
      const boxProd = db
        .insert(schema.product)
        .values({
          code: 'P00049',
          name: '可口可乐 整箱24瓶装',
          shortName: '可口可乐(箱)',
          pinyin: toPinyinInitials('可口可乐整箱'),
          categoryId: subCats['drink_carb'] ?? catDrink,
          unitId: unitMap.get('箱') ?? null,
          supplierId: registry.supplierIds[0] ?? null,
          productType: 'normal',
          specMode: 'single',
          createdBy: operatorId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.product.id })
        .get();
      registry.productIds.push(boxProd.id);

      const boxSku = db
        .insert(schema.productSku)
        .values({
          productId: boxProd.id,
          skuCode: 'P00049-01',
          specText: '500ml×24瓶',
          retailPrice: 7500, // 整箱 75 元
          memberPrice: 7200,
          refPurchasePrice: 5280,
          stockBaseSkuId: colaSkuId || null,
          stockRatio: 24, // 卖 1 箱扣 24 瓶基础库存
          isDefault: 1,
          status: 1,
          createdBy: operatorId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.productSku.id })
        .get();
      registry.skuIds.push(boxSku.id);
      db.insert(schema.productBarcode)
        .values({
          barcode: generateInternalBarcode(49, '20'),
          skuId: boxSku.id,
          isPrimary: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      // 6. 第 50 个演示商品：组合套餐商品（追剧快乐套餐 = 可乐×1 + 乐事原味薯片×1）
      const comboProd = db
        .insert(schema.product)
        .values({
          code: 'P00050',
          name: '追剧快乐组合装（可乐+薯片）',
          shortName: '追剧快乐套餐',
          pinyin: toPinyinInitials('追剧快乐组合装'),
          categoryId: subCats['snack_puff'] ?? catSnack,
          unitId: unitMap.get('份') ?? null,
          productType: 'combo',
          specMode: 'single',
          createdBy: operatorId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.product.id })
        .get();
      registry.productIds.push(comboProd.id);

      const comboSku = db
        .insert(schema.productSku)
        .values({
          productId: comboProd.id,
          skuCode: 'P00050-01',
          specText: '可乐500ml+乐事70g',
          retailPrice: 990, // 组合价 9.9 元（原价 3.5 + 7.5 = 11 元）
          refPurchasePrice: 700,
          isDefault: 1,
          status: 1,
          createdBy: operatorId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.productSku.id })
        .get();
      registry.skuIds.push(comboSku.id);
      db.insert(schema.productBarcode)
        .values({
          barcode: generateInternalBarcode(50, '20'),
          skuId: comboSku.id,
          isPrimary: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      if (colaSkuId && laysSkuId) {
        db.insert(schema.productComboItem)
          .values([
            { comboSkuId: comboSku.id, childSkuId: colaSkuId, qty: 1000, priceWeight: 350, sort: 1 },
            { comboSkuId: comboSku.id, childSkuId: laysSkuId, qty: 1000, priceWeight: 750, sort: 2 },
          ])
          .run();
      }

      // 7. 收银台快捷面板示例
      const qGroup = db
        .insert(schema.quickPanelGroup)
        .values({ name: '收银台常用/鲜食', color: '#1677ff', sort: 1, createdAt: now, updatedAt: now })
        .returning({ id: schema.quickPanelGroup.id })
        .get();
      registry.quickGroupIds.push(qGroup.id);

      if (bagSkuId && eggSkuId) {
        db.insert(schema.quickPanelItem)
          .values([
            { groupId: qGroup.id, itemType: 'sku', skuId: bagSkuId, label: '大号购物袋 ¥0.5', sort: 1, createdAt: now, updatedAt: now },
            { groupId: qGroup.id, itemType: 'sku', skuId: eggSkuId, label: '茶叶蛋 ¥2.0', sort: 2, createdAt: now, updatedAt: now },
            { groupId: qGroup.id, itemType: 'temp', skuId: null, label: '临时无码商品', sort: 3, createdAt: now, updatedAt: now },
          ])
          .run();
      }

      // 8. 插入 10 个演示会员
      const levels = db.select().from(schema.memberLevel).orderBy(schema.memberLevel.sort).all();
      const lv1 = levels[0]?.id ?? 1;
      const lv2 = levels[1]?.id ?? lv1;
      const lv3 = levels[2]?.id ?? lv1;

      const demoMembers = [
        { cardNo: 'VIP80001', phone: '13910018001', name: '陈建国', gender: 1, levelId: lv3, points: 1680, birthday: '1985-06-18' },
        { cardNo: 'VIP80002', phone: '13910018002', name: '林晓雯', gender: 2, levelId: lv3, points: 2350, birthday: '1992-12-04' },
        { cardNo: 'VIP80003', phone: '13910018003', name: '周志强', gender: 1, levelId: lv2, points: 520, birthday: '1988-03-15' },
        { cardNo: 'VIP80004', phone: '13910018004', name: '吴芳芳', gender: 2, levelId: lv2, points: 790, birthday: '1995-08-22' },
        { cardNo: 'VIP80005', phone: '13910018005', name: '郑浩然', gender: 1, levelId: lv2, points: 430, birthday: '1990-11-09' },
        { cardNo: 'VIP80006', phone: '13910018006', name: '孙雅婷', gender: 2, levelId: lv1, points: 120, birthday: '1998-04-30' },
        { cardNo: 'VIP80007', phone: '13910018007', name: '马超群', gender: 1, levelId: lv1, points: 85, birthday: '1983-09-12' },
        { cardNo: 'VIP80008', phone: '13910018008', name: '胡静怡', gender: 2, levelId: lv1, points: 210, birthday: '1994-01-25' },
        { cardNo: 'VIP80009', phone: '13910018009', name: '朱明轩', gender: 1, levelId: lv1, points: 50, birthday: '1999-07-07' },
        { cardNo: 'VIP80010', phone: '13910018010', name: '何淑珍', gender: 2, levelId: lv1, points: 310, birthday: '1976-10-19' },
      ];

      for (const m of demoMembers) {
        const mRes = db
          .insert(schema.member)
          .values({
            cardNo: m.cardNo,
            phone: m.phone,
            phoneLast4: m.phone.slice(-4),
            name: m.name,
            gender: m.gender,
            birthday: m.birthday,
            birthdayMd: m.birthday.slice(5),
            levelId: m.levelId,
            points: m.points,
            balancePrincipal: 0,
            balanceGift: 0,
            totalSpent: 0,
            totalOrders: 0,
            status: 1,
            createdBy: operatorId,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.member.id })
          .get();
        registry.memberIds.push(mRes.id);
      }

      // 8.5 预置 3 条演示促销活动模板（默认 paused 状态，方便店长在后台一键开启体验）与 3 张演示预制代金券
      registry.promotionIds = [];
      registry.couponIds = [];

      const demoPromos: Array<{
        name: string;
        type: string;
        priority: number;
        stackMode: string;
        timeRanges: string | null;
        rule: {
          thresholdAmount?: number | null;
          thresholdQty?: number | null;
          discountAmount?: number | null;
          discountBp?: number | null;
          specialPrice?: number | null;
          repeatable?: number;
        };
      }> = [
        {
          name: '全场满100元立减15元',
          type: 'full_reduce',
          priority: 100,
          stackMode: 'exclusive',
          timeRanges: null,
          rule: { thresholdAmount: 10000, discountAmount: 1500, repeatable: 0 },
        },
        {
          name: '精选好物第二件半价',
          type: 'nth_discount',
          priority: 80,
          stackMode: 'exclusive',
          timeRanges: null,
          rule: { thresholdQty: 2000, discountBp: 5000, repeatable: 1 },
        },
        {
          name: '晚间20:00后鲜食清货5折',
          type: 'item_discount',
          priority: 60,
          stackMode: 'exclusive',
          timeRanges: JSON.stringify([['20:00', '23:59']]),
          rule: { discountBp: 5000, repeatable: 0 },
        },
      ];

      for (const dp of demoPromos) {
        const pIns = db
          .insert(schema.promotion)
          .values({
            name: dp.name,
            type: dp.type,
            status: 'paused',
            priority: dp.priority,
            stackMode: dp.stackMode,
            targetType: 'all',
            weekdays: 127,
            timeRanges: dp.timeRanges,
            printName: dp.name,
            remark: '系统预置演示活动模板，可在后台一键开启生效',
            createdBy: operatorId,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.promotion.id })
          .get();
        registry.promotionIds.push(pIns.id);

        db.insert(schema.promotionRule)
          .values({
            promotionId: pIns.id,
            tier: 1,
            thresholdAmount: dp.rule.thresholdAmount ?? null,
            thresholdQty: dp.rule.thresholdQty ?? null,
            discountAmount: dp.rule.discountAmount ?? null,
            discountBp: dp.rule.discountBp ?? null,
            specialPrice: dp.rule.specialPrice ?? null,
            repeatable: dp.rule.repeatable ?? 0,
          })
          .run();

        db.insert(schema.promotionScope)
          .values({
            promotionId: pIns.id,
            scopeType: 'all',
          })
          .run();
      }

      const demoCoupons = [
        { code: 'DEMO10', faceAmount: 1000, minAmount: 5000 },
        { code: 'DEMO30', faceAmount: 3000, minAmount: 15000 },
        { code: 'VIP888', faceAmount: 800, minAmount: 0 },
      ];
      for (const dc of demoCoupons) {
        const cIns = db
          .insert(schema.coupon)
          .values({
            code: dc.code,
            faceAmount: dc.faceAmount,
            minAmount: dc.minAmount,
            status: 'unused',
            createdBy: operatorId,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.coupon.id })
          .get();
        registry.couponIds.push(cIns.id);
      }

      // 9. 记录演示数据 ID 清单，支持一键清理
      db.insert(schema.systemSetting)
        .values({
          key: DEMO_DATA_SETTING_KEY,
          scopeTerminalId: 0,
          value: JSON.stringify(registry),
          updatedBy: operatorId,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [schema.systemSetting.key, schema.systemSetting.scopeTerminalId],
          set: { value: JSON.stringify(registry), updatedBy: operatorId, updatedAt: now },
        })
        .run();

      return registry;
    },
    { ctx },
  );
}

/**
 * 一键清除演示数据（注意：inventory_ledger 受防删触发器保护，
 * 故对已产生库存台账的演示商品/会员采用软删除 + 停用下架 + 清空条码绑定，保证历史流水完整且前台不再检索到）
 */
export function clearDemoData(
  ctx: DbContext,
  operatorId: number,
): { removedProducts: number; removedMembers: number } {
  return runInTransaction(
    ({ db }) => {
      const row = db
        .select()
        .from(schema.systemSetting)
        .where(eq(schema.systemSetting.key, DEMO_DATA_SETTING_KEY))
        .get();
      if (!row) {
        return { removedProducts: 0, removedMembers: 0 };
      }
      const registry = JSON.parse(row.value) as DemoDataRegistry;
      const now = Date.now();

      if (registry.quickGroupIds.length > 0) {
        db.delete(schema.quickPanelGroup)
          .where(inArray(schema.quickPanelGroup.id, registry.quickGroupIds))
          .run();
      }
      if (registry.skuIds.length > 0) {
        db.delete(schema.productBarcode)
          .where(inArray(schema.productBarcode.skuId, registry.skuIds))
          .run();
        db.delete(schema.productComboItem)
          .where(inArray(schema.productComboItem.comboSkuId, registry.skuIds))
          .run();
        db.update(schema.productSku)
          .set({ status: 0, deletedAt: now, updatedAt: now })
          .where(inArray(schema.productSku.id, registry.skuIds))
          .run();
      }
      if (registry.productIds.length > 0) {
        db.update(schema.product)
          .set({ status: 0, deletedAt: now, updatedAt: now })
          .where(inArray(schema.product.id, registry.productIds))
          .run();
      }
      if (registry.memberIds.length > 0) {
        db.update(schema.member)
          .set({ status: 0, deletedAt: now, updatedAt: now })
          .where(inArray(schema.member.id, registry.memberIds))
          .run();
      }
      if (registry.categoryIds.length > 0) {
        db.update(schema.category)
          .set({ deletedAt: now, updatedAt: now })
          .where(inArray(schema.category.id, registry.categoryIds))
          .run();
      }
      if (registry.supplierIds.length > 0) {
        db.update(schema.supplier)
          .set({ status: 0, deletedAt: now, updatedAt: now })
          .where(inArray(schema.supplier.id, registry.supplierIds))
          .run();
      }
      if (registry.promotionIds && registry.promotionIds.length > 0) {
        db.update(schema.promotion)
          .set({ status: 'ended', updatedAt: now })
          .where(inArray(schema.promotion.id, registry.promotionIds))
          .run();
      }
      if (registry.couponIds && registry.couponIds.length > 0) {
        db.update(schema.coupon)
          .set({ status: 'void', updatedAt: now })
          .where(inArray(schema.coupon.id, registry.couponIds))
          .run();
      }

      db.delete(schema.systemSetting)
        .where(eq(schema.systemSetting.key, DEMO_DATA_SETTING_KEY))
        .run();

      db.insert(schema.operationLog)
        .values({
          action: 'system.demo.clear',
          module: 'system',
          targetType: 'demo_data',
          afterValue: JSON.stringify({
            removedProducts: registry.productIds.length,
            removedMembers: registry.memberIds.length,
          }),
          reason: '管理员执行一键清除演示数据',
          operatorId,
          createdAt: now,
        })
        .run();

      return {
        removedProducts: registry.productIds.length,
        removedMembers: registry.memberIds.length,
      };
    },
    { ctx },
  );
}
