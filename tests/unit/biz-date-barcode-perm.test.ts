import { describe, expect, it } from 'vitest';
import { AppError } from '@shared/errors';
import { ALLOWED_IPC_CHANNELS } from '@shared/ipc-contract';
import {
  calcEan13CheckDigit,
  generateInternalBarcode,
  isValidEan13,
  parseWeightedBarcode,
} from '@shared/barcode';
import { canApplyDiscount, hasPermission } from '@shared/permissions';
import {
  compactDate,
  computeBizDate,
  formatBizDocNo,
  formatDateTime,
  formatSalesOrderNo,
} from '@shared/utils/biz-date';
import {
  clearDemoDataSchema,
  createEmployeeSchema,
  loginInputSchema,
  setupInitSchema,
  updateBusinessSettingsSchema,
} from '@shared/validation/schemas';

describe('shared/utils/biz-date 跨天营业日与订单号生成', () => {
  it('营业日切换时间 02:00 时，凌晨 01:30 归入上一自然日，02:00 归入当日', () => {
    // 2026-12-04 01:30:00+08:00
    const tsBeforeCutoff = new Date('2026-12-04T01:30:00+08:00').getTime();
    // 2026-12-04 02:00:00+08:00
    const tsAtCutoff = new Date('2026-12-04T02:00:00+08:00').getTime();

    expect(computeBizDate(tsBeforeCutoff, '00:00')).toBe('2026-12-04');
    expect(computeBizDate(tsBeforeCutoff, '02:00')).toBe('2026-12-03');
    expect(computeBizDate(tsAtCutoff, '02:00')).toBe('2026-12-04');

    // 跨年边界：2027-01-01 00:45:00+08:00 在 02:00 切换下属于 2026-12-31
    const newYearEarly = new Date('2027-01-01T00:45:00+08:00').getTime();
    expect(computeBizDate(newYearEarly, '02:00')).toBe('2026-12-31');
    expect(formatDateTime(tsAtCutoff)).toBe('2026-12-04 02:00:00');
  });

  it('严格生成收银机 2位 + yyyyMMdd + 5位流水号标准订单号', () => {
    expect(formatSalesOrderNo('01', '2026-12-04', 23)).toBe('012026120400023');
    expect(formatBizDocNo('cg', '2026-12-04', 7)).toBe('CG202612040007');
    expect(compactDate('2026-12-04')).toBe('20261204');

    expect(() => formatSalesOrderNo('1', '2026-12-04', 1)).toThrow();
    expect(() => formatSalesOrderNo('01', '20261204', 1)).toThrow();
    expect(() => formatSalesOrderNo('01', '2026-12-04', 0)).toThrow();
  });
});

describe('shared/barcode EAN-13 校验位、店内码与电子秤称重条码解析', () => {
  it('EAN-13 校验位计算与验证正确', () => {
    expect(calcEan13CheckDigit('690193962125')).toBe('7');
    expect(isValidEan13('6901939621257')).toBe(true);
    expect(isValidEan13('6901939621250')).toBe(false);
    expect(isValidEan13('12345')).toBe(false);

    const internal = generateInternalBarcode(88, '20');
    expect(internal).toHaveLength(13);
    expect(internal.startsWith('20')).toBe(true);
    expect(isValidEan13(internal)).toBe(true);
  });

  it('解析 13 位金额秤条码、重量秤条码与 18 位双字段秤条码', () => {
    // 构造 13 位称重码：前缀 22 + PLU 10001 + 金额 01580 (¥15.80) + 校验位
    const body12 = '221000101580';
    const full13 = `${body12}${calcEan13CheckDigit(body12)}`;

    const parsedAmt = parseWeightedBarcode(full13);
    expect(parsedAmt).toEqual({
      prefix: '22',
      pluCode: '10001',
      amountFen: 1580,
      weightMilli: null,
    });

    const parsedWeight = parseWeightedBarcode(full13, {
      prefixes: ['22'],
      totalLength: 13,
      pluLength: 5,
      valueType: 'weight_g',
      valueLength: 5,
    });
    expect(parsedWeight?.weightMilli).toBe(1580);

    // 18 位条码：前缀 27 + PLU 10002 + 金额 00996 + 重量 01250 + 末尾校验位 0
    const parsed18 = parseWeightedBarcode('271000200996012500', {
      prefixes: ['27'],
      totalLength: 18,
      pluLength: 5,
      valueType: 'amount_fen',
      valueLength: 5,
    });
    expect(parsed18).toEqual({
      prefix: '27',
      pluCode: '10002',
      amountFen: 996,
      weightMilli: 1250,
    });

    // 普通可口可乐条码不应误识别为称重码
    expect(parseWeightedBarcode('6901939621257')).toBeNull();
  });
});

