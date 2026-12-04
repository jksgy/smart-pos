/**
 * 全局 USB 扫码枪（HID 键盘模拟）识别 Hook
 *
 * 原理（见需求第 5.1 & 第 7.3 节）：
 * 扫码枪模拟键盘连续高速敲击字符并以 Enter 结尾（相邻字符间隔通常 5~25ms），
 * 当输入框未聚焦时，通过判定连续字符间隔 <= maxIntervalMs (默认 35ms) 且长度 >= 4，自动捕获条码！
 */

import { useEffect, useRef } from 'react';

interface UseBarcodeScannerOptions {
  enabled: boolean;
  onScan: (barcode: string) => void;
  maxIntervalMs?: number;
  minLength?: number;
}

export function useBarcodeScanner({
  enabled,
  onScan,
  maxIntervalMs = 35,
  minLength = 4,
}: UseBarcodeScannerOptions): void {
  const bufferRef = useRef<string>('');
  const lastKeyTimeRef = useRef<number>(0);

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent): void => {
      // 如果当前焦点已经在 input / textarea 内，交由输入框自身的 onPressEnter 处理，防止重复触发
      const activeTag = (document.activeElement?.tagName ?? '').toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea') {
        return;
      }

      const now = performance.now();
      const gap = now - lastKeyTimeRef.current;

      if (e.key === 'Enter') {
        if (bufferRef.current.length >= minLength && gap <= maxIntervalMs * 2.5) {
          e.preventDefault();
          const code = bufferRef.current;
          bufferRef.current = '';
          onScan(code);
          return;
        }
        bufferRef.current = '';
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (gap > maxIntervalMs) {
          bufferRef.current = e.key;
        } else {
          bufferRef.current += e.key;
        }
        lastKeyTimeRef.current = now;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, onScan, maxIntervalMs, minLength]);
}
