import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { getRequiredEnv } from './env.mjs';

const { Pool } = pg;

export function createPgPool() {
  return new Pool({
    connectionString: getRequiredEnv('DATABASE_URL'),
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 15000,
  });
}

export function createAdminSupabase() {
  return createClient(
    getRequiredEnv('NEXT_PUBLIC_SUPABASE_URL'),
    getRequiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    }
  );
}

export function createAnonSupabase() {
  return createClient(
    getRequiredEnv('NEXT_PUBLIC_SUPABASE_URL'),
    getRequiredEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'),
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    }
  );
}

/**
 * Dynamically resolves an active user from public.profiles JOIN public.roles JOIN auth.users.
 * Never hardcodes emails or UUIDs.
 */
export async function resolveActiveUserByRole(pool, roleNames) {
  const rolesList = Array.isArray(roleNames) ? roleNames : [roleNames];
  const result = await pool.query(
    `
    SELECT u.id::text AS id, u.email, r.name AS role_name
    FROM public.profiles p
    JOIN public.roles r ON r.id = p.role_id
    JOIN auth.users u ON u.id = p.id
    WHERE p.is_active = true
      AND r.name = ANY($1::text[])
      AND u.email IS NOT NULL
    ORDER BY array_position($1::text[], r.name), p.created_at ASC
    LIMIT 1
    `,
    [rolesList]
  );

  if (!result.rows || result.rows.length === 0) {
    throw new Error(`No active user found for roles: ${rolesList.join(', ')}`);
  }

  return {
    id: result.rows[0].id,
    email: result.rows[0].email,
    roleName: result.rows[0].role_name,
  };
}

/**
 * Mints genuine Supabase SSR Cookie headers + Bearer JWT for an email via generateLink + verifyOtp.
 */
export async function mintSessionForEmail(email) {
  const supabaseUrl = getRequiredEnv('NEXT_PUBLIC_SUPABASE_URL');
  const anonKey = getRequiredEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  const adminSupabase = createAdminSupabase();

  let verifyData = null;
  let cookiesMap = new Map();
  let lastErr = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const { data: linkData, error: linkErr } = await adminSupabase.auth.admin.generateLink({
      type: 'magiclink',
      email,
    });
    if (linkErr || !linkData?.properties?.hashed_token) {
      lastErr = new Error(`Failed to generate magiclink for ${email}: ${linkErr?.message || 'missing token'}`);
      continue;
    }

    cookiesMap = new Map();
    const ssrClient = createServerClient(supabaseUrl, anonKey, {
      cookies: {
        getAll() {
          return Array.from(cookiesMap.entries()).map(([name, value]) => ({ name, value }));
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            if (value === '') {
              cookiesMap.delete(name);
            } else {
              cookiesMap.set(name, value);
            }
          }
        },
      },
    });

    const { data, error: verifyErr } = await ssrClient.auth.verifyOtp({
      token_hash: linkData.properties.hashed_token,
      type: 'magiclink',
    });

    if (!verifyErr && data?.session?.access_token) {
      verifyData = data;
      lastErr = null;
      break;
    }
    lastErr = new Error(`Failed to verifyOtp for ${email}: ${verifyErr?.message || 'missing session'}`);
    await new Promise((r) => setTimeout(r, 200));
  }

  if (lastErr || !verifyData?.session?.access_token) {
    throw lastErr || new Error(`Failed to verifyOtp for ${email}: missing session`);
  }

  const cookies = Array.from(cookiesMap.entries()).map(([name, value]) => ({ name, value }));
  const cookieHeader = cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
  const accessToken = verifyData.session.access_token;

  return {
    userId: verifyData.session.user.id,
    email,
    accessToken,
    cookies,
    cookieHeader,
    authHeaders: {
      Cookie: cookieHeader,
      Authorization: `Bearer ${accessToken}`,
    },
  };
}

/**
 * Resolves an active Admin and an active non-Admin (Storekeeper / Cashier) and mints live sessions.
 */
export async function mintRoleSessions(pool) {
  const adminUser = await resolveActiveUserByRole(pool, ['Admin']);
  const nonAdminUser = await resolveActiveUserByRole(pool, ['Storekeeper', 'Cashier', 'Gate Staff']);

  const adminSession = await mintSessionForEmail(adminUser.email);
  const nonAdminSession = await mintSessionForEmail(nonAdminUser.email);

  return {
    admin: { ...adminUser, ...adminSession },
    nonAdmin: { ...nonAdminUser, ...nonAdminSession },
  };
}
