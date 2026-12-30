import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

export type AdminCallerCheck =
  | { authorized: false; status: 401 | 403; error: string }
  | { authorized: true; caller: any; adminClient: ReturnType<typeof createAdminClient> };

export async function verifyAdminCaller(request: Request): Promise<AdminCallerCheck> {
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : undefined;

  let user: any = null;

  const testUserId =
    process.env.NODE_ENV !== 'production' && process.env.ENABLE_TEST_AUTH_OVERRIDE === 'true'
      ? request.headers.get('x-test-user-id')
      : null;

  if (testUserId) {
    user = { id: testUserId };
  } else {
    try {
      const serverSupabase = await createServerSupabaseClient();
      const { data: authData, error: authErr } = await serverSupabase.auth.getUser(bearerToken);
      if (!authErr && authData?.user) user = authData.user;
    } catch {
      // Fallback
    }
    if (!user && bearerToken) {
      try {
        const admin = createAdminClient();
        const { data: authData } = await admin.auth.getUser(bearerToken);
        if (authData?.user) user = authData.user;
      } catch {
        // Fallback
      }
    }
  }

  if (!user) {
    return { authorized: false, status: 401, error: 'Authentication required. Please log in.' };
  }

  const adminClient = createAdminClient();
  const { data: profile, error: profErr } = await adminClient
    .from('profiles')
    .select('*, role:roles(id, name)')
    .eq('id', user.id)
    .maybeSingle();

  if (profErr || !profile || !profile.is_active) {
    return { authorized: false, status: 403, error: 'Access denied. Account is inactive or unverified.' };
  }

  const { data: permCheck } = await adminClient
    .from('role_permissions')
    .select('permissions(code)')
    .eq('role_id', profile.role_id);

  const isAdmin =
    profile.role?.name === 'Admin' ||
    Boolean(permCheck?.some((rp: any) => rp.permissions?.code === 'admin.manage'));

  if (!isAdmin) {
    return { authorized: false, status: 403, error: 'Access denied. Admin privilege required.' };
  }

  return { authorized: true, caller: profile, adminClient };
}

export async function writeAdminAuditLog(
  adminClient: ReturnType<typeof createAdminClient>,
  params: {
    userId: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    oldValues?: any;
    newValues?: any;
  }
) {
  await adminClient.from('audit_logs').insert({
    user_id: params.userId,
    action: params.action,
    entity_type: params.entityType,
    entity_id: params.entityId || null,
    old_values: params.oldValues ?? null,
    new_values: params.newValues ?? null,
  });
}
