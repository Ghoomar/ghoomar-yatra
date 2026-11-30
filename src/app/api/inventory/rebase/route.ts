import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function POST(request: NextRequest) {
  const user = await resolveFinanceCallerAuth(request);
  if (!user) return NextResponse.json({}, {status:401});
  if (!user.isAdmin && !user.permissionCodes.includes('inventory.stock')) return NextResponse.json({}, {status:403});
  const input = await request.json();
  const {data,error} = await createAdminClient().rpc('rebase_inventory_item', {
    p_item: input.item_id,p_old:input.old_unit,p_fields:input.fields,p_factor:input.factor,
    p_confirmed:input.confirmed===true,p_actor:user.user.id,p_stock:input.stock,
  });
  return NextResponse.json(error ? {error:error.message} : {item:data}, {status:error ? 409 : 200});
}
