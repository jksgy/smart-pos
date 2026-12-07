import { describe, expect, it } from 'vitest';
import {
  aclasScaleParser,
  dahuaScaleParser,
  encodeVfdCustomerDisplay,
  getScaleProtocolParser,
  toledoScaleParser,
} from '@shared/hardware/scale-and-vfd';
import { buildTsplLabelBatchScript } from '@shared/hardware/tspl-encoder';
import {
  DEFAULT_CUSTOMER_DISPLAY_CONFIG,
  DEFAULT_LABEL_PRINTER_CONFIG,
  DEFAULT_SCALE_CONFIG,
  SCALE_PROTOCOL_LABELS,
} from '@shared/types/backup-hardware';
import {
  cleanNonBusinessLogsSchema,
  createManualBackupSchema,
  printTsplLabelsSchema,
  pushCustomerDisplayStateSchema,
  restoreBackupSchema,
  systemDataReinitSchema,
  updateBackupPolicySchema,
  updateCustomerDisplayConfigSchema,
  updateLabelPrinterConfigSchema,
  updateScaleConfigSchema,
  verifyBackupFileSchema,
} from '@shared/validation/backup-hardware-schemas';
import {
  decodeBackupPayload,
  encodeBackupPayload,
  isBackupBufferEncrypted,
} from '@main/services/backup-crypto';

function makeFakeSqliteBuffer(extraPayload = 'SMARTPOS_TEST_DB_CONTENT'): Buffer {
  const header = Buffer.from('SQLite format 3\0', 'ascii');
  const body = Buffer.alloc(256, 0x41);
  body.write(extraPayload, 0, 'utf-8');
  return Buffer.concat([header, body]);
}

