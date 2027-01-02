'use client';

import React, { Suspense, useState, useEffect, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { createClient } from '@/lib/supabase/client';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import {
  resolveAdminSection,
  type AdminSettingsSection,
} from '@/lib/admin/settings-config';
import { ExpenseCategoriesManager } from '@/components/admin/settings/ExpenseCategoriesManager';
import { PaytmPosManager } from '@/components/admin/settings/PaytmPosManager';
import { CashDeskRulesManager } from '@/components/admin/settings/CashDeskRulesManager';
import { CostRulesTargetsPanel } from '@/components/admin/settings/CostRulesTargetsPanel';
import { MenuMasterView } from '@/components/admin/menu/MenuMasterView';
import { OrgHierarchyModal } from '@/components/admin/OrgHierarchyModal';
import { UnitModal } from '@/components/admin/UnitModal';
import { VendorCategoryModal } from '@/components/vendors/VendorCategoryModal';
import { InventoryCategoryModal } from '@/components/inventory/InventoryCategoryModal';
import { ActivityMasterModal } from '@/components/activities/ActivityMasterModal';
import { UserManagementModal } from '@/components/admin/UserManagementModal';
import { DeleteUserModal } from '@/components/admin/DeleteUserModal';
import { DepartmentCategoryModal } from '@/components/admin/DepartmentCategoryModal';
import { RolePermissionMatrix } from '@/components/admin/RolePermissionMatrix';
import { AuditLogsViewer } from '@/components/admin/AuditLogsViewer';
import { EditCostRuleModal } from '@/components/admin/EditCostRuleModal';
import { PaymentMethodModal } from '@/components/admin/PaymentMethodModal';
import { VehiclePrefixMasterModal } from '@/components/admin/VehiclePrefixMasterModal';
import { LocationModal } from '@/components/admin/LocationModal';
import {
  Settings,
  Tag,
  CreditCard,
  SlidersHorizontal,
  Percent,
  ShieldAlert,
  UtensilsCrossed,
  Sparkles,
  Layers,
  MapPin,
  Scale,
  Building2,
  Network,
  Users2,
  Car,
  UserCheck,
  Shield,
  History,
  RefreshCw,
  Plus,
  Edit2,
  Trash2,
  Activity,
  Search,
  Menu,
  X,
} from 'lucide-react';

interface NavGroup {
  groupKey: string;
  items: Array<{ id: AdminSettingsSection; icon: React.ComponentType<{ className?: string }> }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    groupKey: 'finance',
    items: [
      { id: 'expense-categories', icon: Tag },
      { id: 'paytm-pos', icon: CreditCard },
      { id: 'cash-desk-rules', icon: SlidersHorizontal },
      { id: 'payment-methods', icon: Percent },
      { id: 'cost-rules-targets', icon: ShieldAlert },
    ],
  },
  {
    groupKey: 'restaurant',
    items: [
      { id: 'menu-mapping', icon: UtensilsCrossed },
      { id: 'activity-master', icon: Sparkles },
    ],
  },
  {
    groupKey: 'store',
    items: [
      { id: 'inventory-categories', icon: Layers },
      { id: 'locations', icon: MapPin },
      { id: 'units', icon: Scale },
      { id: 'vendor-categories', icon: Building2 },
    ],
  },
  {
    groupKey: 'operations',
    items: [
      { id: 'hr-hierarchy', icon: Network },
      { id: 'kitchen-teams', icon: Users2 },
      { id: 'rto-codes', icon: Car },
    ],
  },
  {
    groupKey: 'security',
    items: [
      { id: 'users', icon: UserCheck },
      { id: 'roles-permissions', icon: Shield },
      { id: 'audit-log', icon: History },
    ],
  },
];

export default function AdminSettingsPage() {
  return (
    <Suspense fallback={null}>
      <AdminSettingsPageContent />
    </Suspense>
  );
}

