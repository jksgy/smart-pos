/**
 * 会话空闲自动锁屏与全局锁屏快捷键（默认 Ctrl+L）Hook
 * 遵循需求第 9 节：默认 15 分钟无操作自动锁屏
 */

import { useEffect, useRef } from 'react';
import { invokeIpc } from '../api/ipc-client';
import { useAppStore } from '../stores/app-store';

function matchHotkeyEvent(e: KeyboardEvent, hotkey: string): boolean {
  const parts = hotkey
    .toLowerCase()
    .split('+')
    .map((p) => p.trim());
  const needCtrl = parts.includes('ctrl');
  const needAlt = parts.includes('alt');
  const needShift = parts.includes('shift');
  const mainKey = parts.find((p) => p !== 'ctrl' && p !== 'alt' && p !== 'shift') ?? '';

  if (e.ctrlKey !== needCtrl || e.altKey !== needAlt || e.shiftKey !== needShift) {
    return false;
  }
  return e.key.toLowerCase() === mainKey;
}

export function useAutoLock(): void {
  const session = useAppStore((s) => s.session);
  const autoLockMinutes = useAppStore((s) => s.businessSettings.autoLockMinutes);
  const lockHotkey = useAppStore((s) => s.hotkeys.lockScreen);
  const setLocked = useAppStore((s) => s.setLocked);
  const lastActivityRef = useRef<number>(0);

  useEffect(() => {
    if (!session || session.locked) return;

    lastActivityRef.current = Date.now();
    const updateActivity = (): void => {
      lastActivityRef.current = Date.now();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      updateActivity();
      if (matchHotkeyEvent(e, lockHotkey)) {
        e.preventDefault();
        invokeIpc('auth:lock').then((res) => {
          if (res.ok) setLocked(true);
        });
      }
    };

    window.addEventListener('mousemove', updateActivity, { passive: true });
    window.addEventListener('mousedown', updateActivity, { passive: true });
    window.addEventListener('touchstart', updateActivity, { passive: true });
    window.addEventListener('keydown', onKeyDown);

    let timer: ReturnType<typeof setInterval> | null = null;
    if (autoLockMinutes > 0) {
      const timeoutMs = autoLockMinutes * 60 * 1000;
      timer = setInterval(() => {
        if (Date.now() - lastActivityRef.current >= timeoutMs) {
          invokeIpc('auth:lock').then((res) => {
            if (res.ok) setLocked(true);
          });
        }
      }, 10000);
    }

    return () => {
      window.removeEventListener('mousemove', updateActivity);
      window.removeEventListener('mousedown', updateActivity);
      window.removeEventListener('touchstart', updateActivity);
      window.removeEventListener('keydown', onKeyDown);
      if (timer) clearInterval(timer);
    };
  }, [session, autoLockMinutes, lockHotkey, setLocked]);
}
