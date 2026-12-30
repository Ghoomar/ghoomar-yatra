import { NextRequest } from 'next/server';
import { resolveFinanceCallerAuth, type FinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';

export interface CashDeskAuth extends FinanceCallerAuth {
  isGmOrAdmin: boolean;
  canViewCashDesk: boolean;
  canWriteCashDesk: boolean;
}

export function isGmOrAdminRole(roleName: string | null | undefined): boolean {
  return roleName === 'Admin' || roleName === 'General Manager' || roleName === 'Owner';
}

export async function resolveCashDeskAuth(request: Request | NextRequest): Promise<CashDeskAuth | null> {
  const base = await resolveFinanceCallerAuth(request);
  if (!base) return null;

  const isGmOrAdmin = isGmOrAdminRole(base.roleName);
  const canViewCashDesk =
    isGmOrAdmin ||
    base.roleName === 'Cashier' ||
    base.roleName === 'Accountant' ||
    hasPermission(base.roleName, base.permissionCodes, 'operations.daily') ||
    hasPermission(base.roleName, base.permissionCodes, 'finance.sales') ||
    hasPermission(base.roleName, base.permissionCodes, 'finance.expenses');

  const canWriteCashDesk =
    isGmOrAdmin ||
    base.roleName === 'Cashier' ||
    hasPermission(base.roleName, base.permissionCodes, 'operations.daily');

  return {
    ...base,
    isGmOrAdmin,
    canViewCashDesk,
    canWriteCashDesk,
  };
}
