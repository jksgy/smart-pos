/**
 * 安全 IPC 路由包装器：统一执行 Zod 参数校验、异常捕获、防删触发器识别与脱敏日志记录
 */

import { ipcMain, IpcMainInvokeEvent } from 'electron';
import { ZodType, ZodTypeDef } from 'zod';
import { AppError, IpcResult } from '@shared/errors';
import type { IpcChannel, IpcContractMap } from '@shared/ipc-contract';
import { lanClusterManager } from '../lan/lan-cluster-service';
import { logger } from '../utils/logger';

/** 主机端成功后需通过 WebSocket 向在线副机广播刷新快照的变更通道集合 */
const HOST_BROADCAST_CHANNELS = new Set<string>([
  'setting:updateStore',
  'setting:updateBusiness',
  'employee:create',
  'employee:update',
  'employee:resetPassword',
  'role:save',
  'role:delete',
  'category:save',
  'category:delete',
  'brand:save',
  'brand:delete',
  'unit:save',
  'unit:delete',
  'supplier:save',
  'supplier:delete',
  'product:save',
  'product:delete',
  'product:batchPrice',
  'product:batchCategory',
  'product:batchStatus',
  'product:commitImport',
  'pos:quickCreateProduct',
  'pos:quickCreateMember',
  'refund:submitWithOrder',
  'refund:submitWithoutOrder',
  'purchase:approve',
  'stocktake:approve',
  'stockAdjust:approve',
  'member:save',
  'member:saveLevel',
  'member:deleteLevel',
  'member:recharge',
  'member:refundRecharge',
  'member:adjustPoints',
  'member:importExcel',
  'credit:saveAccount',
  'credit:repayAccount',
  'promotion:save',
  'promotion:updateStatus',
  'promotion:duplicate',
  'promotion:delete',
  'coupon:create',
  'coupon:void',
]);

/** 未获主机授权后台管理权限的副机禁止直接执行的后台写操作（防止双主数据分裂） */
const CLIENT_RESTRICTED_ADMIN_MUTATIONS = new Set<string>([
  'setting:updateStore',
  'setting:updateBusiness',
  'employee:create',
  'employee:update',
  'employee:resetPassword',
  'role:save',
  'role:delete',
  'category:save',
  'category:delete',
  'brand:save',
  'brand:delete',
  'unit:save',
  'unit:delete',
  'supplier:save',
  'supplier:delete',
  'product:save',
  'product:delete',
  'product:batchPrice',
  'product:batchCategory',
  'product:batchStatus',
  'product:commitImport',
  'purchase:save',
  'purchase:approve',
  'stocktake:create',
  'stocktake:approve',
  'stockAdjust:save',
  'stockAdjust:approve',
  'member:saveLevel',
  'member:deleteLevel',
  'promotion:save',
  'promotion:updateStatus',
  'promotion:delete',
  'coupon:create',
  'coupon:void',
  'system:reinitData',
]);

export function registerIpc<K extends IpcChannel>(
  channel: K,
  schema: ZodType<IpcContractMap[K]['req'], ZodTypeDef, unknown> | null,
  handler: (
    payload: IpcContractMap[K]['req'],
    event: IpcMainInvokeEvent,
  ) => Promise<IpcContractMap[K]['res']> | IpcContractMap[K]['res'],
): void {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, rawPayload): Promise<IpcResult<IpcContractMap[K]['res']>> => {
    try {
      let parsedPayload = rawPayload as IpcContractMap[K]['req'];
      if (schema) {
        const result = schema.safeParse(rawPayload ?? {});
        if (!result.success) {
          const firstIssue = result.error.issues[0];
          return {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: firstIssue?.message ?? '提交的数据格式有误',
              suggestion: '请检查表单红框或必填项后重新提交。',
            },
          };
        }
        parsedPayload = result.data;
      }

      // 局域网副机后台权限守卫（见需求第 5.10 节：后台管理功能只能在主机或有权限的副机上使用）
      if (CLIENT_RESTRICTED_ADMIN_MUTATIONS.has(channel)) {
        const lanStatus = lanClusterManager.getRuntimeStatus(true);
        if (lanStatus.mode === 'client' && !lanStatus.hostAllowClientAdmin) {
          return {
            ok: false,
            error: {
              code: 'PERMISSION_DENIED',
              message: '当前收银机处于【局域网副机模式】，后台主数据仅允许在主机（或经主机开启副机后台权限后）修改',
              suggestion: '请前往收银主机修改商品/库存/促销设置，或在主机「局域网多机协同」中开启“允许副机访问后台管理”。',
            },
          };
        }
      }

      const data = await handler(parsedPayload, event);

      if (HOST_BROADCAST_CHANNELS.has(channel)) {
        lanClusterManager.notifyLocalBusinessCommitted(channel);
      }

      return { ok: true, data };
    } catch (err) {
      if (err instanceof AppError) {
        return { ok: false, error: err.toPayload() };
      }

      const errMsg = err instanceof Error ? err.message : String(err);
      if (errMsg.includes('DATA_DELETE_FORBIDDEN')) {
        logger.warn(`[IPC:${channel}] 拦截非法物理删除请求: ${errMsg}`);
        return {
          ok: false,
          error: {
            code: 'DATA_DELETE_FORBIDDEN',
            message: '系统安全保护：历史单据与流水禁止物理删除',
            suggestion: '如需冲正数据，请使用退货单、冲红或库存调整单。',
          },
        };
      }

      logger.error(`[IPC:${channel}] 未预期异常:`, err);
      return {
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: '系统处理请求时遇到问题',
          suggestion: '请稍后重试；若问题持续出现，可在「系统设置 -> 关于」查看运行日志定位原因。',
        },
      };
    }
  });
}