describe('shared/permissions RBAC 权限点与最大折扣幅度校验', () => {
  it('店主无条件拥有全部权限与任意折扣权限；普通角色严格受限', () => {
    const cashierPerms = ['pos.access', 'pos.checkout'] as const;
    expect(hasPermission(cashierPerms, 'pos.checkout', false)).toBe(true);
    expect(hasPermission(cashierPerms, 'pos.open_drawer', false)).toBe(false);
    expect(hasPermission(cashierPerms, 'pos.open_drawer', true)).toBe(true);

    // 收银员最大 9.5 折 (9500)：打 9.8 折 (9800) 允许，打 9.5 折允许，打 8.5 折 (8500) 拒绝
    expect(canApplyDiscount(9500, 9800, false)).toBe(true);
    expect(canApplyDiscount(9500, 9500, false)).toBe(true);
    expect(canApplyDiscount(9500, 8500, false)).toBe(false);
    expect(canApplyDiscount(9500, 0, true)).toBe(true);
    expect(canApplyDiscount(9500, -10, false)).toBe(false);
    expect(hasPermission(new Set(cashierPerms), 'pos.access', false)).toBe(true);
  });

  it('Zod 校验规则、白名单通道与 AppError 序列化正常', () => {
    expect(ALLOWED_IPC_CHANNELS.length).toBeGreaterThanOrEqual(20);
    const err = new AppError({ code: 'NOT_FOUND', message: '未找到', suggestion: '请重试' });
    expect(err.toPayload()).toEqual({
      code: 'NOT_FOUND',
      message: '未找到',
      suggestion: '请重试',
      authRequirement: undefined,
    });

    expect(
      setupInitSchema.safeParse({
        storeName: '测试店',
        adminPassword: '1234',
      }).success,
    ).toBe(true);
    expect(loginInputSchema.safeParse({ mode: 'card', cardCode: 'CARD1001' }).success).toBe(true);
    expect(
      createEmployeeSchema.safeParse({
        code: '1009',
        name: '王五',
        password: '1234',
        roleId: 1,
      }).success,
    ).toBe(true);
    expect(clearDemoDataSchema.safeParse({ confirmText: '错误文本' }).success).toBe(false);
    expect(
      updateBusinessSettingsSchema.safeParse({
        roundingMode: 'none',
        allowNegativeStock: true,
        mergeDuplicateScan: true,
        bizDayCutoff: '25:99',
        pointsPerFen: 100,
        pointsRedeemRate: 100,
        defaultPayMethod: 'cash',
        refundMaxDays: 7,
        autoLockMinutes: 15,
        requireAuthOnDeleteLine: false,
        suspendWarnMinutes: 120,
        posTheme: 'light',
        enableSound: true,
      }).success,
    ).toBe(false);

    expect(() => calcEan13CheckDigit('123')).toThrow();
    expect(() => generateInternalBarcode(1, 'ABC')).toThrow();
    expect(() => generateInternalBarcode(0, '20')).toThrow();
    expect(() => computeBizDate(Date.now(), '99:99')).toThrow();

    // 金额角模式条码解析
    const body12 = '281000100125';
    const full13 = `${body12}${calcEan13CheckDigit(body12)}`;
    const parsedJiao = parseWeightedBarcode(full13, {
      prefixes: ['28'],
      totalLength: 13,
      pluLength: 5,
      valueType: 'amount_jiao',
      valueLength: 5,
    });
    expect(parsedJiao?.amountFen).toBe(1250);
  });
});
