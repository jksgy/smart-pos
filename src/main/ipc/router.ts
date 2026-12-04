/**
 * 安全 IPC 路由包装器：统一执行 Zod 参数校验、异常捕获、防删触发器识别与脱敏日志记录
 */

import { ipcMain, IpcMainInvokeEvent } from 'electron';
import { ZodType, ZodTypeDef } from 'zod';
import { AppError, IpcResult } from '@shared/errors';
import type { IpcChannel, IpcContractMap } from '@shared/ipc-contract';
import { logger } from '../utils/logger';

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

      const data = await handler(parsedPayload, event);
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
