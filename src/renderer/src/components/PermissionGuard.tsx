/**
 * 按钮与区块级 RBAC 权限控制组件
 */

import React from 'react';
import { hasPermission, PermissionCode } from '@shared/permissions';
import { useAppStore } from '../stores/app-store';

interface PermissionGuardProps {
  permission: PermissionCode;
  fallback?: React.ReactNode;
  children: React.ReactNode;
}

export const PermissionGuard: React.FC<PermissionGuardProps> = ({
  permission,
  fallback = null,
  children,
}) => {
  const session = useAppStore((s) => s.session);
  if (!session) return <>{fallback}</>;
  const allowed = hasPermission(session.permissions, permission, session.isOwner);
  return allowed ? <>{children}</> : <>{fallback}</>;
};

export function useHasPermission(permission: PermissionCode): boolean {
  const session = useAppStore((s) => s.session);
  if (!session) return false;
  return hasPermission(session.permissions, permission, session.isOwner);
}
