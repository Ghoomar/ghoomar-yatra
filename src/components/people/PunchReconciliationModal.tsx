'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useI18n } from '@/lib/i18n/context';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { handleTabListKeyDown } from '@/hooks/useListKeyboardNav';
import { localizeErrorMessage } from '@/lib/i18n/error-message';
import {
  addCalendarDaysIso,
  formatIsoToIstTime12h,
  formatIstIsoTimestamp,
  parsePunchTimeToken,
} from '@/lib/petpooja/attendance-parser';
import {
  evaluateEmployeeDayDiscrepancies,
  computeShiftMetricsFromPunches,
  detectSevenDayNightShiftStreak,
  sortPunchesChronologically,
  type PunchEventRecord,
  type MasterAttendanceLike,
} from '@/lib/attendance/punch-reconciliation';
import { formatShortCalendarDate } from '@/lib/sales/petpooja-completeness';
import { getTodayBusinessDate } from '@/lib/utils';
import {
  PUNCH_FIRST_CUTOVER_DATE,
  type AttendanceRuleProfile,
  type OvertimeFlag,
  type OvertimeReviewStatus,
} from '@/lib/attendance/payable-rules';
import {
  X,
  ChevronLeft,
  ChevronRight,
  Fingerprint,
  UserPlus,
  Clock,
  ArrowLeft,
  ArrowRight,
  Ban,
  Trash2,
  RotateCcw,
  Plus,
  Moon,
  History,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Edit2,
} from 'lucide-react';
import type { AttendanceRowForOverride } from './AttendanceOverrideModal';

interface StagedMutation {
  localKey: string;
  type: 'manual_add' | 'edit_time' | 'move_date' | 'ignore_duplicate' | 'delete' | 'restore';
  punch_id?: string;
  effective_punch_at?: string;
  effective_business_date?: string;
  target_day_for_preview?: string;
  reason?: string;
}

interface DayOverrideConfig {
  status: string;
  shiftMultiplier: number;
  ignoreBreakGap: boolean;
  overtimeFlag?: OvertimeFlag;
  overtimeReviewStatus?: OvertimeReviewStatus;
}

interface PunchReconciliationModalProps {
  isOpen: boolean;
  onClose: () => void;
  businessDate: string;
  row: AttendanceRowForOverride | null;
  onSaved: (info?: { closedMonthsSkipped?: string[]; updatedDates?: string[] }) => void;
}

const CREDIT_PRESETS = [
  { key: 'fd_1', status: 'FD', mult: 1.0, labelKey: 'people.attendance.reconcile.presets.fd' },
  { key: 'hd_05', status: 'HD', mult: 0.5, labelKey: 'people.attendance.reconcile.presets.hd' },
  { key: 'abs_0', status: 'Absent', mult: 0.0, labelKey: 'people.attendance.reconcile.presets.absent' },
  { key: 'ext_15', status: '1.5P', mult: 1.5, labelKey: 'people.attendance.reconcile.presets.extended15' },
  { key: 'dbl_2', status: '2P', mult: 2.0, labelKey: 'people.attendance.reconcile.presets.double2p' },
  { key: 'wo_0', status: 'Weekly Off', mult: 0.0, labelKey: 'people.attendance.reconcile.presets.weeklyOff' },
  { key: 'lv_0', status: 'Leave', mult: 0.0, labelKey: 'people.attendance.reconcile.presets.leave' },
] as const;

function presetKeyFromRecord(status?: string | null, mult?: number | null): string {
  const m = Number(mult ?? 0);
  if (status === 'Weekly Off') return 'wo_0';
  if (status === 'Leave') return 'lv_0';
  if (status === '2P' || ((status === 'FD' || status === 'Present') && m >= 1.9)) return 'dbl_2';
  if (status === '1.5P' || ((status === 'FD' || status === 'Present') && Math.abs(m - 1.5) < 0.05)) return 'ext_15';
  if (status === 'FD' || status === 'Present') return 'fd_1';
  if (status === 'HD' || status === 'Half Day') return 'hd_05';
  return 'abs_0';
}

