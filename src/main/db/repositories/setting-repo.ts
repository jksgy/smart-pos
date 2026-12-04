/**
 * 系统配置键值表 Repository（读取和持久化业务参数、打印机配置、快捷键、演示数据标记）
 */

import { and, eq } from 'drizzle-orm';
import {
  BusinessSettings,
  DEFAULT_BUSINESS_SETTINGS,
  DEFAULT_HOTKEY_SETTINGS,
  DEFAULT_PRINTER_CONFIG,
  HotkeySettings,
  PrinterConfig,
} from '@shared/types/domain';
import type { DrizzleDb } from '../client';
import { DEMO_DATA_SETTING_KEY } from '../seed';
import * as schema from '../schema';

const KEY_BUSINESS = 'setting.business';
const KEY_PRINTER = 'setting.printer';
const KEY_HOTKEYS = 'setting.hotkeys';

export class SettingRepository {
  constructor(private readonly db: DrizzleDb) {}

  getJson<T>(key: string, fallback: T, scopeTerminalId = 0): T {
    const row = this.db
      .select()
      .from(schema.systemSetting)
      .where(
        and(
          eq(schema.systemSetting.key, key),
          eq(schema.systemSetting.scopeTerminalId, scopeTerminalId),
        ),
      )
      .get();
    if (!row) return fallback;
    try {
      const parsed = JSON.parse(row.value) as Partial<T>;
      if (typeof fallback === 'object' && fallback !== null && !Array.isArray(fallback)) {
        return { ...fallback, ...parsed };
      }
      return parsed as T;
    } catch {
      return fallback;
    }
  }

  setJson<T>(key: string, value: T, updatedBy?: number, scopeTerminalId = 0): T {
    const now = Date.now();
    const jsonStr = JSON.stringify(value);
    this.db
      .insert(schema.systemSetting)
      .values({
        key,
        scopeTerminalId,
        value: jsonStr,
        updatedBy: updatedBy ?? null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [schema.systemSetting.key, schema.systemSetting.scopeTerminalId],
        set: {
          value: jsonStr,
          updatedBy: updatedBy ?? null,
          updatedAt: now,
        },
      })
      .run();
    return value;
  }

  getBusinessSettings(): BusinessSettings {
    return this.getJson<BusinessSettings>(KEY_BUSINESS, DEFAULT_BUSINESS_SETTINGS, 0);
  }

  saveBusinessSettings(settings: BusinessSettings, updatedBy?: number): BusinessSettings {
    return this.setJson(KEY_BUSINESS, settings, updatedBy, 0);
  }

  getPrinterConfig(terminalId = 0): PrinterConfig {
    return this.getJson<PrinterConfig>(KEY_PRINTER, DEFAULT_PRINTER_CONFIG, terminalId);
  }

  savePrinterConfig(config: PrinterConfig, updatedBy?: number, terminalId = 0): PrinterConfig {
    return this.setJson(KEY_PRINTER, config, updatedBy, terminalId);
  }

  getHotkeys(terminalId = 0): HotkeySettings {
    return this.getJson<HotkeySettings>(KEY_HOTKEYS, DEFAULT_HOTKEY_SETTINGS, terminalId);
  }

  saveHotkeys(hotkeys: HotkeySettings, updatedBy?: number, terminalId = 0): HotkeySettings {
    return this.setJson(KEY_HOTKEYS, hotkeys, updatedBy, terminalId);
  }

  hasDemoData(): boolean {
    const row = this.db
      .select()
      .from(schema.systemSetting)
      .where(eq(schema.systemSetting.key, DEMO_DATA_SETTING_KEY))
      .get();
    return Boolean(row);
  }
}
