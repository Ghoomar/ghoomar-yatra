import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveCallerAuth } from '@/lib/sops/auth';
import { calculateAllRecipes, resolveAllGroupWacs, CostCalculationResult, CostingStatus } from '@/lib/sops/costing';
import { getUnitDimension, normalizeUnit } from '@/lib/sops/costing/units';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveCallerAuth(request);

    if (!caller.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!caller.canViewRecipes) {
      return NextResponse.json({ error: 'Forbidden: Insufficient permissions' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const categoryFilter = searchParams.get('category');
    const statusFilter = searchParams.get('status') as CostingStatus | null;
    const searchTerm = searchParams.get('search')?.toLowerCase().trim();

    const admin = createAdminClient();

    // Recipe data and group WAC rates are independent reads; resolve them together.
    const [recipeRes, groupWacMap] = await Promise.all([
      admin
        .from('yatra_recipes')
        .select(`
          *,
          ingredients:yatra_recipe_ingredients!yatra_recipe_ingredients_recipe_id_fkey(
            *,
            ingredient_group:logical_ingredient_groups(id, name, name_hi, group_code, inventory_class, base_unit:units!logical_ingredient_groups_base_unit_id_fkey(symbol, symbol_hi, name, name_hi)),
            inventory_item:inventory_items(id, name, name_hi, item_code, unit:units!inventory_items_unit_id_fkey(symbol, symbol_hi, name, name_hi)),
            sub_recipe:yatra_recipes!yatra_recipe_ingredients_sub_recipe_id_fkey(id, name, name_hi, category, batch_yield_quantity, batch_yield_unit)
          )
        `)
        .order('name'),
      resolveAllGroupWacs(admin),
    ]);
    const { data: recipes, error: recErr } = recipeRes;

    if (recErr) throw recErr;

    // 2. Calculate multi-tier DAG costs from the current recipe and WAC snapshots.
    const calculationMap = calculateAllRecipes(recipes || [], groupWacMap);

    const isFull = searchParams.get('full') === 'true';

    // 3. Assemble and mask outputs based on permissions
    const assembled = (recipes || []).map((recipe) => {
      const calc = calculationMap.get(recipe.id) || ({
        recipe,
        totalBatchCost: null,
        costPerOutputUnit: null,
        output_unit: recipe.batch_yield_unit || null,
        costPerServing: null,
        serving_unit: recipe.portion_size_unit || null,
        servingsPerBatch: null,
        status: 'UNCOSTED',
        reasons: [],
        ingredientLineCosts: [],
      } as CostCalculationResult);

      if (isFull) {
        const sanitizedLineCosts = (calc.ingredientLineCosts || []).map((line) => {
          if (caller.hasCostAccess) return line;
          return {
            ...line,
            lineCost: null,
            unitRate: null,
          };
        });

        return {
          ...recipe,
          costing_status: calc.status,
          costing_reasons: calc.reasons,
          total_batch_cost: caller.hasCostAccess ? calc.totalBatchCost : null,
          batchCost: caller.hasCostAccess ? calc.totalBatchCost : null,
          cost_per_output_unit: caller.hasCostAccess ? calc.costPerOutputUnit : null,
          cost_per_serving: caller.hasCostAccess ? calc.costPerServing : null,
          servings_per_batch: calc.servingsPerBatch,
          ingredient_line_costs: sanitizedLineCosts,
        };
      }

      // Default: Lightweight summary projection for table list view (39 KB)
      return {
        id: recipe.id,
        name: recipe.name,
        name_hi: recipe.name_hi,
        category: recipe.category,
        batch_yield_quantity: recipe.batch_yield_quantity,
        batch_yield_unit: recipe.batch_yield_unit,
        portion_size_quantity: recipe.portion_size_quantity,
        portion_size_unit: recipe.portion_size_unit,
        costing_status: calc.status,
        costing_reasons: calc.reasons,
        total_batch_cost: caller.hasCostAccess ? calc.totalBatchCost : null,
        batchCost: caller.hasCostAccess ? calc.totalBatchCost : null,
        cost_per_output_unit: caller.hasCostAccess ? calc.costPerOutputUnit : null,
        cost_per_serving: caller.hasCostAccess ? calc.costPerServing : null,
        servings_per_batch: calc.servingsPerBatch,
        is_active: recipe.is_active,
      };
    });

    // 4. Apply optional filters
    const filtered = assembled.filter((r) => {
      if (categoryFilter && categoryFilter !== 'ALL' && r.category !== categoryFilter) {
        return false;
      }
      if (statusFilter && r.costing_status !== statusFilter) {
        return false;
      }
      if (searchTerm) {
        const nameMatch = r.name?.toLowerCase().includes(searchTerm);
        const nameHiMatch = r.name_hi?.toLowerCase().includes(searchTerm);
        if (!nameMatch && !nameHiMatch) return false;
      }
      return true;
    });

    return NextResponse.json({
      recipes: filtered,
      totalCount: assembled.length,
      filteredCount: filtered.length,
      hasCostAccess: caller.hasCostAccess,
    });
  } catch (err: any) {
    console.error('API GET /api/sops/recipes error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveCallerAuth(request);

    if (!caller.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!caller.canManageRecipes) {
      return NextResponse.json({ error: 'Forbidden: Insufficient permissions' }, { status: 403 });
    }

    const body = await request.json();
    const {
      name,
      name_hi,
      category,
      batch_yield_quantity,
      batch_yield_unit,
      portion_size_quantity,
      portion_size_unit,
      instructions,
      notes,
      ingredients,
    } = body;

    if (!name || !category) {
      return NextResponse.json({ error: 'Recipe name and category are required' }, { status: 400 });
    }

    const validCategories = ['PREPARATION', 'FINAL_DISH', 'COMBO_PORTION', 'BULK_CATERING'];
    if (!validCategories.includes(category)) {
      return NextResponse.json({ error: `Invalid category: ${category}` }, { status: 400 });
    }

    const admin = createAdminClient();

    // Helper to validate unit compatibility with active central master and engine
    const isValidUnit = async (u: string | null | undefined): Promise<boolean> => {
      if (!u) return true;
      const clean = u.trim();
      if (!clean) return true;
      if (getUnitDimension(clean) !== 'UNKNOWN') return true;
      const { data } = await admin
        .from('units')
        .select('id')
        .eq('symbol', clean)
        .eq('is_active', true)
        .maybeSingle();
      return Boolean(data);
    };

    if (batch_yield_unit && !(await isValidUnit(batch_yield_unit))) {
      return NextResponse.json({ error: `Invalid or unrecognized batch yield unit: '${batch_yield_unit}'` }, { status: 400 });
    }

    if (portion_size_unit && !(await isValidUnit(portion_size_unit))) {
      return NextResponse.json({ error: `Invalid or unrecognized portion size unit: '${portion_size_unit}'` }, { status: 400 });
    }

    if (Array.isArray(ingredients) && ingredients.length > 0) {
      for (let i = 0; i < ingredients.length; i++) {
        const ing = ingredients[i];
        if (!ing.unit || !(await isValidUnit(ing.unit))) {
          return NextResponse.json({ error: `Ingredient line ${i + 1} has an invalid or unrecognized unit: '${ing.unit || ''}'` }, { status: 400 });
        }
      }
    }

    // Insert recipe header
    const { data: recipe, error: insertErr } = await admin
      .from('yatra_recipes')
      .insert({
        name: name.trim(),
        name_hi: name_hi?.trim() || suggestHindiName(name.trim(), 'recipe').suggestion || null,
        category,
        batch_yield_quantity: batch_yield_quantity ? Number(batch_yield_quantity) : null,
        batch_yield_unit: batch_yield_unit?.trim() || null,
        portion_size_quantity: portion_size_quantity ? Number(portion_size_quantity) : null,
        portion_size_unit: portion_size_unit?.trim() || null,
        instructions: instructions || null,
        notes: notes || null,
        is_active: true,
      })
      .select()
      .single();

    if (insertErr) throw insertErr;

    // Insert recipe ingredients if provided
    if (Array.isArray(ingredients) && ingredients.length > 0) {
      const rows = ingredients.map((ing: any, idx: number) => ({
        recipe_id: recipe.id,
        ingredient_type: ing.ingredient_type,
        ingredient_group_id: ing.ingredient_type === 'RAW_MATERIAL' ? ing.ingredient_group_id : null,
        inventory_item_id: ing.ingredient_type === 'RAW_MATERIAL' ? ing.inventory_item_id || null : null,
        sub_recipe_id: ing.ingredient_type === 'PREPARATION' ? ing.sub_recipe_id : null,
        quantity: Number(ing.quantity),
        unit: ing.unit,
        sort_order: ing.sort_order ?? idx + 1,
        notes: ing.notes || null,
      }));

      const { error: ingErr } = await admin.from('yatra_recipe_ingredients').insert(rows);
      if (ingErr) throw ingErr;
    }

    return NextResponse.json({ success: true, recipe }, { status: 201 });
  } catch (err: any) {
    console.error('API POST /api/sops/recipes error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}
