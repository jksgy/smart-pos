import type { PosBridgeApi } from '@shared/ipc-contract';

declare global {
  interface Window {
    posApi: PosBridgeApi;
  }
}
