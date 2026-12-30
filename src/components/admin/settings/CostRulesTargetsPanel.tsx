'use client';

import React, { useState } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { formatINR } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import {
  formatCalculationMethodLabel,
  formatTargetTypeLabel,
} from '@/lib/admin/settings-config';
import { Edit2, Save, ShieldAlert, Check } from 'lucide-react';

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface CostRulesTargetsPanelProps {
  costRules: any[];
  targets: any[];
  healthBufferInput: string;
  setHealthBufferInput: (v: string) => void;
  savingBuffer: boolean;
  onSaveBuffer: () => Promise<void>;
  onEditCostRule: (rule: any) => void;
  onRefresh: () => Promise<void>;
}

export function CostRulesTargetsPanel({
  costRules,
  targets,
  healthBufferInput,
  setHealthBufferInput,
  savingBuffer,
  onSaveBuffer,
  onEditCostRule,
  onRefresh,
}: CostRulesTargetsPanelProps) {
  const { locale } = useI18n();
  const [editingTargetId, setEditingTargetId] = useState<string | null>(null);
  const [editingTargetVal, setEditingTargetVal] = useState<string>('');
  const [savingTargetId, setSavingTargetId] = useState<string | null>(null);

  const visibleTargets = targets.filter(
    (tg) =>
      tg.target_type !== 'visitor_spend' &&
      tg.target_type !== 'break_even_health_buffer_percent'
  );

  const handleSaveTarget = async (id: string) => {
    setSavingTargetId(id);
    try {
      const res = await fetch('/api/admin/finance/targets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ id, target_value: Number(editingTargetVal) }),
      });
      if (!res.ok) {
        const out = await res.json();
        throw new Error(out.error || 'Failed to update target');
      }
      setEditingTargetId(null);
      await onRefresh();
    } catch (err: any) {
      alert(err?.message || 'Failed to update target');
    } finally {
      setSavingTargetId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Break-Even Health Buffer */}
      <Card className="border-amber-200/90 bg-gradient-to-r from-amber-50/60 to-white">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-amber-600" />
                {locale === 'hi' ? 'ब्रेक-ईवन हेल्थ बफर' : 'Break-Even Health Buffer'}
              </CardTitle>
              <CardDescription className="text-xs text-stone-500">
                {locale === 'hi'
                  ? 'डैशबोर्ड और रिपोर्ट के स्टेटस बैज यहाँ से तय होते हैं।'
                  : 'Sets the status badges shown on Dashboard and Reports.'}
              </CardDescription>
            </div>
            <Badge variant="success" className="text-xs py-1 px-2.5 font-bold shrink-0 self-start sm:self-auto">
              GOOD ≥ {100 + (Number(healthBufferInput) || 10)}% of BEP
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="pt-0 space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label className="font-semibold text-stone-700">
              {locale === 'hi' ? 'BEP से ऊपर बफर (%):' : 'Health Buffer Above BEP (%):'}
            </label>
            <div className="flex items-center gap-1.5 bg-white border border-stone-300 rounded-lg px-3 py-1.5">
              <input
                type="number"
                min="0"
                max="100"
                step="1"
                value={healthBufferInput}
                onChange={(e) => setHealthBufferInput(e.target.value)}
                className="w-16 font-extrabold text-stone-900 text-sm focus:outline-none"
              />
              <span className="text-xs font-bold text-stone-500">%</span>
            </div>
            <Button size="sm" variant="amber" onClick={onSaveBuffer} disabled={savingBuffer} className="gap-1.5">
              <Save className="h-3.5 w-3.5" />
              {savingBuffer ? 'Saving...' : locale === 'hi' ? 'अपडेट करें' : 'Update Threshold'}
            </Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 bg-stone-50 rounded-xl border border-stone-200/70">
            <div className="flex items-start gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 mt-1 shrink-0" />
              <div>
                <span className="font-bold text-emerald-800">HEALTHY</span>
                <p className="text-[11px] text-stone-600 mt-0.5">
                  ≥ <strong>{100 + (Number(healthBufferInput) || 10)}%</strong> of BEP
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500 mt-1 shrink-0" />
              <div>
                <span className="font-bold text-amber-800">AT RISK</span>
                <p className="text-[11px] text-stone-600 mt-0.5">
                  <strong>100%</strong> – <strong>{100 + (Number(healthBufferInput) || 10)}%</strong> of BEP
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 mt-1 shrink-0" />
              <div>
                <span className="font-bold text-rose-800">BELOW BREAK-EVEN</span>
                <p className="text-[11px] text-stone-600 mt-0.5">
                  &lt; <strong>100%</strong> of BEP
                </p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Cost Rules */}
      <Card className="border-stone-200">
        <CardHeader>
          <CardTitle className="text-base">{locale === 'hi' ? 'खर्च के नियम' : 'Cost Rules'}</CardTitle>
          <CardDescription>
            {locale === 'hi'
              ? 'रोज़ के मुनाफा-नुकसान में काम आने वाले फिक्स्ड खर्च, सेल % और मीटर रेट।'
              : 'Monthly fixed costs, % of sales, and meter rates used in Daily Profit & Loss.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="overflow-x-auto text-xs">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                  <th className="py-2.5 px-3">{locale === 'hi' ? 'खर्च का नाम' : 'Cost Name'}</th>
                  <th className="py-2.5 px-3">{locale === 'hi' ? 'कैटेगरी' : 'Category'}</th>
                  <th className="py-2.5 px-3">{locale === 'hi' ? 'तरीका' : 'Method'}</th>
                  <th className="py-2.5 px-3 text-right">{locale === 'hi' ? 'रकम / दर' : 'Amount / Rate'}</th>
                  <th className="py-2.5 px-3 text-center">{locale === 'hi' ? 'क्लास' : 'Class'}</th>
                  <th className="py-2.5 px-3 text-center">{locale === 'hi' ? 'स्टेटस' : 'Status'}</th>
                  <th className="py-2.5 px-3 text-right">{locale === 'hi' ? 'बदलें' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {costRules.map((cr) => (
                  <tr key={cr.id} className="hover:bg-stone-50/80">
                    <td className="py-2.5 px-3 font-semibold text-stone-900">
                      {locale === 'hi' && cr.cost_name_hi ? cr.cost_name_hi : cr.cost_name}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="px-2 py-0.5 rounded bg-stone-100 text-stone-700 text-[11px] font-medium">
                        {cr.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-stone-700 text-[11px] font-medium">
                      {formatCalculationMethodLabel(cr.calculation_method, locale)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold font-mono text-stone-900">
                      {cr.calculation_method === 'percentage_of_revenue'
                        ? `${(Number(cr.amount_or_rate || 0) * 100).toFixed(1)}%`
                        : formatINR(Number(cr.amount_or_rate || 0))}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <Badge variant={cr.cost_classification === 'Fixed' ? 'info' : 'warning'}>
                        {locale === 'hi' ? (cr.cost_classification === 'Fixed' ? 'फिक्स्ड' : 'वेरिएबल') : cr.cost_classification}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <Badge variant={cr.is_active !== false ? 'success' : 'outline'}>
                        {cr.is_active !== false ? (locale === 'hi' ? 'चालू' : 'Active') : (locale === 'hi' ? 'बंद' : 'Inactive')}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <Button variant="outline" size="sm" onClick={() => onEditCostRule(cr)} className="h-7 px-2.5 text-xs gap-1">
                        <Edit2 className="h-3 w-3" />
                        {locale === 'hi' ? 'बदलें' : 'Edit'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Weekday & Monthly Break-Even Targets (Inline Edit) */}
      <Card className="border-stone-200">
        <CardHeader>
          <CardTitle className="text-base">{locale === 'hi' ? 'दैनिक व मासिक टारगेट' : 'Daily & Break-Even Targets'}</CardTitle>
          <CardDescription>
            {locale === 'hi'
              ? 'रविवार से शनिवार तक के लक्ष्य और मासिक ब्रेक-ईवन यहीं से अपडेट करें।'
              : 'Inline edit weekday sales targets and Monthly Break-Even.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="overflow-x-auto text-xs">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                  <th className="py-2.5 px-3">{locale === 'hi' ? 'लक्ष्य प्रकार' : 'Target Type'}</th>
                  <th className="py-2.5 px-3">{locale === 'hi' ? 'दिन / स्तर' : 'Day / Scope'}</th>
                  <th className="py-2.5 px-3 text-right">{locale === 'hi' ? 'लक्ष्य रकम' : 'Target Value'}</th>
                  <th className="py-2.5 px-3 text-right">{locale === 'hi' ? 'बदलें' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {visibleTargets.map((tg) => {
                  const isEditing = editingTargetId === tg.id;
                  return (
                    <tr key={tg.id} className="hover:bg-stone-50/80">
                      <td className="py-2.5 px-3 font-semibold text-stone-900">
                        {formatTargetTypeLabel(tg.target_type, locale)}
                      </td>
                      <td className="py-2.5 px-3 text-stone-700 font-medium">
                        {tg.weekday !== null ? WEEKDAY_NAMES[tg.weekday] : (locale === 'hi' ? 'पूरा आउटलेट' : 'Facility Level')}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {isEditing ? (
                          <input
                            type="number"
                            min="0"
                            step="100"
                            value={editingTargetVal}
                            onChange={(e) => setEditingTargetVal(e.target.value)}
                            className="w-32 px-2 py-1 rounded border border-amber-400 font-mono text-right font-bold text-stone-900"
                          />
                        ) : (
                          <span className="font-bold font-mono text-amber-700 text-sm">
                            {formatINR(Number(tg.target_value))}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1">
                            <Button
                              size="sm"
                              disabled={savingTargetId === tg.id}
                              onClick={() => handleSaveTarget(tg.id)}
                              className="h-7 px-2 bg-emerald-700 hover:bg-emerald-800 text-white"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setEditingTargetId(null)}
                              className="h-7 px-2 text-xs"
                            >
                              {locale === 'hi' ? 'रद्द' : 'Cancel'}
                            </Button>
                          </div>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setEditingTargetId(tg.id);
                              setEditingTargetVal(String(Number(tg.target_value) || 0));
                            }}
                            className="h-7 px-2.5 text-xs gap-1"
                          >
                            <Edit2 className="h-3 w-3" />
                            {locale === 'hi' ? 'बदलें' : 'Edit'}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