describe('第 9 阶段单元测试：备份 AES-256-GCM 编解码、三大电子秤协议、串口 VFD 客显与 TSPL 标签指令', () => {
  describe('1. 备份压缩与 AES-256-GCM 认证加密编解码 (backup-crypto)', () => {
    it('支持原始 .db、Gzip .db.gz、加密 .db.enc 与压缩加密 .db.gz.enc 四种组合无损还原', () => {
      const rawDb = makeFakeSqliteBuffer('ORDER_COUNT_888');

      // 1) 纯原始 .db
      const rawEnc = encodeBackupPayload(rawDb, { compress: false, encrypt: false });
      expect(rawEnc.extension).toBe('.db');
      expect(isBackupBufferEncrypted(rawEnc.outputBuffer)).toBe(false);
      expect(decodeBackupPayload(rawEnc.outputBuffer).equals(rawDb)).toBe(true);

      // 2) Gzip .db.gz
      const gzEnc = encodeBackupPayload(rawDb, { compress: true, encrypt: false });
      expect(gzEnc.extension).toBe('.db.gz');
      expect(gzEnc.outputBuffer.length).toBeLessThan(rawDb.length);
      expect(isBackupBufferEncrypted(gzEnc.outputBuffer)).toBe(false);
      expect(decodeBackupPayload(gzEnc.outputBuffer).equals(rawDb)).toBe(true);

      // 3) 不压缩仅 AES-256 加密 .db.enc
      const aesOnly = encodeBackupPayload(rawDb, {
        compress: false,
        encrypt: true,
        password: 'PosSecret!2026',
      });
      expect(aesOnly.extension).toBe('.db.enc');
      expect(isBackupBufferEncrypted(aesOnly.outputBuffer)).toBe(true);
      expect(decodeBackupPayload(aesOnly.outputBuffer, 'PosSecret!2026').equals(rawDb)).toBe(true);

      // 4) Gzip + AES-256-GCM .db.gz.enc
      const fullEnc = encodeBackupPayload(rawDb, {
        compress: true,
        encrypt: true,
        password: 'PosSecret!2026',
      });
      expect(fullEnc.extension).toBe('.db.gz.enc');
      expect(fullEnc.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(isBackupBufferEncrypted(fullEnc.outputBuffer)).toBe(true);
      expect(decodeBackupPayload(fullEnc.outputBuffer, 'PosSecret!2026').equals(rawDb)).toBe(true);
    });

    it('拦截空密码加密、缺密码解密、错误密码、篡改字节与非 SQLite 非法文件', () => {
      const rawDb = makeFakeSqliteBuffer();
      expect(() =>
        encodeBackupPayload(rawDb, { compress: true, encrypt: true, password: '   ' }),
      ).toThrow(/加密密码/);

      const encrypted = encodeBackupPayload(rawDb, {
        compress: true,
        encrypt: true,
        password: 'CorrectPassword123',
      });

      expect(() => decodeBackupPayload(encrypted.outputBuffer, '')).toThrow(/密码保护/);
      expect(() => decodeBackupPayload(encrypted.outputBuffer, 'WrongPassword')).toThrow(
        /密码不正确/,
      );

      // 篡改密文任意 1 字节 -> GCM AuthTag 必须立刻报警拒绝
      const tampered = Buffer.from(encrypted.outputBuffer);
      tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
      expect(() => decodeBackupPayload(tampered, 'CorrectPassword123')).toThrow(/密码不正确|损坏/);

      // 过短文件与非 SQLite 文件
      expect(() => decodeBackupPayload(Buffer.from('short'))).toThrow(/长度异常/);
      expect(() => decodeBackupPayload(Buffer.alloc(160, 0x31))).toThrow(/不是有效的/);
    });
  });

  describe('2. 三大主流商超串口电子秤协议解析器 (Dahua / Aclas / Mettler Toledo)', () => {
    it('大华电子秤协议 (dahua)：稳定/波动/克单位/四位小数进位/超载与模拟帧往返', () => {
      expect(SCALE_PROTOCOL_LABELS.dahua).toContain('大华');
      const parser = getScaleProtocolParser('dahua');
      expect(parser).toBe(dahuaScaleParser);

      const st = parser.parseFrame('ST,GS,+  1.250kg\r\n');
      expect(st).toEqual({
        ok: true,
        weightMilli: 1250,
        tareMilli: 0,
        stable: true,
        overweight: false,
      });

      const us = parser.parseFrame('US,NT,+  0.6856kg\r\n');
      expect(us.ok).toBe(true);
      expect(us.weightMilli).toBe(686); // 第4位小数6进位
      expect(us.stable).toBe(false);

      const grams = parser.parseFrame('\x02+850g\x03');
      expect(grams.ok).toBe(true);
      expect(grams.weightMilli).toBe(850);

      const ol = parser.parseFrame('OL,GS,+  0.000kg\r\n');
      expect(ol.ok).toBe(true);
      expect(ol.overweight).toBe(true);

      expect(parser.parseFrame('   ').ok).toBe(false);
      expect(parser.parseFrame('INVALID_FRAME').ok).toBe(false);

      // 模拟帧往返
      const simStable = parser.buildSimulatedFrame(2375, true);
      expect(parser.parseFrame(simStable)).toMatchObject({
        ok: true,
        weightMilli: 2375,
        stable: true,
      });
      const simUnstable = parser.buildSimulatedFrame(450, false);
      expect(parser.parseFrame(simUnstable)).toMatchObject({
        ok: true,
        weightMilli: 450,
        stable: false,
      });
    });

    it('顶尖电子秤协议 (aclas)：稳定 S / 不稳定 U / 超载 F / 克报文与模拟帧往返', () => {
      const parser = getScaleProtocolParser('aclas');
      expect(parser).toBe(aclasScaleParser);

      expect(parser.parseFrame('S +01.500 kg\r\n')).toMatchObject({
        ok: true,
        weightMilli: 1500,
        stable: true,
        overweight: false,
      });
      expect(parser.parseFrame('U +00.320 kg\r\n')).toMatchObject({
        ok: true,
        weightMilli: 320,
        stable: false,
      });
      expect(parser.parseFrame('W:+1080.6g\r\n')).toMatchObject({
        ok: true,
        weightMilli: 1081,
        stable: true,
      });
      expect(parser.parseFrame('F +00.000 kg\r\n')).toMatchObject({
        ok: true,
        overweight: true,
      });
      expect(parser.parseFrame('').ok).toBe(false);
      expect(parser.parseFrame('NO_NUMBER_HERE').ok).toBe(false);

      const sim = parser.buildSimulatedFrame(3005, true);
      expect(parser.parseFrame(sim)).toMatchObject({ ok: true, weightMilli: 3005, stable: true });
      const simU = parser.buildSimulatedFrame(-100, false);
      expect(parser.parseFrame(simU)).toMatchObject({ ok: true, weightMilli: 0, stable: false });
    });

    it('梅特勒-托利多 MT-SICS 协议 (toledo)：稳定 S S / 动态 S D / 超载 S + 与模拟帧往返', () => {
      const parser = getScaleProtocolParser('toledo');
      expect(parser).toBe(toledoScaleParser);

      expect(parser.parseFrame('S S     2.460 kg\r\n')).toMatchObject({
        ok: true,
        weightMilli: 2460,
        stable: true,
      });
      expect(parser.parseFrame('S D     0.935 kg\r\n')).toMatchObject({
        ok: true,
        weightMilli: 935,
        stable: false,
      });
      expect(parser.parseFrame('S +              \r\n')).toMatchObject({
        ok: true,
        overweight: true,
      });
      expect(parser.parseFrame('').ok).toBe(false);
      expect(parser.parseFrame('S I').ok).toBe(false);

      const simS = parser.buildSimulatedFrame(1888, true);
      expect(parser.parseFrame(simS)).toMatchObject({ ok: true, weightMilli: 1888, stable: true });
      const simD = parser.buildSimulatedFrame(777, false);
      expect(parser.parseFrame(simD)).toMatchObject({ ok: true, weightMilli: 777, stable: false });
    });
  });

  describe('3. 串口 VFD 8 位数码客显 ESC/POS 指令编码器', () => {
    it('生成正确的清屏、状态指示灯及 8 位截断金额指令字节流', () => {
      const clearCmd = encodeVfdCustomerDisplay('clear', 0);
      expect(Array.from(clearCmd.rawBytes)).toEqual([0x0c, 0x1b, 0x73, 0x30]);
      expect(clearCmd.digitsText).toBe('0.00');

      const totalCmd = encodeVfdCustomerDisplay('total', 12850);
      expect(totalCmd.digitsText).toBe('128.50');
      // 0x0c (CLR), 0x1b 0x73 0x32 (total), 0x1b 0x51 0x41 ('128.50'), 0x0d (CR)
      expect(totalCmd.rawBytes[0]).toBe(0x0c);
      expect(totalCmd.rawBytes[3]).toBe(0x32);
      expect(totalCmd.rawBytes[totalCmd.rawBytes.length - 1]).toBe(0x0d);

      const changeCmd = encodeVfdCustomerDisplay('change', 123456789);
      expect(changeCmd.digitsText.length).toBe(8);
      expect(encodeVfdCustomerDisplay('price', 500).rawBytes[3]).toBe(0x31);
      expect(encodeVfdCustomerDisplay('collect', 2000).rawBytes[3]).toBe(0x33);
    });
  });

  describe('4. TSPL / TSPL2 热敏条码标签指令生成与 Zod Schema 校验', () => {
    it('支持 40x30 / 50x30 / 60x40 多规格价签、特殊引号转义与打印张数累加', () => {
      const parsedInput = printTsplLabelsSchema.parse({
        size: '60x40',
        storeName: '好邻居"旗舰店"\n',
        showStoreName: true,
        showSpec: true,
        showUnit: true,
        showOrigin: true,
        showMemberPrice: true,
        showBarcode: true,
        items: [
          {
            name: '有机红富士苹果"特级"',
            specText: '500g/份',
            unitName: '份',
            origin: '山东烟台',
            barcode: '6901234567890',
            retailPriceFen: 1580,
            memberPriceFen: 1390,
            copies: 3,
          },
          {
            name: '散装小商品无码',
            retailPriceFen: 200,
            memberPriceFen: null,
            copies: 2,
          },
        ],
      });

      const res = buildTsplLabelBatchScript(parsedInput, DEFAULT_LABEL_PRINTER_CONFIG);
      expect(res.totalLabelsCount).toBe(5);
      expect(res.tsplText).toContain('SIZE 60 mm,40 mm');
      expect(res.tsplText).toContain('GAP 2 mm,0 mm');
      expect(res.tsplText).toContain('好邻居\'旗舰店\' · 零售价签');
      expect(res.tsplText).toContain('售价 RMB 15.80');
      expect(res.tsplText).toContain('会员:13.90');
      expect(res.tsplText).toContain('产地:山东烟台');
      expect(res.tsplText).toContain('BARCODE 16,');
      expect(res.tsplText).toContain('"6901234567890"');
      expect(res.tsplText).toContain('PRINT 1,3');
      expect(res.tsplText).toContain('PRINT 1,2');

      const smallRes = buildTsplLabelBatchScript(
        printTsplLabelsSchema.parse({
          size: '40x30',
          items: [{ name: '矿泉水', barcode: '690001', retailPriceFen: 200, memberPriceFen: 180 }],
        }),
        { density: 10, speed: 3, gapMm: 2 },
      );
      expect(smallRes.tsplText).toContain('SIZE 40 mm,30 mm');
      expect(smallRes.totalLabelsCount).toBe(1);

      const midRes = buildTsplLabelBatchScript(
        printTsplLabelsSchema.parse({
          size: '50x30',
          showStoreName: false,
          items: [{ name: '苏打饼干', barcode: '690002', retailPriceFen: 990 }],
        }),
        { density: 8, speed: 4, gapMm: 2 },
      );
      expect(midRes.tsplText).toContain('SIZE 50 mm,30 mm');
    });

    it('校验第 9 阶段全部 Zod 输入 Schema 默认值与边界规则', () => {
      expect(
        updateBackupPolicySchema.parse({
          primaryDir: 'D:\\SmartPOS_Backups',
          dailyAutoTime: '23:30',
        }).retainCount,
      ).toBe(30);
      expect(() =>
        updateBackupPolicySchema.parse({ primaryDir: 'D:\\Backups', dailyAutoTime: '25:99' }),
      ).toThrow();

      expect(createManualBackupSchema.parse({})).toEqual({});
      expect(restoreBackupSchema.parse({ backupId: 1 })).toEqual({ backupId: 1 });
      expect(verifyBackupFileSchema.parse({ filePath: 'D:\\a.db.gz.enc' }).filePath).toBe(
        'D:\\a.db.gz.enc',
      );
      expect(cleanNonBusinessLogsSchema.parse({}).keepDays).toBe(30);
      expect(
        systemDataReinitSchema.parse({ adminPassword: '123', confirmPhrase: '确认清空' })
          .confirmPhrase,
      ).toBe('确认清空');

      expect(
        updateCustomerDisplayConfigSchema.parse(DEFAULT_CUSTOMER_DISPLAY_CONFIG).vfdBaudRate,
      ).toBe(2400);
      expect(pushCustomerDisplayStateSchema.parse({ mode: 'idle' }).payableAmountFen).toBe(0);
      expect(updateScaleConfigSchema.parse(DEFAULT_SCALE_CONFIG).protocol).toBe('dahua');
      expect(updateLabelPrinterConfigSchema.parse(DEFAULT_LABEL_PRINTER_CONFIG).port).toBe(9100);
    });
  });
});
