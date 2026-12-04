/**
 * 前端 IPC 安全调用客户端与通俗中文错误展示辅助函数
 */

import { notification } from 'antd';
import type { AppErrorPayload, IpcResult } from '@shared/errors';
import type { IpcChannel, IpcContractMap } from '@shared/ipc-contract';

export async function invokeIpc<K extends IpcChannel>(
  channel: K,
  ...args: IpcContractMap[K]['req'] extends void ? [] : [payload: IpcContractMap[K]['req']]
): Promise<IpcResult<IpcContractMap[K]['res']>> {
  return window.posApi.invoke(channel, ...args);
}

/** 展示包含“发生了什么 + 该怎么办”的通俗中文错误提示 */
export function showAppError(error: AppErrorPayload): void {
  notification.error({
    message: error.message,
    description: error.suggestion,
    placement: 'topRight',
    duration: 4.5,
  });
}