function toIstHhMm24(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '09:00';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const hh = String(parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10) % 24).padStart(2, '0');
  const mm = String(parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10) % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function getIstCalendarDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function PunchReconciliationModal({
  isOpen,
  onClose,
  businessDate,
  row,
  onSaved,
}: PunchReconciliationModalProps) {
  const { t, locale } = useI18n();
  const shortLocale = locale === 'hi' ? 'hi' : 'en';

  const [modalDate, setModalDate] = useState<string>(businessDate);
  const [activeTab, setActiveTab] = useState<'timeline' | 'nightHelper' | 'audit'>('timeline');
  const [mobileDayFocus, setMobileDayFocus] = useState<'prev' | 'curr' | 'next'>('curr');

  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [basePunches, setBasePunches] = useState<PunchEventRecord[]>([]);
  const [baseAttendanceMap, setBaseAttendanceMap] = useState<Record<string, any>>({});
  const [ruleProfile, setRuleProfile] = useState<AttendanceRuleProfile | null>(null);
  const [graceMinutes, setGraceMinutes] = useState<number>(20);
  const [closedMonths, setClosedMonths] = useState<string[]>([]);
  const [punchAuditLogs, setPunchAuditLogs] = useState<any[]>([]);
  const [overrideLogs, setOverrideLogs] = useState<any[]>([]);

  const [stagedMutations, setStagedMutations] = useState<StagedMutation[]>([]);
  const [dayConfigs, setDayConfigs] = useState<Record<string, DayOverrideConfig>>({});
  const [touchedDates, setTouchedDates] = useState<string[]>([]);
  const [reason, setReason] = useState<string>('');

  // Inline manual add form state per column date
  const [addFormDate, setAddFormDate] = useState<string | null>(null);
  const [addTimeStr, setAddTimeStr] = useState<string>('09:00');
  const [addNextMorning, setAddNextMorning] = useState<boolean>(false);

  // Inline time editor per punch card
  const [editPunchId, setEditPunchId] = useState<string | null>(null);
  const [editTimeStr, setEditTimeStr] = useState<string>('09:00');
  const [editNextMorning, setEditNextMorning] = useState<boolean>(false);

  useModalKeyboard(isOpen && Boolean(row), onClose);

  useEffect(() => {
    if (isOpen && businessDate) {
      setModalDate(businessDate);
    }
  }, [isOpen, businessDate]);

  const loadWindowData = useCallback(async (empId: string, anchorDate: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/people/attendance/reconcile?employee_id=${encodeURIComponent(empId)}&date=${encodeURIComponent(anchorDate)}`,
        { cache: 'no-store' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load punches.');

      setBasePunches(data.punches || []);
      const attMap: Record<string, any> = {};
      for (const a of data.attendanceRows || []) {
        const dKey = String(a.business_date).slice(0, 10);
        attMap[dKey] = a;
      }
      setBaseAttendanceMap(attMap);
      setRuleProfile(data.ruleProfile || null);
      setGraceMinutes(
        data.graceMinutes !== undefined && Number.isFinite(Number(data.graceMinutes))
          ? Number(data.graceMinutes)
          : 20
      );
      setClosedMonths(data.closedMonths || []);
      setPunchAuditLogs(data.punchAuditLogs || []);
      setOverrideLogs(data.overrideLogs || []);
      setStagedMutations([]);
      setTouchedDates([]);
      setAddFormDate(null);
      setEditPunchId(null);

      // Initialize dayConfigs from existing attendance rows
      const initCfg: Record<string, DayOverrideConfig> = {};
      for (const [dKey, a] of Object.entries(attMap)) {
        initCfg[dKey] = {
          status: a.status || 'Absent',
          shiftMultiplier: Number(a.shift_multiplier ?? 0),
          ignoreBreakGap: Boolean(a.ignore_break_gap),
          overtimeFlag: a.overtime_flag || null,
          overtimeReviewStatus: a.overtime_review_status || null,
        };
      }
      setDayConfigs(initCfg);
    } catch (err: any) {
      setError(localizeErrorMessage(err, t, 'errors.generic'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (isOpen && row?.employee_id && modalDate) {
      loadWindowData(row.employee_id, modalDate);
      setActiveTab('timeline');
      setReason(row.override_reason || '');
    }
  }, [isOpen, row?.employee_id, modalDate, loadWindowData]);

  // Compute working punches from basePunches + stagedMutations
  const workingPunches = useMemo<PunchEventRecord[]>(() => {
    const byId = new Map<string, PunchEventRecord>();
    for (const p of basePunches) {
      byId.set(p.id, { ...p });
    }

    for (const mut of stagedMutations) {
      if (mut.type === 'manual_add' && mut.effective_punch_at && mut.effective_business_date) {
        byId.set(mut.localKey, {
          id: mut.localKey,
          employee_id: row?.employee_id || '',
          origin_type: 'admin_manual',
          original_punch_at: mut.effective_punch_at,
          original_business_date: mut.effective_business_date,
          original_seq: 0,
          effective_punch_at: mut.effective_punch_at,
          effective_business_date: mut.effective_business_date,
          punch_status: 'active',
          is_time_edited: false,
          is_date_reassigned: false,
        });
      } else if (mut.punch_id && byId.has(mut.punch_id)) {
        const cur = byId.get(mut.punch_id)!;
        if (mut.type === 'edit_time' && mut.effective_punch_at) {
          byId.set(mut.punch_id, {
            ...cur,
            effective_punch_at: mut.effective_punch_at,
            is_time_edited: mut.effective_punch_at !== cur.original_punch_at,
          });
        } else if (mut.type === 'move_date' && mut.effective_business_date) {
          // Guardrail #1: Move ONLY updates effective_business_date, NEVER effective_punch_at
          byId.set(mut.punch_id, {
            ...cur,
            effective_business_date: mut.effective_business_date,
            is_date_reassigned: mut.effective_business_date !== cur.original_business_date,
          });
        } else if (mut.type === 'ignore_duplicate') {
          byId.set(mut.punch_id, { ...cur, punch_status: 'ignored_duplicate' });
        } else if (mut.type === 'delete') {
          byId.set(mut.punch_id, { ...cur, punch_status: 'deleted' });
        } else if (mut.type === 'restore') {
          byId.set(mut.punch_id, { ...cur, punch_status: 'active' });
        }
      }
    }

    return sortPunchesChronologically(Array.from(byId.values()));
  }, [basePunches, stagedMutations, row?.employee_id]);

  const punchesByDate = useMemo<Record<string, PunchEventRecord[]>>(() => {
    const map: Record<string, PunchEventRecord[]> = {};
    for (const p of workingPunches) {
      const d = String(p.effective_business_date).slice(0, 10);
      if (!map[d]) map[d] = [];
      map[d].push(p);
    }
    return map;
  }, [workingPunches]);

  const prevDate = addCalendarDaysIso(modalDate, -1);
  const nextDate = addCalendarDaysIso(modalDate, 1);

  // Selected day live discrepancies
  const selectedDayEval = useMemo(() => {
    const master: MasterAttendanceLike | null = baseAttendanceMap[modalDate] || null;
    const cfg = dayConfigs[modalDate];
    const isPunchFirst = modalDate >= PUNCH_FIRST_CUTOVER_DATE;
    return evaluateEmployeeDayDiscrepancies({
      targetDate: modalDate,
      punchesByDate,
      referenceDate: isPunchFirst ? getTodayBusinessDate() : undefined,
      profile: isPunchFirst ? ruleProfile : null,
      graceMinutes,
      suppressMasterMismatch: isPunchFirst,
      masterRecord: master
        ? {
            ...master,
            ignore_break_gap: cfg?.ignoreBreakGap ?? master.ignore_break_gap,
            overtime_flag: cfg?.overtimeFlag ?? master.overtime_flag,
            overtime_review_status: cfg?.overtimeReviewStatus ?? master.overtime_review_status,
          }
        : cfg
        ? {
            ignore_break_gap: cfg.ignoreBreakGap,
            overtime_flag: cfg.overtimeFlag,
            overtime_review_status: cfg.overtimeReviewStatus,
          }
        : null,
    });
  }, [modalDate, punchesByDate, baseAttendanceMap, dayConfigs, ruleProfile, graceMinutes]);

  // 7-Day Night Shift streak detection on current working punches
  const nightStreakMoves = useMemo(
    () => detectSevenDayNightShiftStreak(punchesByDate, modalDate, 6),
    [punchesByDate, modalDate]
  );

  // Affected dates to save: always includes modalDate plus any date touched by staged punch changes
  const affectedDates = useMemo(() => {
    const set = new Set<string>([modalDate]);
    for (const d of touchedDates) set.add(d);
    return Array.from(set).sort();
  }, [modalDate, touchedDates]);

  const affectedClosedMonths = useMemo(() => {
    const mSet = new Set(affectedDates.map((d) => d.slice(0, 7)));
    return closedMonths.filter((m) => mSet.has(m));
  }, [affectedDates, closedMonths]);

  // Helper to mark dates touched and auto-suggest updated status/multiplier from new punches
  const markDatesTouchedAndRefreshSuggestions = useCallback(
    (dates: string[], nextMutations: StagedMutation[], overrideContinuousGap?: boolean) => {
      setTouchedDates((prev) => Array.from(new Set([...prev, ...dates])).sort());

      // Recompute punches temporarily for suggestion update
      const tempById = new Map<string, PunchEventRecord>();
      for (const p of basePunches) tempById.set(p.id, { ...p });
      for (const mut of nextMutations) {
        if (mut.type === 'manual_add' && mut.effective_punch_at && mut.effective_business_date) {
          tempById.set(mut.localKey, {
            id: mut.localKey,
            employee_id: row?.employee_id || '',
            origin_type: 'admin_manual',
            original_punch_at: mut.effective_punch_at,
            original_business_date: mut.effective_business_date,
            original_seq: 0,
            effective_punch_at: mut.effective_punch_at,
            effective_business_date: mut.effective_business_date,
            punch_status: 'active',
            is_time_edited: false,
            is_date_reassigned: false,
          });
        } else if (mut.punch_id && tempById.has(mut.punch_id)) {
          const cur = tempById.get(mut.punch_id)!;
          if (mut.type === 'edit_time' && mut.effective_punch_at) {
            tempById.set(mut.punch_id, { ...cur, effective_punch_at: mut.effective_punch_at });
          } else if (mut.type === 'move_date' && mut.effective_business_date) {
            tempById.set(mut.punch_id, { ...cur, effective_business_date: mut.effective_business_date });
          } else if (mut.type === 'ignore_duplicate') {
            tempById.set(mut.punch_id, { ...cur, punch_status: 'ignored_duplicate' });
          } else if (mut.type === 'delete') {
            tempById.set(mut.punch_id, { ...cur, punch_status: 'deleted' });
          } else if (mut.type === 'restore') {
            tempById.set(mut.punch_id, { ...cur, punch_status: 'active' });
          }
        }
      }

      const byDateMap: Record<string, PunchEventRecord[]> = {};
      for (const p of tempById.values()) {
        const dKey = String(p.effective_business_date).slice(0, 10);
        if (!byDateMap[dKey]) byDateMap[dKey] = [];
        byDateMap[dKey].push(p);
      }

      setDayConfigs((prev) => {
        const next = { ...prev };
        for (const d of dates) {
          const existingCfg = prev[d] || {
            status: baseAttendanceMap[d]?.status || 'Absent',
            shiftMultiplier: Number(baseAttendanceMap[d]?.shift_multiplier ?? 0),
            ignoreBreakGap: Boolean(baseAttendanceMap[d]?.ignore_break_gap),
          };
          const useGap = overrideContinuousGap !== undefined ? overrideContinuousGap : existingCfg.ignoreBreakGap;
          const isPunchFirst = d >= PUNCH_FIRST_CUTOVER_DATE;
          const m = computeShiftMetricsFromPunches(byDateMap[d] || [], {
            ignoreBreakGap: useGap,
            profile: isPunchFirst ? ruleProfile : null,
            graceMinutes,
          });
          next[d] = {
            status: m.suggestedStatus,
            shiftMultiplier: m.suggestedMultiplier,
            ignoreBreakGap: useGap,
            overtimeFlag: m.suggestedOvertimeFlag ?? null,
            overtimeReviewStatus: m.suggestedOvertimeFlag ? 'pending' : null,
          };
        }
        return next;
      });
    },
    [basePunches, baseAttendanceMap, row?.employee_id, ruleProfile, graceMinutes]
  );

  const stagePunchMove = (punch: PunchEventRecord, toDate: string, customReason?: string) => {
    const fromDate = String(punch.effective_business_date).slice(0, 10);
    if (fromDate === toDate) return;
    const mut: StagedMutation = {
      localKey: crypto.randomUUID(),
      type: 'move_date',
      punch_id: punch.id,
      effective_business_date: toDate,
      reason: customReason,
    };
    const next = [...stagedMutations, mut];
    setStagedMutations(next);
    markDatesTouchedAndRefreshSuggestions([fromDate, toDate], next);
  };

  const stagePunchStatusChange = (
    punch: PunchEventRecord,
    actionType: 'ignore_duplicate' | 'delete' | 'restore',
    customReason?: string
  ) => {
    const dayDate = String(punch.effective_business_date).slice(0, 10);
    const mut: StagedMutation = {
      localKey: crypto.randomUUID(),
      type: actionType,
      punch_id: punch.id,
      reason: customReason,
    };
    const next = [...stagedMutations, mut];
    setStagedMutations(next);
    markDatesTouchedAndRefreshSuggestions([dayDate], next);
  };

  const handleStageManualAdd = (colDate: string) => {
    const parsed = parsePunchTimeToken(addTimeStr);
    if (!parsed) {
      setError(t('people.attendance.reconcile.invalidTime'));
      return;
    }
    const physicalDate = addNextMorning ? addCalendarDaysIso(colDate, 1) : colDate;
    const isoTs = formatIstIsoTimestamp(physicalDate, parsed.hours24, parsed.minutes, 0);
    const mut: StagedMutation = {
      localKey: `temp-${crypto.randomUUID()}`,
      type: 'manual_add',
      effective_punch_at: isoTs,
      effective_business_date: colDate,
    };
    const next = [...stagedMutations, mut];
    setStagedMutations(next);
    setAddFormDate(null);
    markDatesTouchedAndRefreshSuggestions([colDate], next);
  };

  const handleStageEditTime = (punch: PunchEventRecord) => {
    const parsed = parsePunchTimeToken(editTimeStr);
    if (!parsed) {
      setError(t('people.attendance.reconcile.invalidTime'));
      return;
    }
    const colDate = String(punch.effective_business_date).slice(0, 10);
    const physicalDate = editNextMorning ? addCalendarDaysIso(colDate, 1) : colDate;
    const isoTs = formatIstIsoTimestamp(physicalDate, parsed.hours24, parsed.minutes, 0);

    // If modifying an unsaved manual punch directly, update it in place
    if (punch.id.startsWith('temp-')) {
      const next = stagedMutations.map((m) =>
        m.localKey === punch.id ? { ...m, effective_punch_at: isoTs } : m
      );
      setStagedMutations(next);
      setEditPunchId(null);
      markDatesTouchedAndRefreshSuggestions([colDate], next);
      return;
    }

    const mut: StagedMutation = {
      localKey: crypto.randomUUID(),
      type: 'edit_time',
      punch_id: punch.id,
      effective_punch_at: isoTs,
    };
    const next = [...stagedMutations, mut];
    setStagedMutations(next);
    setEditPunchId(null);
    markDatesTouchedAndRefreshSuggestions([colDate], next);
  };

  const handleStageNightShiftFixes = () => {
    if (nightStreakMoves.length === 0) return;
    const newMuts: StagedMutation[] = nightStreakMoves.map((mv) => ({
      localKey: crypto.randomUUID(),
      type: 'move_date',
      punch_id: mv.punchId,
      effective_business_date: mv.toDate,
      reason: mv.reason,
    }));
    const touched = Array.from(
      new Set(nightStreakMoves.flatMap((mv) => [mv.fromDate, mv.toDate]))
    );
    const next = [...stagedMutations, ...newMuts];
    setStagedMutations(next);
    markDatesTouchedAndRefreshSuggestions(touched, next);
    if (!reason.trim()) {
      setReason(t('people.attendance.reconcile.reasonChips.overnight'));
    }
    setActiveTab('timeline');
  };

  const handleSaveReconcile = async () => {
    if (!row) return;
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError(t('people.attendance.overrideModal.reasonRequired'));
      return;
    }

    setSaving(true);
    setError(null);

    try {
      // Build punch_mutations skipping temp-* unsaved updates unless manual_add
      const payloadMutations = stagedMutations.map((m) => ({
        type: m.type,
        punch_id: m.punch_id,
        effective_punch_at: m.effective_punch_at,
        effective_business_date: m.effective_business_date,
        reason: m.reason || cleanReason,
      }));

      const payloadUpdates = affectedDates.map((dDate) => {
        const dayCfg = dayConfigs[dDate] || {
          status: baseAttendanceMap[dDate]?.status || 'Absent',
          shiftMultiplier: Number(baseAttendanceMap[dDate]?.shift_multiplier ?? 0),
          ignoreBreakGap: Boolean(baseAttendanceMap[dDate]?.ignore_break_gap),
        };
        const dayMetrics = computeShiftMetricsFromPunches(punchesByDate[dDate] || [], {
          ignoreBreakGap: dayCfg.ignoreBreakGap,
          profile: dDate >= PUNCH_FIRST_CUTOVER_DATE ? ruleProfile : null,
          graceMinutes,
        });

        // Fallback to existing manual/master punch_in/out if no punch events exist on that date
        const fallbackMaster = baseAttendanceMap[dDate];
        const punchIn = dayMetrics.firstPunch12h ?? fallbackMaster?.punch_in ?? null;
        const punchOut = dayMetrics.lastPunch12h ?? fallbackMaster?.punch_out ?? null;
        const workingHours =
          dayMetrics.activeCount >= 2
            ? dayMetrics.workingHoursFormatted
            : fallbackMaster?.working_hours || dayMetrics.workingHoursFormatted;
        const breakHours =
          dayMetrics.activeCount >= 2
            ? dayMetrics.breakHoursFormatted
            : fallbackMaster?.break_hours || '0h 0m';

        return {
          business_date: dDate,
          status: dayCfg.status,
          shift_multiplier: dayCfg.shiftMultiplier,
          punch_in: punchIn,
          punch_out: punchOut,
          working_hours: workingHours,
          break_hours: breakHours,
          ignore_break_gap: dayCfg.ignoreBreakGap,
          overtime_flag: dayCfg.overtimeFlag ?? fallbackMaster?.overtime_flag ?? null,
          overtime_review_status:
            dayCfg.overtimeReviewStatus ?? fallbackMaster?.overtime_review_status ?? null,
          reason: cleanReason,
        };
      });

      const res = await fetch('/api/people/attendance/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employee_id: row.employee_id,
          punch_mutations: payloadMutations,
          attendance_updates: payloadUpdates,
          reason: cleanReason,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not save changes.');
      }

      onSaved({
        closedMonthsSkipped: data.closedMonthsSkipped || [],
        updatedDates: data.updatedAttendanceDates || affectedDates,
      });
      onClose();
    } catch (err: any) {
      setError(localizeErrorMessage(err, t, 'errors.generic'));
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen || !row) return null;

  const renderProvenanceBadge = (p: PunchEventRecord) => {
    if (p.punch_status === 'ignored_duplicate') {
      return (
        <Badge className="bg-stone-100 text-stone-600 border-stone-300 text-[10px] font-semibold">
          {t('people.attendance.reconcile.provenance.ignoredDup')}
        </Badge>
      );
    }
    if (p.punch_status === 'deleted') {
      return (
        <Badge className="bg-rose-50 text-rose-700 border-rose-200 text-[10px] font-semibold">
          {t('people.attendance.reconcile.provenance.deleted')}
        </Badge>
      );
    }
    if (p.origin_type === 'admin_manual') {
      return (
        <Badge className="bg-sky-50 text-sky-800 border-sky-200 text-[10px] font-semibold gap-1">
          <UserPlus className="h-2.5 w-2.5" />
          {t('people.attendance.reconcile.provenance.adminAdded')}
        </Badge>
      );
    }
    if (p.is_date_reassigned) {
      return (
        <Badge className="bg-amber-50 text-amber-900 border-amber-300 text-[10px] font-semibold">
          {t('people.attendance.reconcile.provenance.movedFrom', {
            date: formatShortCalendarDate(p.original_business_date, shortLocale),
          })}
        </Badge>
      );
    }
    if (p.is_time_edited) {
      return (
        <Badge className="bg-purple-50 text-purple-800 border-purple-200 text-[10px] font-semibold">
          {t('people.attendance.reconcile.provenance.editedOrig', {
            time: formatIsoToIstTime12h(p.original_punch_at),
          })}
        </Badge>
      );
    }
    return (
      <Badge className="bg-emerald-50 text-emerald-800 border-emerald-200 text-[10px] font-semibold gap-1">
        <Fingerprint className="h-2.5 w-2.5" />
        {t('people.attendance.reconcile.provenance.biometric')}
      </Badge>
    );
  };

  const renderDayColumn = (colDate: string, labelTitle: string, isPrimary: boolean) => {
    const colPunches = punchesByDate[colDate] || [];
    const colPrev = addCalendarDaysIso(colDate, -1);
    const colNext = addCalendarDaysIso(colDate, 1);
    const metrics = computeShiftMetricsFromPunches(colPunches, {
      ignoreBreakGap: dayConfigs[colDate]?.ignoreBreakGap ?? baseAttendanceMap[colDate]?.ignore_break_gap,
    });
    const isAddingHere = addFormDate === colDate;

    return (
      <div
        className={`rounded-xl border flex flex-col justify-between ${
          isPrimary
            ? 'border-amber-300 bg-amber-50/20 shadow-xs'
            : 'border-stone-200 bg-stone-50/40'
        }`}
      >
        <div className="p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-stone-200/70">
            <div>
              <div className={`text-xs font-bold ${isPrimary ? 'text-amber-950' : 'text-stone-700'}`}>
                {labelTitle}
              </div>
              <div className="text-[11px] font-mono text-stone-500">
                {colDate}
              </div>
            </div>
            <div className="text-right">
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-stone-200 text-[10px] font-mono font-bold text-stone-800">
                {metrics.workingHoursFormatted}
              </span>
            </div>
          </div>

          {colPunches.length === 0 ? (
            <p className="text-[11px] text-stone-400 italic py-4 text-center">
              {t('people.attendance.reconcile.noPunches')}
            </p>
          ) : (
            <div className="space-y-2">
              {colPunches.map((p) => {
                const isInactive = p.punch_status !== 'active';
                const time12h = formatIsoToIstTime12h(p.effective_punch_at);
                const physCalDate = getIstCalendarDate(p.effective_punch_at);
                const isNextDayTs = physCalDate > colDate;
                const isEditingThis = editPunchId === p.id;

                return (
                  <div
                    key={p.id}
                    className={`rounded-lg border p-2 space-y-1.5 transition-colors ${
                      isInactive
                        ? 'bg-stone-100/70 border-stone-200 opacity-75'
                        : 'bg-white border-stone-200 shadow-2xs'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`text-sm font-mono font-black ${
                              isInactive ? 'line-through text-stone-500' : 'text-stone-900'
                            }`}
                          >
                            {time12h}
                          </span>
                          {isNextDayTs && (
                            <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">
                              +1d
                            </span>
                          )}
                        </div>
                        {renderProvenanceBadge(p)}
                      </div>
                    </div>

                    {isEditingThis ? (
                      <div className="pt-1.5 border-t border-stone-100 space-y-2">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="time"
                            value={editTimeStr}
                            onChange={(e) => setEditTimeStr(e.target.value)}
                            className="rounded border border-stone-300 px-2 py-1 text-xs font-mono bg-white"
                          />
                          <button
                            type="button"
                            onClick={() => setEditNextMorning((v) => !v)}
                            className={`px-2 py-1 rounded border text-[10px] font-semibold cursor-pointer ${
                              editNextMorning
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-stone-100 text-stone-700 border-stone-300'
                            }`}
                          >
                            {editNextMorning
                              ? t('people.attendance.reconcile.nextMorningOption', {
                                  date: formatShortCalendarDate(colNext, shortLocale),
                                })
                              : t('people.attendance.reconcile.sameDayOption', {
                                  date: formatShortCalendarDate(colDate, shortLocale),
                                })}
                          </button>
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditPunchId(null)}
                            className="h-6 px-2 text-[10px]"
                          >
                            {t('people.attendance.overrideModal.cancel')}
                          </Button>
                          <Button
                            type="button"
                            variant="amber"
                            size="sm"
                            onClick={() => handleStageEditTime(p)}
                            className="h-6 px-2 text-[10px]"
                          >
                            {t('people.attendance.reconcile.applyTimeBtn')}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1 pt-1">
                        {p.punch_status === 'active' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => stagePunchMove(p, colPrev)}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-stone-100 hover:bg-stone-200 text-stone-700 text-[10px] font-semibold cursor-pointer"
                            >
                              <ArrowLeft className="h-2.5 w-2.5" />
                              <span>{t('people.attendance.reconcile.movePrevBtn').replace(/^←\s*/, '')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => stagePunchMove(p, colNext)}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-stone-100 hover:bg-stone-200 text-stone-700 text-[10px] font-semibold cursor-pointer"
                            >
                              <span>{t('people.attendance.reconcile.moveNextBtn').replace(/\s*→$/, '')}</span>
                              <ArrowRight className="h-2.5 w-2.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditPunchId(p.id);
                                setEditTimeStr(toIstHhMm24(p.effective_punch_at));
                                setEditNextMorning(isNextDayTs);
                              }}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-stone-100 hover:bg-amber-100 text-stone-700 text-[10px] font-semibold cursor-pointer"
                            >
                              <Edit2 className="h-2.5 w-2.5" />
                              <span>{t('people.attendance.reconcile.editTimeBtn')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => stagePunchStatusChange(p, 'ignore_duplicate')}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-stone-100 hover:bg-amber-100 text-stone-700 text-[10px] font-semibold cursor-pointer"
                            >
                              <Ban className="h-2.5 w-2.5" />
                              <span>{t('people.attendance.reconcile.ignoreDupBtn')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => stagePunchStatusChange(p, 'delete')}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 text-[10px] font-semibold cursor-pointer"
                            >
                              <Trash2 className="h-2.5 w-2.5" />
                              <span>{t('people.attendance.reconcile.deletePunchBtn')}</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => stagePunchStatusChange(p, 'restore')}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-semibold cursor-pointer"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            <span>{t('people.attendance.reconcile.restorePunchBtn')}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Add Manual Punch Footer inside column */}
        <div className="p-2.5 border-t border-stone-200/70 bg-white/60 rounded-b-xl">
          {isAddingHere ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="time"
                  value={addTimeStr}
                  onChange={(e) => setAddTimeStr(e.target.value)}
                  aria-label={t('people.attendance.reconcile.punchTimeLabel')}
                  className="rounded border border-stone-300 px-2 py-1 text-xs font-mono bg-white"
                />
                <button
                  type="button"
                  onClick={() => setAddNextMorning((v) => !v)}
                  className={`px-2 py-1 rounded border text-[10px] font-semibold cursor-pointer ${
                    addNextMorning
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-stone-100 text-stone-700 border-stone-300'
                  }`}
                >
                  {addNextMorning
                    ? t('people.attendance.reconcile.nextMorningOption', {
                        date: formatShortCalendarDate(colNext, shortLocale),
                      })
                    : t('people.attendance.reconcile.sameDayOption', {
                        date: formatShortCalendarDate(colDate, shortLocale),
                      })}
                </button>
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setAddFormDate(null)}
                  className="h-7 px-2 text-[11px]"
                >
                  {t('people.attendance.overrideModal.cancel')}
                </Button>
                <Button
                  type="button"
                  variant="amber"
                  size="sm"
                  onClick={() => handleStageManualAdd(colDate)}
                  className="h-7 px-2.5 text-[11px]"
                >
                  {t('people.attendance.reconcile.savePunchBtn')}
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setAddFormDate(colDate);
                setAddTimeStr('09:00');
                setAddNextMorning(false);
              }}
              className="w-full py-1.5 rounded-lg border border-dashed border-stone-300 hover:border-amber-400 hover:bg-amber-50/40 text-[11px] font-semibold text-stone-700 flex items-center justify-center gap-1 cursor-pointer transition-colors"
            >
              <Plus className="h-3 w-3 text-amber-600" />
              <span>{t('people.attendance.reconcile.addManualPunch').replace(/^\+\s*/, '')}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reconcile-modal-title"
    >
      <div className="bg-white rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl w-full max-w-5xl max-h-[95vh] flex flex-col overflow-hidden">
        {/* Sticky Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-stone-100 bg-stone-50 shrink-0">
          <div className="min-w-0">
            <h2 id="reconcile-modal-title" className="text-sm sm:text-base font-bold text-stone-900 flex items-center gap-2 truncate">
              <Clock className="h-4 w-4 text-amber-600 shrink-0" />
              <span>{t('people.attendance.reconcile.title')}</span>
            </h2>
            <p className="text-[11px] text-stone-600 mt-0.5 flex flex-wrap items-center gap-2">
              <span className="font-bold text-stone-900">
                {locale === 'hi' && (row as any).name_hi ? (row as any).name_hi : row.name}
              </span>
              {row.petpooja_emp_id && (
                <span className="font-mono text-stone-500">#{row.petpooja_emp_id}</span>
              )}
              <span className="text-stone-400 hidden sm:inline">•</span>
              <span className="text-stone-500 hidden sm:inline">
                {t('people.attendance.reconcile.subtitle')}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => setModalDate((d) => addCalendarDaysIso(d, -1))}
              className="h-8 px-2 text-xs gap-1"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('people.attendance.reconcile.prevDayBtn')}</span>
            </Button>
            <span className="px-2.5 py-1 rounded-lg bg-white border border-stone-200 text-xs font-mono font-bold text-stone-900">
              {modalDate}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => setModalDate((d) => addCalendarDaysIso(d, 1))}
              className="h-8 px-2 text-xs gap-1"
            >
              <span className="hidden sm:inline">{t('people.attendance.reconcile.nextDayBtn')}</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('people.attendance.close')}
              className="ml-1 text-stone-400 hover:text-stone-700 p-1.5 rounded-lg hover:bg-stone-200/70 transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div
          role="tablist"
          onKeyDown={(e) => handleTabListKeyDown(e, ['timeline', 'nightHelper', 'audit'] as const, activeTab, setActiveTab)}
          className="px-4 pt-2 border-b border-stone-200 bg-white flex items-center gap-2 overflow-x-auto scrollbar-none shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'timeline'}
            onClick={() => setActiveTab('timeline')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'timeline'
                ? 'border-amber-600 text-amber-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            {t('people.attendance.reconcile.timelineTab')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'nightHelper'}
            onClick={() => setActiveTab('nightHelper')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'nightHelper'
                ? 'border-amber-600 text-amber-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <Moon className="h-3.5 w-3.5" />
            <span>
              {t('people.attendance.reconcile.nightHelperTab', { count: nightStreakMoves.length })}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'audit'}
            onClick={() => setActiveTab('audit')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'audit'
                ? 'border-amber-600 text-amber-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>
              {t('people.attendance.reconcile.auditTab', {
                count: punchAuditLogs.length + overrideLogs.length,
              })}
            </span>
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 overflow-y-auto space-y-4 flex-1">
          {error && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {affectedClosedMonths.length > 0 && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
              <span>
                {t('people.attendance.reconcile.closedMonthWarning', {
                  months: affectedClosedMonths.join(', '),
                })}
              </span>
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-xs text-stone-500 flex items-center justify-center gap-2">
              <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
              <span>{t('people.attendance.loadingDaily')}</span>
            </div>
          ) : (
            <>
              {/* TAB 1: 3-DAY ROLLING TIMELINE */}
              {activeTab === 'timeline' && (
                <div className="space-y-4">
                  {/* One-click Discrepancy Quick-Fix Suggestions */}
                  {selectedDayEval.issueCount > 0 && (
                    <div className="p-3 rounded-xl border border-amber-200 bg-amber-50/70 space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {selectedDayEval.issueCodes.map((code) => (
                          <span
                            key={code}
                            className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300"
                          >
                            {t(`people.attendance.issueBadges.${code}`)}
                          </span>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {selectedDayEval.issues.map((iss, idx) => {
                          if (iss.suggestedIgnoreIds && iss.suggestedIgnoreIds.length > 0) {
                            return (
                              <Button
                                key={`ignore-${idx}`}
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  const newMuts: StagedMutation[] = iss.suggestedIgnoreIds!.map((id) => ({
                                    localKey: crypto.randomUUID(),
                                    type: 'ignore_duplicate',
                                    punch_id: id,
                                  }));
                                  const next = [...stagedMutations, ...newMuts];
                                  setStagedMutations(next);
                                  markDatesTouchedAndRefreshSuggestions([modalDate], next);
                                  if (!reason.trim()) {
                                    setReason(t('people.attendance.reconcile.reasonChips.doublePunch'));
                                  }
                                }}
                                className="h-7 text-[11px] bg-white border-amber-300 text-amber-900 hover:bg-amber-100"
                              >
                                {t('people.attendance.reconcile.quickFix.ignoreRapid', {
                                  count: iss.suggestedIgnoreIds.length,
                                })}
                              </Button>
                            );
                          }
                          if (iss.suggestedMove) {
                            const mv = iss.suggestedMove;
                            return (
                              <Button
                                key={`mv-${idx}`}
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  const targetPunch = workingPunches.find((x) => x.id === mv.punchId);
                                  if (targetPunch) {
                                    stagePunchMove(targetPunch, mv.toDate);
                                    if (!reason.trim()) {
                                      setReason(t('people.attendance.reconcile.reasonChips.overnight'));
                                    }
                                  }
                                }}
                                className="h-7 text-[11px] bg-white border-amber-300 text-amber-900 hover:bg-amber-100"
                              >
                                {t('people.attendance.reconcile.quickFix.moveOvernight', {
                                  time: mv.punchTime12h,
                                  from: formatShortCalendarDate(mv.fromDate, shortLocale),
                                  to: formatShortCalendarDate(mv.toDate, shortLocale),
                                })}
                              </Button>
                            );
                          }
                          if (iss.code === 'POTENTIAL_1_5P' || iss.code === 'POTENTIAL_2P') {
                            return (
                              <div key={`ot-${idx}`} className="flex flex-wrap items-center gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setTouchedDates((prev) => Array.from(new Set([...prev, modalDate])).sort());
                                    setDayConfigs((prev) => ({
                                      ...prev,
                                      [modalDate]: {
                                        status: '1.5P',
                                        shiftMultiplier: 1.5,
                                        ignoreBreakGap: prev[modalDate]?.ignoreBreakGap ?? false,
                                        overtimeFlag: iss.code as OvertimeFlag,
                                        overtimeReviewStatus: 'approved_1_5p',
                                      },
                                    }));
                                    setReason(t('people.attendance.reconcile.overtimeReview.reason15p'));
                                  }}
                                  className="h-7 text-[11px] bg-indigo-50 border-indigo-300 text-indigo-900 hover:bg-indigo-100 font-semibold"
                                >
                                  {t('people.attendance.reconcile.quickFix.approve15p')}
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setTouchedDates((prev) => Array.from(new Set([...prev, modalDate])).sort());
                                    setDayConfigs((prev) => ({
                                      ...prev,
                                      [modalDate]: {
                                        status: '2P',
                                        shiftMultiplier: 2.0,
                                        ignoreBreakGap: prev[modalDate]?.ignoreBreakGap ?? false,
                                        overtimeFlag: iss.code as OvertimeFlag,
                                        overtimeReviewStatus: 'approved_2p',
                                      },
                                    }));
                                    setReason(t('people.attendance.reconcile.overtimeReview.reason2p'));
                                  }}
                                  className="h-7 text-[11px] bg-purple-50 border-purple-300 text-purple-900 hover:bg-purple-100 font-semibold"
                                >
                                  {t('people.attendance.reconcile.quickFix.approve2p')}
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setTouchedDates((prev) => Array.from(new Set([...prev, modalDate])).sort());
                                    setDayConfigs((prev) => ({
                                      ...prev,
                                      [modalDate]: {
                                        status: 'FD',
                                        shiftMultiplier: 1.0,
                                        ignoreBreakGap: prev[modalDate]?.ignoreBreakGap ?? false,
                                        overtimeFlag: iss.code as OvertimeFlag,
                                        overtimeReviewStatus: 'kept_1p',
                                      },
                                    }));
                                    setReason(t('people.attendance.reconcile.overtimeReview.reasonKeep1p'));
                                  }}
                                  className="h-7 text-[11px] bg-white border-emerald-300 text-emerald-900 hover:bg-emerald-50 font-semibold"
                                >
                                  {t('people.attendance.reconcile.quickFix.keep1p')}
                                </Button>
                              </div>
                            );
                          }
                          if (iss.code === 'LONG_BREAK') {
                            return (
                              <Button
                                key={`gap-${idx}`}
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  markDatesTouchedAndRefreshSuggestions([modalDate], stagedMutations, true);
                                  if (!reason.trim()) {
                                    setReason(t('people.attendance.reconcile.reasonChips.extendedShift'));
                                  }
                                }}
                                className="h-7 text-[11px] bg-white border-amber-300 text-amber-900 hover:bg-amber-100"
                              >
                                {t('people.attendance.reconcile.quickFix.continuousWork')}
                              </Button>
                            );
                          }
                          return null;
                        })}
                      </div>
                    </div>
                  )}

                  {/* Mobile Day Switcher Pills (< lg) */}
                  <div className="grid grid-cols-3 gap-1.5 lg:hidden">
                    {(['prev', 'curr', 'next'] as const).map((tabKey) => {
                      const dVal = tabKey === 'prev' ? prevDate : tabKey === 'curr' ? modalDate : nextDate;
                      const dLabel = formatShortCalendarDate(dVal, shortLocale);
                      const lbl =
                        tabKey === 'prev'
                          ? t('people.attendance.reconcile.yesterdayCol', { date: dLabel })
                          : tabKey === 'curr'
                          ? t('people.attendance.reconcile.selectedCol', { date: dLabel })
                          : t('people.attendance.reconcile.tomorrowCol', { date: dLabel });
                      return (
                        <button
                          key={tabKey}
                          type="button"
                          onClick={() => setMobileDayFocus(tabKey)}
                          className={`px-2 py-1.5 rounded-lg border text-[11px] font-semibold text-center cursor-pointer ${
                            mobileDayFocus === tabKey
                              ? 'bg-amber-600 text-white border-amber-600'
                              : 'bg-stone-50 text-stone-700 border-stone-200'
                          }`}
                        >
                          <div className="truncate">{lbl}</div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Desktop 3-Column Timeline + Mobile Selected Column */}
                  <div className="hidden lg:grid lg:grid-cols-3 gap-3">
                    {renderDayColumn(prevDate, t('people.attendance.reconcile.yesterdayCol', { date: formatShortCalendarDate(prevDate, shortLocale) }), false)}
                    {renderDayColumn(modalDate, t('people.attendance.reconcile.selectedCol', { date: formatShortCalendarDate(modalDate, shortLocale) }), true)}
                    {renderDayColumn(nextDate, t('people.attendance.reconcile.tomorrowCol', { date: formatShortCalendarDate(nextDate, shortLocale) }), false)}
                  </div>
                  <div className="lg:hidden">
                    {mobileDayFocus === 'prev' &&
                      renderDayColumn(prevDate, t('people.attendance.reconcile.yesterdayCol', { date: formatShortCalendarDate(prevDate, shortLocale) }), false)}
                    {mobileDayFocus === 'curr' &&
                      renderDayColumn(modalDate, t('people.attendance.reconcile.selectedCol', { date: formatShortCalendarDate(modalDate, shortLocale) }), true)}
                    {mobileDayFocus === 'next' &&
                      renderDayColumn(nextDate, t('people.attendance.reconcile.tomorrowCol', { date: formatShortCalendarDate(nextDate, shortLocale) }), false)}
                  </div>
                </div>
              )}

              {/* TAB 2: 7-DAY NIGHT SHIFT HELPER */}
              {activeTab === 'nightHelper' && (
                <div className="space-y-3">
                  {nightStreakMoves.length === 0 ? (
                    <div className="p-6 rounded-xl border border-stone-200 bg-stone-50 text-center text-xs text-stone-500 flex flex-col items-center gap-2">
                      <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                      <span>{t('people.attendance.reconcile.nightHelperEmpty')}</span>
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/50 space-y-3">
                      <p className="text-xs font-semibold text-amber-950">
                        {t('people.attendance.reconcile.nightHelperDesc', { count: nightStreakMoves.length })}
                      </p>
                      <div className="divide-y divide-amber-200/70 rounded-lg border border-amber-200 bg-white">
                        {nightStreakMoves.map((mv) => (
                          <div
                            key={mv.punchId}
                            className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-stone-900">{mv.punchTime12h}</span>
                              <span className="text-stone-500">
                                {formatShortCalendarDate(mv.fromDate, shortLocale)} →{' '}
                                {formatShortCalendarDate(mv.toDate, shortLocale)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                      <Button
                        type="button"
                        variant="amber"
                        size="sm"
                        onClick={handleStageNightShiftFixes}
                        className="font-semibold"
                      >
                        {t('people.attendance.reconcile.stageNightFixes', {
                          count: nightStreakMoves.length,
                        })}
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: CHANGE HISTORY / AUDIT LOG */}
              {activeTab === 'audit' && (
                <div className="space-y-3">
                  {punchAuditLogs.length === 0 && overrideLogs.length === 0 ? (
                    <div className="p-6 rounded-xl border border-stone-200 bg-stone-50 text-center text-xs text-stone-500">
                      {t('people.attendance.reconcile.auditEmpty')}
                    </div>
                  ) : (
                    <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white">
                      {punchAuditLogs.map((log: any) => (
                        <div key={log.id} className="p-3 text-xs space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-stone-900 uppercase text-[10px] tracking-wider px-2 py-0.5 rounded bg-stone-100 border border-stone-200">
                              {log.action}
                            </span>
                            <span className="text-[11px] font-mono text-stone-400">
                              {new Date(log.created_at).toLocaleString()}
                            </span>
                          </div>
                          <p className="text-stone-700 font-medium">{log.reason}</p>
                        </div>
                      ))}
                      {overrideLogs.map((ov: any) => (
                        <div key={ov.id} className="p-3 text-xs space-y-1 bg-amber-50/20">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-amber-900 text-[10px] px-2 py-0.5 rounded bg-amber-100 border border-amber-200">
                              {ov.business_date} · {ov.old_status || '—'} → {ov.new_status}
                            </span>
                            <span className="text-[11px] font-mono text-stone-400">
                              {new Date(ov.created_at).toLocaleString()}
                            </span>
                          </div>
                          <p className="text-stone-700">{ov.reason}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* PER-AFFECTED-DAY LIVE SHIFT & DOUBLE-SHIFT RECONCILIATION PANEL */}
              <div className="pt-3 border-t border-stone-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                    {t('people.attendance.reconcile.affectedDaysTitle', { count: affectedDates.length })}
                  </h3>
                  {stagedMutations.length > 0 && (
                    <Badge className="bg-amber-100 text-amber-900 border-amber-300 text-[11px] font-semibold">
                      {t('people.attendance.reconcile.stagedCount', { count: stagedMutations.length })}
                    </Badge>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2.5">
                  {affectedDates.map((dDate) => {
                    const cfg = dayConfigs[dDate] || {
                      status: baseAttendanceMap[dDate]?.status || 'Absent',
                      shiftMultiplier: Number(baseAttendanceMap[dDate]?.shift_multiplier ?? 0),
                      ignoreBreakGap: Boolean(baseAttendanceMap[dDate]?.ignore_break_gap),
                    };
                    const m = computeShiftMetricsFromPunches(punchesByDate[dDate] || [], {
                      ignoreBreakGap: cfg.ignoreBreakGap,
                    });
                    const selectedPreset = presetKeyFromRecord(cfg.status, cfg.shiftMultiplier);

                    return (
                      <div
                        key={dDate}
                        className="rounded-xl border border-stone-200 bg-stone-50/60 p-3 space-y-2.5"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-1">
                            <div className="font-mono font-bold text-xs text-stone-900">
                              {formatShortCalendarDate(dDate, shortLocale)} ({dDate})
                            </div>
                            <div className="flex flex-wrap items-center gap-3 text-[11px] text-stone-600">
                              <span>
                                {t('people.attendance.reconcile.firstPunch')}:{' '}
                                <strong className="font-mono text-stone-900">
                                  {m.firstPunch12h || baseAttendanceMap[dDate]?.punch_in || '—'}
                                </strong>
                              </span>
                              <span>
                                {t('people.attendance.reconcile.lastPunch')}:{' '}
                                <strong className="font-mono text-stone-900">
                                  {m.lastPunch12h || baseAttendanceMap[dDate]?.punch_out || '—'}
                                </strong>
                              </span>
                              <span>
                                {t('people.attendance.reconcile.netWorking')}:{' '}
                                <strong className="font-mono text-emerald-800">
                                  {m.workingHoursFormatted}
                                </strong>
                              </span>
                              <span>
                                {t('people.attendance.reconcile.breakHours')}:{' '}
                                <strong className="font-mono text-stone-800">
                                  {m.breakHoursFormatted}
                                </strong>
                              </span>
                            </div>
                          </div>

                          <div className="w-full sm:w-56 shrink-0">
                            <SearchableSelect
                              size="sm"
                              searchable={false}
                              aria-label={t('people.attendance.reconcile.statusAndCredit')}
                              value={selectedPreset}
                              onChange={(val) => {
                                const found = CREDIT_PRESETS.find((cp) => cp.key === val);
                                if (!found) return;
                                setTouchedDates((prev) => Array.from(new Set([...prev, dDate])).sort());
                                const existingFlag = cfg.overtimeFlag ?? baseAttendanceMap[dDate]?.overtime_flag ?? null;
                                const nextOtReview: OvertimeReviewStatus = existingFlag
                                  ? found.mult >= 1.9
                                    ? 'approved_2p'
                                    : found.mult >= 1.45
                                    ? 'approved_1_5p'
                                    : 'kept_1p'
                                  : cfg.overtimeReviewStatus ?? null;
                                setDayConfigs((prev) => ({
                                  ...prev,
                                  [dDate]: {
                                    ...cfg,
                                    status: found.status,
                                    shiftMultiplier: found.mult,
                                    overtimeReviewStatus: nextOtReview,
                                  },
                                }));
                              }}
                              options={CREDIT_PRESETS.map((cp) => ({
                                value: cp.key,
                                label: t(cp.labelKey),
                              }))}
                            />
                          </div>
                        </div>

                        <label className="inline-flex items-center gap-2 text-[11px] text-stone-700 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={cfg.ignoreBreakGap}
                            onChange={(e) => {
                              const nextGap = e.target.checked;
                              const updatedMetrics = computeShiftMetricsFromPunches(
                                punchesByDate[dDate] || [],
                                {
                                  ignoreBreakGap: nextGap,
                                  profile: dDate >= PUNCH_FIRST_CUTOVER_DATE ? ruleProfile : null,
                                  graceMinutes,
                                }
                              );
                              setTouchedDates((prev) => Array.from(new Set([...prev, dDate])).sort());
                              setDayConfigs((prev) => ({
                                ...prev,
                                [dDate]: {
                                  status: nextGap ? updatedMetrics.suggestedStatus : cfg.status,
                                  shiftMultiplier: nextGap ? updatedMetrics.suggestedMultiplier : cfg.shiftMultiplier,
                                  ignoreBreakGap: nextGap,
                                  overtimeFlag: nextGap
                                    ? updatedMetrics.suggestedOvertimeFlag ?? cfg.overtimeFlag ?? null
                                    : cfg.overtimeFlag ?? null,
                                  overtimeReviewStatus: nextGap && updatedMetrics.suggestedOvertimeFlag
                                    ? 'pending'
                                    : cfg.overtimeReviewStatus ?? null,
                                },
                              }));
                            }}
                            className="rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                          />
                          <span>{t('people.attendance.reconcile.continuousWorkLabel')}</span>
                        </label>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Reason Chips + Input */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-stone-800">
                  {t('people.attendance.reconcile.reasonLabel')}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(['overnight', 'doublePunch', 'extendedShift', 'missingPunch', 'wrongDate'] as const).map(
                    (chipKey) => {
                      const chipText = t(`people.attendance.reconcile.reasonChips.${chipKey}`);
                      return (
                        <button
                          key={chipKey}
                          type="button"
                          onClick={() => setReason(chipText)}
                          className="px-2.5 py-1 rounded-full border border-stone-200 bg-stone-50 hover:bg-amber-50 hover:border-amber-300 text-[11px] font-medium text-stone-700 cursor-pointer transition-colors"
                        >
                          {chipText}
                        </button>
                      );
                    }
                  )}
                </div>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t('people.attendance.reconcile.reasonPlaceholder')}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs text-stone-900 focus:outline-none focus:border-amber-500"
                />
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-stone-100 bg-stone-50 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={onClose}
          >
            {t('people.attendance.overrideModal.cancel')}
          </Button>
          <Button
            type="button"
            variant="amber"
            size="sm"
            disabled={saving || loading}
            onClick={handleSaveReconcile}
            className="font-semibold gap-1.5"
          >
            {saving && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
            <span>
              {saving
                ? t('people.attendance.reconcile.saving')
                : t('people.attendance.reconcile.saveReconcile')}
            </span>
          </Button>
        </div>
      </div>
    </div>
  );
}
