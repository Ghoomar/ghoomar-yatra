'use client';

import React, { Suspense, useState, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { createClient } from '@/lib/supabase/client';
import { getTodayBusinessDate } from '@/lib/utils';
import { logAuditAction } from '@/lib/audit-logger';
import { Shirt, Plus, RefreshCw, CheckCircle, AlertCircle, ShieldCheck, RotateCcw } from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';

function getEmployeeRoleName(emp: any, locale: 'en' | 'hi'): string {
  if (!emp) return locale === 'hi' ? 'स्टाफ' : 'Staff';
  const roleObj = Array.isArray(emp.role) ? emp.role[0] : emp.role;
  if (roleObj) return getLocalizedMasterName(roleObj, locale) || roleObj.name || (locale === 'hi' ? 'स्टाफ' : 'Staff');
  return emp.designation || (locale === 'hi' ? 'स्टाफ' : 'Staff');
}

export default function UniformsPage() {
  return (
    <Suspense fallback={null}>
      <UniformsPageContent />
    </Suspense>
  );
}

function UniformsPageContent() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();
  const [businessDate] = useState(getTodayBusinessDate());
  const [uniforms, setUniforms] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [issues, setIssues] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showIssueModal, setShowIssueModal] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const actionParam = searchParams.get('action');
  useEffect(() => {
    if (actionParam === 'issue' && !loading) {
      setShowIssueModal(true);
      const params = new URLSearchParams(window.location.search);
      params.delete('action');
      const qs = params.toString();
      router.replace(qs ? `/uniforms?${qs}` : '/uniforms', { scroll: false });
    }
  }, [actionParam, loading, router]);

  useModalKeyboard(showIssueModal, () => {
    if (!saving) setShowIssueModal(false);
  });

  // Issue Form State
  const [selectedEmpId, setSelectedEmpId] = useState('');
  const [selectedUniformId, setSelectedUniformId] = useState('');
  const [issueQty, setIssueQty] = useState<number>(1);
  const [issueNotes, setIssueNotes] = useState('');

  const loadData = async () => {
    setLoading(true);
    try {
      // 1. Authoritative Uniform Items from inventory_items
      const { data: uData, error: uError } = await supabase
        .from('inventory_items')
        .select('*, unit:units!inventory_items_unit_id_fkey(symbol, symbol_hi), category:inventory_categories(name, name_hi)')
        .eq('inventory_class', 'Uniform')
        .order('name');

      // 2. Active Employees
      const { data: empData, error: eError } = await supabase
        .from('employees')
        .select('id, name, employee_code, role:employee_roles(name, name_hi)')
        .eq('employment_status', 'Active')
        .order('name');

      // 3. Uniform Issues
      const { data: issData, error: issError } = await supabase
        .from('employee_uniform_issues')
        .select(`
          id, business_date, created_at, notes,
          employee:employees(name, employee_code, role:employee_roles(name, name_hi)),
          items:employee_uniform_issue_items(
            id, quantity, status, item_id, uniform_item_id, returned_at,
            item:inventory_items!employee_uniform_issue_items_item_id_fkey(name, name_hi, item_code)
          )
        `)
        .order('created_at', { ascending: false });

      if (uError) throw uError;
      if (eError) throw eError;
      if (issError) throw issError;

      // Calculate issued quantities per inventory item
      const issuedCounts: Record<string, number> = {};
      (issData || []).forEach((issue: any) => {
        (issue.items || []).forEach((item: any) => {
          if (item.status === 'Issued') {
            const targetId = item.item_id || item.uniform_item_id;
            if (targetId) {
              issuedCounts[targetId] = (issuedCounts[targetId] || 0) + Number(item.quantity || 0);
            }
          }
        });
      });

      const processedUniforms = (uData || []).map((u) => ({
        ...u,
        issued_count: issuedCounts[u.id] || 0,
      }));

      setUniforms(processedUniforms);
      setEmployees(empData || []);
      setIssues(issData || []);
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: err.message || t('operations.uniforms.loadError') });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleIssueUniform = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmpId || !selectedUniformId || issueQty <= 0) return;

    const targetUni = uniforms.find((u) => u.id === selectedUniformId);
    if (!targetUni || Number(targetUni.current_stock) < issueQty) {
      setMessage({
        type: 'error',
        text: t('operations.uniforms.insufficientStock', { stock: targetUni?.current_stock || 0 }),
      });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      // Restrict new uniform issues to active locations and resolve the
      // Central Store fallback by stable code instead of its display name.
      const { data: activeLocations, error: locationsErr } = await supabase
        .from('inventory_locations')
        .select('id, code')
        .eq('is_active', true);
      if (locationsErr) throw locationsErr;

      const activeLocationIds = (activeLocations || []).map((location: any) => location.id);
      if (activeLocationIds.length === 0) {
        setMessage({ type: 'error', text: t('operations.uniforms.sourceLocationUnavailable') });
        return;
      }

      const { data: locationStocks, error: locStockErr } = await supabase
        .from('item_location_stocks')
        .select('location_id, quantity')
        .eq('item_id', selectedUniformId)
        .in('location_id', activeLocationIds)
        .gt('quantity', 0)
        .order('quantity', { ascending: false });
      if (locStockErr) throw locStockErr;

      const activeLocationStock = locationStocks || [];
      const sourceStock = activeLocationStock.find((row: any) => Number(row.quantity) >= issueQty);
      if (!sourceStock) {
        setMessage({ type: 'error', text: t('operations.uniforms.sourceLocationInsufficient') });
        return;
      }
      const sourceLocId = sourceStock.location_id;

      // 1. Create issue header
      const { data: header, error: hErr } = await supabase
        .from('employee_uniform_issues')
        .insert({
          employee_id: selectedEmpId,
          business_date: businessDate,
          notes: issueNotes || 'Uniform kit issue',
        })
        .select()
        .single();

      if (hErr) throw hErr;

      // 2. Create issue item linked to authoritative inventory_items
      const { error: itemErr } = await supabase.from('employee_uniform_issue_items').insert({
        issue_id: header.id,
        item_id: selectedUniformId,
        quantity: issueQty,
        status: 'Issued',
      });
      if (itemErr) throw itemErr;

      // 4. Record atomic inventory transaction
      const unitCost = Number(targetUni.current_weighted_average_cost || 0);
      const { error: txErr } = await supabase.rpc('execute_inventory_transaction', {
        p_item_id: selectedUniformId,
        p_movement_type: 'issue',
        p_quantity: issueQty,
        p_source_location_id: sourceLocId || null,
        p_destination_location_id: null,
        p_unit_cost: unitCost,
        p_purpose: 'Uniform Issue to Staff',
        p_notes: `Issued to staff member: ${selectedEmpId}. ${issueNotes || ''}`.trim(),
        p_business_date: businessDate,
      });
      if (txErr) throw txErr;

      // 5. Central Audit Log
      const remainingStock = Math.max(0, Number(targetUni.current_stock || 0) - issueQty);
      await logAuditAction({
        action: 'CREATE',
        entity: 'Uniform Issue',
        entityId: header.id,
        details: {
          employee_id: selectedEmpId,
          item_id: selectedUniformId,
          quantity: issueQty,
          remaining_stock: remainingStock,
        },
      });

      setMessage({ type: 'success', text: t('operations.uniforms.issueSuccess', { qty: issueQty }) });
      setShowIssueModal(false);
      setIssueQty(1);
      setIssueNotes('');
      loadData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || t('operations.uniforms.issueError') });
    } finally {
      setSaving(false);
    }
  };

  const handleReturnUniform = async (issueItemId: string, uniformItemId: string, qty: number) => {
    if (!confirm(t('operations.uniforms.confirmReturn', { qty }))) return;
    setSaving(true);
    try {
      // 1. Update issue item status
      const { error: updErr } = await supabase
        .from('employee_uniform_issue_items')
        .update({
          status: 'Returned',
          returned_at: new Date().toISOString(),
        })
        .eq('id', issueItemId);
      if (updErr) throw updErr;

      // 2. Get destination location (Central Store)
      const { data: defLoc } = await supabase
        .from('inventory_locations')
        .select('id')
        .eq('code', 'STORE')
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();

      const targetUni = uniforms.find((u) => u.id === uniformItemId);
      const unitCost = Number(targetUni?.current_weighted_average_cost || 0);

      // 3. Authoritative atomic inventory transaction
      const { error: txErr } = await supabase.rpc('execute_inventory_transaction', {
        p_item_id: uniformItemId,
        p_movement_type: 'return',
        p_quantity: qty,
        p_source_location_id: null,
        p_destination_location_id: defLoc?.id || null,
        p_unit_cost: unitCost,
        p_purpose: 'Uniform Return by Staff',
        p_notes: `Returned item from issue item ${issueItemId}`,
        p_business_date: businessDate,
      });
      if (txErr) throw txErr;

      await logAuditAction({
        action: 'UPDATE',
        entity: 'Uniform Return',
        entityId: issueItemId,
        details: { uniform_item_id: uniformItemId, returned_qty: qty },
      });

      setMessage({ type: 'success', text: t('operations.uniforms.returnSuccess', { qty }) });
      loadData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || t('operations.uniforms.returnError') });
    } finally {
      setSaving(false);
    }
  };

  const totalAvailable = uniforms.reduce((s, u) => s + (Number(u.current_stock) || 0), 0);
  const totalIssued = uniforms.reduce((s, u) => s + (Number(u.issued_count) || 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <Shirt className="h-6 w-6 text-amber-600" />
            {t('operations.uniforms.title')}
          </h1>
          <p className="text-sm text-stone-500">
            {t('operations.uniforms.subtitle')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="primary" size="sm" onClick={() => setShowIssueModal(true)} className="gap-1.5 bg-amber-600 hover:bg-amber-700 text-white">
            <Plus className="h-4 w-4" /> {t('operations.uniforms.issueUniformAction')}
          </Button>
          <Button variant="outline" size="sm" onClick={loadData}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {message && (
        <div
          className={`p-3 rounded-lg text-xs font-medium flex items-center gap-2 ${
            message.type === 'success' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-red-50 text-red-800 border border-red-200'
          }`}
        >
          {message.type === 'success' ? <CheckCircle className="h-4 w-4 text-emerald-600" /> : <AlertCircle className="h-4 w-4 text-red-600" />}
          {message.text}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{t('operations.uniforms.availableStore')}</CardDescription>
            <div className="text-2xl font-bold text-stone-900 mt-1">{totalAvailable} {t('operations.uniforms.pieces')}</div>
          </CardHeader>
          <CardContent className="pt-0 text-[11px] text-stone-500">
            {t('operations.uniforms.availableStoreDesc')}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{t('operations.uniforms.currentlyIssued')}</CardDescription>
            <div className="text-2xl font-bold text-amber-600 mt-1">{totalIssued} {t('operations.uniforms.pieces')}</div>
          </CardHeader>
          <CardContent className="pt-0 text-[11px] text-stone-500">
            {t('operations.uniforms.currentlyIssuedDesc')}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{t('operations.uniforms.clearancePolicy')}</CardDescription>
            <div className="text-base font-semibold text-stone-800 mt-1 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-600" /> {t('operations.uniforms.clearanceMandatory')}
            </div>
          </CardHeader>
          <CardContent className="pt-0 text-[11px] text-stone-500">
            {t('operations.uniforms.clearancePolicyDesc')}
          </CardContent>
        </Card>
      </div>

      {/* Uniform Stock Table */}
      <Card>
        <CardHeader>
          <CardTitle>{t('operations.uniforms.stockMasterTitle')}</CardTitle>
          <CardDescription>{t('operations.uniforms.stockMasterDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="pt-0">
          {loading ? (
            <div className="py-12 text-center text-stone-400 text-xs flex items-center justify-center gap-2">
              <RefreshCw className="h-4 w-4 animate-spin text-amber-600" /> {t('operations.uniforms.loadingStock')}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                    <th className="py-2.5 px-3">{t('operations.uniforms.skuCol')}</th>
                    <th className="py-2.5 px-3">{t('operations.uniforms.itemCol')}</th>
                    <th className="py-2.5 px-3">{t('operations.uniforms.categoryCol')}</th>
                    <th className="py-2.5 px-3 text-right">{t('operations.uniforms.storeCol')}</th>
                    <th className="py-2.5 px-3 text-right">{t('operations.uniforms.issuedCol')}</th>
                    <th className="py-2.5 px-3 text-center">{t('operations.uniforms.statusCol')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {uniforms.map((u) => (
                    <tr key={u.id} className="hover:bg-stone-50/80">
                      <td className="py-3 px-3 font-mono font-bold text-amber-700">{u.item_code}</td>
                      <td className="py-3 px-3 font-semibold text-stone-900">{getLocalizedMasterName(u, locale)}</td>
                      <td className="py-3 px-3 text-stone-500">{getLocalizedMasterName(u.category, locale) || t('operations.uniforms.itemCol')}</td>
                      <td className="py-3 px-3 text-right font-bold text-emerald-700 text-sm">
                        {Number(u.current_stock || 0)} {getLocalizedMasterSymbol(u.unit, locale) || t('operations.uniforms.pcs')}
                      </td>
                      <td className="py-3 px-3 text-right font-bold text-amber-700 text-sm">
                        {u.issued_count} {t('operations.uniforms.pcs')}
                      </td>
                      <td className="py-3 px-3 text-center">
                        {Number(u.current_stock || 0) <= 5 ? (
                          <Badge variant="warning">{t('operations.uniforms.lowStore')}</Badge>
                        ) : (
                          <Badge variant="success">{t('operations.uniforms.adequate')}</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                  {uniforms.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-stone-400">
                        {t('operations.uniforms.noUniformsFound')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Uniform Issues History */}
      <Card>
        <CardHeader>
          <CardTitle>{t('operations.uniforms.ledgerTitle')}</CardTitle>
          <CardDescription>{t('operations.uniforms.ledgerDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                  <th className="py-2.5 px-3">{t('operations.uniforms.dateCol')}</th>
                  <th className="py-2.5 px-3">{t('operations.uniforms.employeeCol')}</th>
                  <th className="py-2.5 px-3">{t('operations.uniforms.itemsIssuedCol')}</th>
                  <th className="py-2.5 px-3">{t('operations.uniforms.notesCol')}</th>
                  <th className="py-2.5 px-3 text-right">{t('operations.uniforms.actionsCol')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {issues.map((iss) => (
                  <tr key={iss.id} className="hover:bg-stone-50/80">
                    <td className="py-3 px-3 font-mono text-stone-600 whitespace-nowrap">{iss.business_date}</td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-stone-900">{iss.employee?.name || t('operations.uniforms.unknownStaff')}</div>
                      <div className="text-[11px] text-stone-400 font-mono">
                        {iss.employee?.employee_code} • {getEmployeeRoleName(iss.employee, locale)}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="space-y-1">
                        {(iss.items || []).map((item: any) => {
                          const itemName = (item.item ? getLocalizedMasterName(item.item, locale) : null) || t('operations.uniforms.uniformItemFallback');
                          const itemCode = item.item?.item_code || '';
                          const isIssued = item.status === 'Issued';
                          const targetUniformId = item.item_id || item.uniform_item_id;

                          return (
                            <div key={item.id} className="flex items-center gap-2">
                              <span className="font-medium text-stone-800">
                                {item.quantity}× {itemName} {itemCode && `(${itemCode})`}
                              </span>
                              <Badge variant={isIssued ? 'warning' : 'outline'} className="text-[10px] py-0">
                                {isIssued ? (locale === 'hi' ? 'जारी' : 'Issued') : (locale === 'hi' ? 'वापस' : 'Returned')}
                              </Badge>
                              {isIssued && targetUniformId && (
                                <button
                                  onClick={() => handleReturnUniform(item.id, targetUniformId, item.quantity)}
                                  disabled={saving}
                                  className="text-[10px] text-amber-700 hover:text-amber-900 flex items-center gap-0.5 underline ml-1"
                                >
                                  <RotateCcw className="h-3 w-3" /> {t('operations.uniforms.markReturnedAction')}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-stone-500 max-w-xs truncate">{iss.notes || '—'}</td>
                    <td className="py-3 px-3 text-right text-stone-400 font-mono text-[11px]">
                      {new Date(iss.created_at).toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-GB')}
                    </td>
                  </tr>
                ))}
                {issues.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-stone-400">
                      {t('operations.uniforms.noIssuesFound')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Modal */}
      {showIssueModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl text-xs">
            <div className="flex items-center justify-between border-b pb-3">
              <h2 className="text-base font-bold text-stone-900">{t('operations.uniforms.modalTitle')}</h2>
              <button onClick={() => setShowIssueModal(false)} className="text-stone-400 hover:text-stone-700 text-lg">✕</button>
            </div>

            <form onSubmit={handleIssueUniform} className="space-y-3">
              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('operations.uniforms.employeeLabel')} <span className="text-red-500">*</span></label>
                <SearchableSelect
                  value={selectedEmpId}
                  onChange={(val) => setSelectedEmpId(String(val || ''))}
                  required
                  placeholder={t('operations.uniforms.selectStaffPlaceholder')}
                  aria-label={t('operations.uniforms.employeeLabel')}
                  options={employees.map((e) => ({
                    value: e.id,
                    label: getLocalizedMasterName(e, locale),
                    name_hi: e.name_hi,
                    subLabel: `${e.employee_code} · ${getEmployeeRoleName(e, locale)}`,
                    employee_code: e.employee_code,
                  }))}
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('operations.uniforms.itemLabel')} <span className="text-red-500">*</span></label>
                <SearchableSelect
                  value={selectedUniformId}
                  onChange={(val) => setSelectedUniformId(String(val || ''))}
                  required
                  placeholder={t('operations.uniforms.selectItemPlaceholder')}
                  aria-label={t('operations.uniforms.itemLabel')}
                  options={uniforms
                    .filter((u) => u.is_active !== false && Number(u.current_stock) > 0)
                    .map((u) => {
                      const itemName = getLocalizedMasterName(u, locale);
                      const unitSym = getLocalizedMasterSymbol(u.unit, locale) || t('operations.uniforms.pcs');
                      return {
                        value: u.id,
                        label: t('operations.uniforms.stockAvailableOption', {
                          code: u.item_code,
                          name: itemName,
                          stock: u.current_stock,
                          unit: unitSym,
                        }),
                        item_code: u.item_code,
                        name_hi: u.name_hi,
                      };
                    })}
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('operations.uniforms.qtyLabel')} <span className="text-red-500">*</span></label>
                <input
                  type="number"
                  min="1"
                  max={uniforms.find((u) => u.id === selectedUniformId)?.current_stock || 100}
                  value={issueQty || ''}
                  onChange={(e) => setIssueQty(parseInt(e.target.value) || 0)}
                  placeholder="1"
                  required
                  className="w-full rounded-md border border-stone-300 p-2 font-bold text-stone-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('operations.uniforms.notesLabel')}</label>
                <input
                  type="text"
                  value={issueNotes}
                  onChange={(e) => setIssueNotes(e.target.value)}
                  placeholder={t('operations.uniforms.notesPlaceholder')}
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t">
                <Button type="button" variant="outline" onClick={() => setShowIssueModal(false)}>{t('operations.uniforms.cancelAction')}</Button>
                <Button type="submit" variant="primary" disabled={saving} className="bg-amber-600 hover:bg-amber-700 text-white">
                  {saving ? t('operations.uniforms.recording') : t('operations.uniforms.confirmIssueAction')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

