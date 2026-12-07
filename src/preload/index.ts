/**
 * Preload 安全桥（隔离上下文，仅暴露 ALLOWED_IPC_CHANNELS 白名单通道）
 */

import { contextBridge, ipcRenderer } from 'electron';
import {
  ALLOWED_IPC_CHANNELS,
  IpcChannel,
  IpcContractMap,
  PosBridgeApi,
} from '@shared/ipc-contract';
import type { IpcResult } from '@shared/errors';
import type { CustomerDisplayStateDTO } from '@shared/types/backup-hardware';

const channelSet = new Set<string>(ALLOWED_IPC_CHANNELS);

const posApi: PosBridgeApi = {
  async invoke<K extends IpcChannel>(
    channel: K,
    ...args: IpcContractMap[K]['req'] extends void ? [] : [payload: IpcContractMap[K]['req']]
  ): Promise<IpcResult<IpcContractMap[K]['res']>> {
    if (!channelSet.has(channel)) {
      return {
        ok: false,
        error: {
          code: 'PERMISSION_DENIED',
          message: `禁止调用未授权的通信接口: ${String(channel)}`,
        },
      };
    }
    return ipcRenderer.invoke(channel, args[0]) as Promise<IpcResult<IpcContractMap[K]['res']>>;
  },
  onCustomerDisplayUpdate(callback: (state: CustomerDisplayStateDTO) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, state: CustomerDisplayStateDTO): void => {
      callback(state);
    };
    ipcRenderer.on('event:customerDisplayUpdate', handler);
    return () => {
      ipcRenderer.removeListener('event:customerDisplayUpdate', handler);
    };
  },
};

contextBridge.exposeInMainWorld('posApi', posApi);