function AdminSettingsPageContent() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();

  const sectionParam = searchParams.get('section');
  const legacyTabParam = searchParams.get('tab');
  const activeSection = resolveAdminSection(sectionParam, legacyTabParam);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const selectSection = (section: AdminSettingsSection) => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete('tab');
    params.set('section', section);
    router.replace(`/admin?${params.toString()}`, { scroll: false });
    setMobileNavOpen(false);
  };

  // Master data state
  const [departments, setDepartments] = useState<any[]>([]);
  const [teams, setTeams] = useState<any[]>([]);
  const [employeeRoles, setEmployeeRoles] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [vendorCategories, setVendorCategories] = useState<any[]>([]);
  const [inventoryCategories, setInventoryCategories] = useState<any[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<any[]>([]);
  const [costRules, setCostRules] = useState<any[]>([]);
  const [targets, setTargets] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [vehiclePrefixes, setVehiclePrefixes] = useState<any[]>([]);
  const [locations, setLocations] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [healthBufferInput, setHealthBufferInput] = useState('10');
  const [savingBuffer, setSavingBuffer] = useState(false);

  // Filters
  const [userFilter, setUserFilter] = useState<'all' | 'active' | 'inactive'>('active');
  const [userSearch, setUserSearch] = useState('');
  const [rtoSearch, setRtoSearch] = useState('');

  // Modals
  const [orgModalOpen, setOrgModalOpen] = useState(false);
  const [orgModalTab, setOrgModalTab] = useState<'departments' | 'teams' | 'roles'>('departments');
  const [unitModalOpen, setUnitModalOpen] = useState(false);
  const [vendorCategoryModalOpen, setVendorCategoryModalOpen] = useState(false);
  const [inventoryCategoryModalOpen, setInventoryCategoryModalOpen] = useState(false);
  const [deptCategoryModalOpen, setDeptCategoryModalOpen] = useState(false);
  const [activityModalOpen, setActivityModalOpen] = useState(false);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [userToDelete, setUserToDelete] = useState<any | null>(null);
  const [costRuleModalOpen, setCostRuleModalOpen] = useState(false);
  const [editingCostRule, setEditingCostRule] = useState<any | null>(null);
  const [paymentMethodModalOpen, setPaymentMethodModalOpen] = useState(false);
  const [prefixModalOpen, setPrefixModalOpen] = useState(false);
  const [locationModalOpen, setLocationModalOpen] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      const [
        { data: dData },
        { data: tData },
        { data: erData },
        { data: uData },
        { data: vcData },
        { data: pmData },
        { data: crData },
        { data: tgData },
        { data: rData },
        { data: icData },
        { data: pData },
        { data: vpData },
        { data: locData },
      ] = await Promise.all([
        supabase.from('departments').select('*').order('name'),
        supabase.from('teams').select('*').order('name'),
        supabase.from('employee_roles').select('*').order('name'),
        supabase.from('units').select('*').order('name'),
        supabase.from('vendor_categories').select('*').order('name'),
        supabase.from('payment_methods').select('*').order('name'),
        supabase.from('financial_cost_rules').select('*').order('cost_name'),
        supabase.from('financial_targets').select('*').order('weekday'),
        supabase.from('roles').select('*').order('name'),
        supabase.from('inventory_categories').select('*').order('name'),
        supabase.from('profiles').select('*, role:roles(id, name, name_hi)').order('full_name'),
        supabase.from('vehicle_registration_prefixes').select('*').order('prefix'),
        supabase.from('inventory_locations').select('*, department:departments(id, name, name_hi, code)').order('name'),
      ]);

      setDepartments(dData || []);
      setTeams(tData || []);
      setEmployeeRoles(erData || []);
      setUnits(uData || []);
      setVendorCategories(vcData || []);
      setPaymentMethods(pmData || []);
      setCostRules(crData || []);
      setTargets(tgData || []);
      const bufferTg = (tgData || []).find((tg: any) => tg.target_type === 'break_even_health_buffer_percent');
      if (bufferTg) setHealthBufferInput(String(Number(bufferTg.target_value) || 10));
      setRoles(rData || []);
      setInventoryCategories(icData || []);
      setProfiles(pData || []);
      setVehiclePrefixes(vpData || []);
      setLocations(locData || []);
    } catch (err) {
      console.error('Error loading admin masters:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const saveHealthBuffer = async () => {
    const val = Number(healthBufferInput);
    if (isNaN(val) || val < 0 || val > 100) {
      alert(locale === 'hi' ? '0 से 100 के बीच कोई संख्या लिखें।' : 'Enter a number between 0 and 100.');
      return;
    }
    setSavingBuffer(true);
    try {
      const existing = targets.find((tg) => tg.target_type === 'break_even_health_buffer_percent');
      if (existing) {
        await supabase
          .from('financial_targets')
          .update({ target_value: val, updated_at: new Date().toISOString() })
          .eq('id', existing.id);
      } else {
        await supabase.from('financial_targets').insert({
          target_type: 'break_even_health_buffer_percent',
          target_value: val,
          notes: 'Break-Even Health Buffer %',
          is_active: true,
        });
      }
      await loadData();
    } finally {
      setSavingBuffer(false);
    }
  };

  const filteredProfiles = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return profiles.filter((p) => {
      const isActive = p.is_active !== false;
      if (userFilter === 'active' && !isActive) return false;
      if (userFilter === 'inactive' && isActive) return false;
      if (!q) return true;
      return (
        String(p.full_name || '').toLowerCase().includes(q) ||
        String(p.email || '').toLowerCase().includes(q) ||
        String(p.phone || '').toLowerCase().includes(q)
      );
    });
  }, [profiles, userFilter, userSearch]);

  const filteredPrefixes = useMemo(() => {
    const q = rtoSearch.trim().toLowerCase();
    if (!q) return vehiclePrefixes;
    return vehiclePrefixes.filter(
      (vp) =>
        String(vp.prefix || '').toLowerCase().includes(q) ||
        String(vp.city_name || vp.label || '').toLowerCase().includes(q) ||
        String(vp.state_name || '').toLowerCase().includes(q)
    );
  }, [vehiclePrefixes, rtoSearch]);

  const renderRailContent = () => (
    <nav className="space-y-4">
      {NAV_GROUPS.map((grp) => (
        <div key={grp.groupKey} className="space-y-1">
          <div className="px-2.5 text-[10px] font-bold uppercase tracking-wider text-stone-400">
            {t(`adminSettings.groups.${grp.groupKey}`)}
          </div>
          <div className="space-y-0.5">
            {grp.items.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectSection(item.id)}
                  className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors text-left cursor-pointer ${
                    active
                      ? 'bg-amber-100/80 text-amber-950 font-bold border border-amber-200/80'
                      : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900 border border-transparent'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-amber-700' : 'text-stone-400'}`} />
                  <span className="truncate">{t(`adminSettings.sections.${item.id}`)}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="space-y-4 min-w-0">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <Settings className="h-6 w-6 text-amber-600" />
            {t('adminSettings.title')}
          </h1>
          <p className="text-xs sm:text-sm text-stone-500 mt-0.5">{t('adminSettings.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setMobileNavOpen((v) => !v)}
            className="lg:hidden gap-1.5 text-xs"
          >
            {mobileNavOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            <span className="max-w-[140px] truncate">{t(`adminSettings.sections.${activeSection}`)}</span>
          </Button>
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {/* Mobile Collapsible Drawer */}
      {mobileNavOpen && (
        <div className="lg:hidden rounded-2xl border border-stone-200 bg-white p-3 shadow-md">
          {renderRailContent()}
        </div>
      )}

      {/* 2-Column Left-Rail Layout */}
      <div className="flex flex-col lg:flex-row gap-5 items-start min-w-0">
        <aside className="hidden lg:block w-60 shrink-0 sticky top-4 rounded-2xl border border-stone-200 bg-white p-3 shadow-2xs">
          {renderRailContent()}
        </aside>

        <div className="flex-1 min-w-0 w-full space-y-5">
          {/* GROUP 1: Finance & Closing */}
          {activeSection === 'expense-categories' && <ExpenseCategoriesManager />}
          {activeSection === 'paytm-pos' && <PaytmPosManager />}
          {activeSection === 'cash-desk-rules' && <CashDeskRulesManager />}
          {activeSection === 'payment-methods' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-row items-center justify-between pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold flex items-center gap-2">
                    <Percent className="h-4 w-4 text-amber-600" />
                    {t('adminSettings.sections.payment-methods')}
                  </CardTitle>
                  <CardDescription className="text-xs">
                    {locale === 'hi'
                      ? 'पेमेंट तरीके और Lancho / कार्ड कमीशन दर।'
                      : 'Active payment modes and channel commission rates.'}
                  </CardDescription>
                </div>
                <Button size="sm" variant="amber" onClick={() => setPaymentMethodModalOpen(true)}>
                  {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                </Button>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto text-xs">
                  <table className="w-full text-left">
                    <thead className="bg-stone-50 border-b border-stone-200 text-stone-500 font-semibold">
                      <tr>
                        <th className="py-2.5 px-3">{locale === 'hi' ? 'नाम' : 'Name'}</th>
                        <th className="py-2.5 px-3 text-right">{locale === 'hi' ? 'कमीशन %' : 'Commission %'}</th>
                        <th className="py-2.5 px-3 text-center">{locale === 'hi' ? 'स्टेटस' : 'Status'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {paymentMethods.map((pm) => (
                        <tr key={pm.id} className="hover:bg-stone-50/70">
                          <td className="py-2.5 px-3 font-semibold text-stone-900">{pm.name}</td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-stone-800">
                            {Number(pm.commission_percent || 0).toFixed(2)}%
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <Badge variant={pm.is_active !== false ? 'success' : 'outline'}>
                              {pm.is_active !== false ? t('statuses.active') : t('statuses.inactive')}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}
          {activeSection === 'cost-rules-targets' && (
            <CostRulesTargetsPanel
              costRules={costRules}
              targets={targets}
              healthBufferInput={healthBufferInput}
              setHealthBufferInput={setHealthBufferInput}
              savingBuffer={savingBuffer}
              onSaveBuffer={saveHealthBuffer}
              onEditCostRule={(rule) => {
                setEditingCostRule(rule);
                setCostRuleModalOpen(true);
              }}
              onRefresh={loadData}
            />
          )}

          {/* GROUP 2: Restaurant & Menu */}
          {activeSection === 'menu-mapping' && <MenuMasterView />}
          {activeSection === 'activity-master' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-row items-center justify-between pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold">{t('adminSettings.sections.activity-master')}</CardTitle>
                  <CardDescription className="text-xs">
                    {locale === 'hi' ? 'आउटडोर एक्टिविटी और उनके नियम।' : 'Manage outdoor activities and village experiences.'}
                  </CardDescription>
                </div>
                <Button size="sm" variant="amber" onClick={() => setActivityModalOpen(true)}>
                  {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                </Button>
              </CardHeader>
              <CardContent className="p-4 text-xs text-stone-500">
                {locale === 'hi'
                  ? 'एक्टिविटी जोड़ने या बदलने के लिए मैनेज करें दबाएं।'
                  : 'Click Manage to add, edit, or toggle activities.'}
              </CardContent>
            </Card>
          )}

          {/* GROUP 3: Store & Inventory */}
          {activeSection === 'inventory-categories' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold">{t('adminSettings.sections.inventory-categories')}</CardTitle>
                  <CardDescription className="text-xs">
                    {inventoryCategories.length} {locale === 'hi' ? 'कैटेगरी' : 'categories'}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => setDeptCategoryModalOpen(true)}>
                    {locale === 'hi' ? 'विभाग मैपिंग' : 'Dept Mapping'}
                  </Button>
                  <Button variant="amber" size="sm" onClick={() => setInventoryCategoryModalOpen(true)}>
                    {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-4">
                <div className="flex flex-wrap gap-1.5">
                  {inventoryCategories.map((c) => (
                    <Badge key={c.id} variant="outline" className="text-xs py-1">
                      {getLocalizedMasterName(c, locale)}
                    </Badge>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
          {activeSection === 'locations' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-row items-center justify-between pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold">{t('adminSettings.sections.locations')}</CardTitle>
                  <CardDescription className="text-xs">{locations.length} total</CardDescription>
                </div>
                <Button variant="amber" size="sm" onClick={() => setLocationModalOpen(true)}>
                  {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                </Button>
              </CardHeader>
              <CardContent className="p-4">
                <div className="flex flex-wrap gap-1.5">
                  {locations.map((loc) => (
                    <div
                      key={loc.id}
                      className={`px-2.5 py-1 rounded-md border flex items-center gap-1.5 text-xs ${
                        loc.is_active !== false ? 'bg-amber-50/60 border-amber-200 text-stone-800' : 'bg-stone-100 text-stone-400 line-through'
                      }`}
                    >
                      <span className="font-mono font-bold text-[11px]">{loc.code}</span>
                      <span>{getLocalizedMasterName(loc, locale)}</span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
          {activeSection === 'units' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-row items-center justify-between pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold">{t('adminSettings.sections.units')}</CardTitle>
                  <CardDescription className="text-xs">{units.length} total</CardDescription>
                </div>
                <Button variant="amber" size="sm" onClick={() => setUnitModalOpen(true)}>
                  {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                </Button>
              </CardHeader>
              <CardContent className="p-4 flex flex-wrap gap-1.5">
                {units.map((u) => (
                  <Badge key={u.id} variant="outline" className="text-xs py-1">
                    {getLocalizedMasterName(u, locale)} ({getLocalizedMasterSymbol(u, locale)})
                  </Badge>
                ))}
              </CardContent>
            </Card>
          )}
          {activeSection === 'vendor-categories' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-row items-center justify-between pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold">{t('adminSettings.sections.vendor-categories')}</CardTitle>
                  <CardDescription className="text-xs">{vendorCategories.length} total</CardDescription>
                </div>
                <Button variant="amber" size="sm" onClick={() => setVendorCategoryModalOpen(true)}>
                  {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                </Button>
              </CardHeader>
              <CardContent className="p-4 flex flex-wrap gap-1.5">
                {vendorCategories.map((vc) => (
                  <Badge key={vc.id} variant="outline" className="text-xs py-1">
                    {getLocalizedMasterName(vc, locale)}
                  </Badge>
                ))}
              </CardContent>
            </Card>
          )}

          {/* GROUP 4: People & Operations */}
          {activeSection === 'hr-hierarchy' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-row items-center justify-between pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold">{t('adminSettings.sections.hr-hierarchy')}</CardTitle>
                  <CardDescription className="text-xs">
                    {departments.length} Depts · {teams.length} Teams · {employeeRoles.length} Roles
                  </CardDescription>
                </div>
                <Button
                  variant="amber"
                  size="sm"
                  onClick={() => {
                    setOrgModalTab('departments');
                    setOrgModalOpen(true);
                  }}
                >
                  {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                </Button>
              </CardHeader>
              <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 text-center">
                  <div className="text-2xl font-black text-stone-900">{departments.length}</div>
                  <div className="text-stone-500">Departments</div>
                </div>
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 text-center">
                  <div className="text-2xl font-black text-stone-900">{teams.length}</div>
                  <div className="text-stone-500">Teams</div>
                </div>
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 text-center">
                  <div className="text-2xl font-black text-stone-900">{employeeRoles.length}</div>
                  <div className="text-stone-500">Roles</div>
                </div>
              </CardContent>
            </Card>
          )}
          {activeSection === 'kitchen-teams' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-row items-center justify-between pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold">{t('adminSettings.sections.kitchen-teams')}</CardTitle>
                  <CardDescription className="text-xs">{teams.length} teams</CardDescription>
                </div>
                <Button
                  variant="amber"
                  size="sm"
                  onClick={() => {
                    setOrgModalTab('teams');
                    setOrgModalOpen(true);
                  }}
                >
                  {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                </Button>
              </CardHeader>
              <CardContent className="p-4 flex flex-wrap gap-1.5">
                {teams.map((tm) => (
                  <Badge key={tm.id} variant="outline" className="text-xs py-1">
                    {getLocalizedMasterName(tm, locale)}
                  </Badge>
                ))}
              </CardContent>
            </Card>
          )}
          {activeSection === 'rto-codes' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold">{t('adminSettings.sections.rto-codes')}</CardTitle>
                  <CardDescription className="text-xs">{vehiclePrefixes.length} prefixes</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-stone-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      value={rtoSearch}
                      onChange={(e) => setRtoSearch(e.target.value)}
                      placeholder="UP16, DL..."
                      className="pl-8 pr-2.5 py-1.5 w-36 rounded-lg border border-stone-200 text-xs"
                    />
                  </div>
                  <Button variant="amber" size="sm" onClick={() => setPrefixModalOpen(true)}>
                    {locale === 'hi' ? 'मैनेज करें' : 'Manage'}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-4 flex flex-wrap gap-1.5 max-h-80 overflow-y-auto">
                {filteredPrefixes.map((vp) => (
                  <span
                    key={vp.id}
                    className="px-2 py-1 rounded border border-stone-200 bg-stone-50 text-xs font-mono text-stone-800"
                  >
                    <strong>{vp.prefix}</strong> {vp.city_name || vp.label ? `· ${vp.city_name || vp.label}` : ''}
                  </span>
                ))}
              </CardContent>
            </Card>
          )}

          {/* GROUP 5: Access & Security */}
          {activeSection === 'users' && (
            <Card className="border-stone-200">
              <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-stone-100">
                <div>
                  <CardTitle className="text-base font-bold flex items-center gap-2">
                    <UserCheck className="h-4 w-4 text-amber-600" />
                    {t('adminSettings.sections.users')} ({filteredProfiles.length} / {profiles.length})
                  </CardTitle>
                </div>
                <Button
                  variant="amber"
                  size="sm"
                  onClick={() => {
                    setEditingUser(null);
                    setUserModalOpen(true);
                  }}
                  className="gap-1.5"
                >
                  <Plus className="h-4 w-4" /> Add User
                </Button>
              </CardHeader>
              <CardContent className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {(['all', 'active', 'inactive'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setUserFilter(f)}
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold border cursor-pointer ${
                          userFilter === f
                            ? 'bg-stone-900 text-white border-stone-900'
                            : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                        }`}
                      >
                        {f === 'all' ? 'All' : f === 'active' ? 'Active' : 'Inactive'}
                      </button>
                    ))}
                  </div>
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-stone-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      value={userSearch}
                      onChange={(e) => setUserSearch(e.target.value)}
                      placeholder={locale === 'hi' ? 'यूज़र सर्च करें...' : 'Search users...'}
                      className="pl-8 pr-3 py-1.5 w-48 rounded-lg border border-stone-200 text-xs"
                    />
                  </div>
                </div>
                <div className="overflow-x-auto text-xs">
                  <table className="w-full text-left">
                    <thead className="bg-stone-50 border-b border-stone-200 text-stone-500 font-semibold">
                      <tr>
                        <th className="py-2.5 px-3">{locale === 'hi' ? 'यूज़र' : 'User'}</th>
                        <th className="py-2.5 px-3">{locale === 'hi' ? 'रोल' : 'Role'}</th>
                        <th className="py-2.5 px-3 text-center">{locale === 'hi' ? 'स्थिति' : 'Status'}</th>
                        <th className="py-2.5 px-3 text-right">{locale === 'hi' ? 'एक्शन' : 'Actions'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {filteredProfiles.map((p) => {
                        const isActive = p.is_active !== false;
                        return (
                          <tr key={p.id} className={isActive ? 'hover:bg-stone-50/70' : 'opacity-60 bg-stone-50/40'}>
                            <td className="py-2.5 px-3">
                              <Link href={`/admin/users/${p.id}`} className="font-bold text-stone-900 hover:text-amber-600 inline-flex items-center gap-1">
                                <span>{p.full_name}</span>
                                <Activity className="h-3 w-3 text-stone-300" />
                              </Link>
                              <div className="text-[11px] font-mono text-stone-500">{p.email}</div>
                            </td>
                            <td className="py-2.5 px-3">
                              <Badge variant="outline">{getLocalizedMasterName(p.role, locale) || 'Unassigned'}</Badge>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <Badge variant={isActive ? 'success' : 'outline'}>
                                {isActive ? t('statuses.active') : t('statuses.inactive')}
                              </Badge>
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setEditingUser(p);
                                    setUserModalOpen(true);
                                  }}
                                  className="h-7 px-2"
                                >
                                  <Edit2 className="h-3 w-3" />
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setUserToDelete(p);
                                    setDeleteModalOpen(true);
                                  }}
                                  className="h-7 px-2 text-rose-600 border-rose-200 hover:bg-rose-50"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}
          {activeSection === 'roles-permissions' && (
            <RolePermissionMatrix roles={roles} onPermissionsUpdated={loadData} />
          )}
          {activeSection === 'audit-log' && <AuditLogsViewer />}
        </div>
      </div>

      {/* Shared Modals */}
      <OrgHierarchyModal isOpen={orgModalOpen} onClose={() => setOrgModalOpen(false)} defaultTab={orgModalTab} onUpdated={loadData} />
      <UnitModal isOpen={unitModalOpen} onClose={() => setUnitModalOpen(false)} onUpdated={loadData} />
      <VendorCategoryModal isOpen={vendorCategoryModalOpen} onClose={() => setVendorCategoryModalOpen(false)} onUpdated={loadData} />
      <InventoryCategoryModal isOpen={inventoryCategoryModalOpen} onClose={() => setInventoryCategoryModalOpen(false)} onUpdated={loadData} />
      <DepartmentCategoryModal isOpen={deptCategoryModalOpen} onClose={() => setDeptCategoryModalOpen(false)} onUpdated={loadData} />
      <ActivityMasterModal isOpen={activityModalOpen} onClose={() => setActivityModalOpen(false)} onUpdated={loadData} />
      <PaymentMethodModal isOpen={paymentMethodModalOpen} onClose={() => setPaymentMethodModalOpen(false)} onUpdated={loadData} />
      <VehiclePrefixMasterModal isOpen={prefixModalOpen} onClose={() => setPrefixModalOpen(false)} onUpdated={loadData} />
      <LocationModal isOpen={locationModalOpen} onClose={() => setLocationModalOpen(false)} departments={departments} onUpdated={loadData} />
      <UserManagementModal isOpen={userModalOpen} onClose={() => setUserModalOpen(false)} user={editingUser} roles={roles} onSaved={loadData} />
      <DeleteUserModal
        isOpen={deleteModalOpen}
        onClose={() => {
          setDeleteModalOpen(false);
          setUserToDelete(null);
        }}
        user={userToDelete}
        onDeleted={loadData}
      />
      <EditCostRuleModal
        isOpen={costRuleModalOpen}
        onClose={() => {
          setCostRuleModalOpen(false);
          setEditingCostRule(null);
        }}
        rule={editingCostRule}
        onUpdated={loadData}
      />
    </div>
  );
}
