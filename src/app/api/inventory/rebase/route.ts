import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { formatProperNoun } from '@/lib/text/title-case';

export async function POST(request: NextRequest) {
  const user = await resolveFinanceCallerAuth(request);
  if (!user) return NextResponse.json({}, {status:401});
  if (!user.isAdmin && !user.permissionCodes.includes('inventory.stock')) return NextResponse.json({}, {status:403});
  const input = await request.json();
  const admin = createAdminClient();
  const { data: existingItem } = await admin
    .from('inventory_items')
    .select('inventory_class')
    .eq('id', input.item_id)
    .maybeSingle();
  if (
    (existingItem?.inventory_class === 'Physical Asset' || input.fields?.inventory_class === 'Physical Asset') &&
    !user.isAdmin
  ) {
    return NextResponse.json({ error: 'Forbidden: Only Admin users can edit Physical Assets.' }, { status: 403 });
  }
  const normalizedFields = input.fields
    ? {
        ...input.fields,
        ...(typeof input.fields.name === 'string' ? { name: formatProperNoun(input.fields.name) } : {}),
        ...(typeof input.fields.brand_name === 'string' && input.fields.brand_name.trim()
          ? { brand_name: formatProperNoun(input.fields.brand_name) }
          : {}),
      }
    : input.fields;
  const {data,error} = await createAdminClient().rpc('rebase_inventory_item', {
    p_item: input.item_id,p_old:input.old_unit,p_fields:normalizedFields,p_factor:input.factor,
    p_confirmed:input.confirmed===true,p_actor:user.user.id,p_stock:input.stock,
  });
  return NextResponse.json(error ? {error:error.message} : {item:data}, {status:error ? 409 : 200});
}
