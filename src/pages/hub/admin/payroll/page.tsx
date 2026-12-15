import { useState, useEffect, useRef, Fragment } from 'react';
import AdminLayout from '@/pages/hub/components/AdminLayout';
import InfoHint from '@/pages/hub/components/InfoHint';
import Avatar from '@/pages/hub/components/Avatar';
import { supabase } from '@/lib/supabase';
import { useHubAuth as useAuth } from '@/hooks/useHubAuth';
import { useDemo } from '@/contexts/DemoContext';
import { FULL_MONTHS, getPeriods, fmtCurrency as fmt, getNextPayrollCutoff, localToday } from '@/lib/formatUtils';
import { logAudit } from '@/lib/audit';
import { createHubNotifications } from '@/lib/hubNotifications';
import { NOTICE_DECISIONS } from '@/lib/noticeToExplain';
import { getSetting, setSetting } from '@/lib/settings';
import { DEMO_PAYOUTS, DEMO_CONTRACTORS } from '@/lib/demoData';
import { computeFixedAccrual, computeSplitFixedAccrual, deriveHoursPerDay, isAutoPayrollUser, isScheduledWorkday, mergeLiveAttendanceIntoDailyHours, standardMonthlyHours } from '@/lib/payrollUtils';

interface Contractor {
  id: string;
  full_name: string;
  role?: string | null;
  avatar_url: string | null;
  department: string | null;
  currency: string;
  payment_type: 'hourly' | 'fixed' | 'fixed_flexible';
  hourly_rate: number | null;
  monthly_rate: number | null;
  start_date: string | null;
  work_days: string[] | null;
  shift_start?: string | null;
  shift_end?: string | null;
  payment_method?: string | null;
  bank_name?: string | null;
  bank_account_name?: string | null;
  bank_account_number?: string | null;
  bank_account_type?: string | null;
}

interface RateEntry {
  effective_date: string;
  payment_type: string;
  hourly_rate: number | null;
  monthly_rate: number | null;
}

interface DayHours {
  date: string;
  billed: number;     // hours_capped — what they're paid for
  overtime: number;   // overtime_hours
  leave?: boolean;    // credited from approved paid time off, not worked
}

interface PayRow {
  contractor: Contractor;
  hours: number;
  cappedHours: number;
  overtimeHours: number;
  overtimePay: number;
  derivedHourlyRate: number;
  pay: number;
  payOriginalCurrency?: number;
  days: number;
  dailyBreakdown: DayHours[];
  prorated: boolean;
  proratedNote?: string;
  noRateOnFile?: boolean;
  accruing?: boolean;
  accrualDays?: number;
  accrualTotal?: number;
}

// "2026-06-18" → "Wed, Jun 18"
const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function formatDayLabel(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00');
  const [, m, day] = dateStr.split('-');
  return `${DAY_ABBR[d.getDay()]}, ${MONTH_ABBR[Number(m) - 1]} ${Number(day)}`;
}

// Per-day hours breakdown shown when a payroll row is expanded — the days worked
// this period and the hours logged on each (plus any overtime).
// 7.99 → "7h 59m": one decimal rounded short days up to "8.0h" and hid the missing minutes
function formatHoursMinutes(hours: number) {
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function DailyBreakdownPanel({ days, fullDay }: { days: DayHours[]; fullDay: number }) {
  if (days.length === 0) {
    return <p className="text-xs text-gray-400 py-2">No daily hours logged this period.</p>;
  }
  return (
    <div className="space-y-1">
      {days.map((d) => (
        <div key={d.date} className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-md bg-gray-50">
          <span className="font-medium text-gray-600">{formatDayLabel(d.date)}</span>
          <span className="flex items-center gap-2 tabular-nums">
            {d.leave && <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full">Paid leave</span>}
            <span className={Math.round(d.billed * 60) < Math.round(fullDay * 60) && !d.leave ? 'text-amber-700 font-medium' : 'text-gray-700'}>
              {formatHoursMinutes(d.billed)}
            </span>
            {d.overtime > 0 && <span className="text-violet-700 font-medium">+{formatHoursMinutes(d.overtime)} OT</span>}
          </span>
        </div>
      ))}
    </div>
  );
}


export default function AdminPayrollPage() {
  const { hubUser } = useAuth();
  const { isDemo } = useDemo();
  const isOwner = isDemo ? true : (hubUser as any)?.role === 'owner';

  const periods = getPeriods();
  const lastPeriod = periods[periods.length - 1];
  // If the period just rolled over today, default to the previous period so
  // in-progress payroll work from the prior cutoff isn't hidden.
  const todayStr = localToday();
  const defaultPeriod = lastPeriod.start === todayStr && periods.length >= 2
    ? periods[periods.length - 2]
    : lastPeriod;

  const years = [...new Set(periods.map(p => p.start.slice(0, 4)))];
  const [selectedYear, setSelectedYear] = useState(defaultPeriod.start.slice(0, 4));
  const [closedPeriods, setClosedPeriods] = useState<Set<string>>(new Set());

  const monthsInYear = [...new Set(
    periods.filter(p => p.start.startsWith(selectedYear))
      .map(p => p.start.slice(0, 7))
  )];
  const [selectedMonth, setSelectedMonth] = useState(defaultPeriod.start.slice(0, 7));

  const periodsInMonth = periods.filter(p => p.start.startsWith(selectedMonth));
  const [selectedPeriod, setSelectedPeriod] = useState(defaultPeriod);
  const [openingNextPeriod, setOpeningNextPeriod] = useState(false);
  // Which period is currently open for employees (the active_payroll_period
  // setting) — used to hide "Open <next period>" once that period is open.
  const [activePeriodStart, setActivePeriodStart] = useState('');
  // A period is archived if its batch was formally closed, or if it predates
  // the currently open period — old periods finished before the close
  // workflow existed have no hub_payroll_batches row.
  const isArchivedPeriod = (p: { start: string; end: string }) =>
    closedPeriods.has(p.start) || (!!activePeriodStart && p.end < activePeriodStart);
  const openPeriodsInMonth = periodsInMonth.filter(p => !isArchivedPeriod(p));
  const archivedPeriodsInMonth = periodsInMonth.filter(p => isArchivedPeriod(p));

  const openNextPeriod = async () => {
    const idx = periods.findIndex(p => p.start === selectedPeriod.start);
    if (idx === -1 || idx >= periods.length - 1) return;
    const next = periods[idx + 1];
    setOpeningNextPeriod(true);
    await setSetting('active_payroll_period', next.start);
    setActivePeriodStart(next.start);
    setSelectedYear(next.start.slice(0, 4));
    setSelectedMonth(next.start.slice(0, 7));
    setSelectedPeriod(next);
    setOpeningNextPeriod(false);
  };

  const [rows, setRows] = useState<PayRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [usdRate, setUsdRate] = useState<number>(56);

  // Load closed periods once on mount
  useEffect(() => {
    supabase.from('hub_payroll_batches').select('period_start').eq('status', 'closed')
      .then(({ data }) => { if (data) setClosedPeriods(new Set(data.map((b: any) => b.period_start))); });
  }, []);

  useEffect(() => {
    getSetting('usd_rate', '56').then(v => setUsdRate(parseFloat(v)));
    getSetting('active_payroll_period', '').then(v => {
      if (v) {
        setActivePeriodStart(v);
        const found = periods.find(p => p.start === v);
        if (found) {
          setSelectedYear(found.start.slice(0, 4));
          setSelectedMonth(found.start.slice(0, 7));
          setSelectedPeriod(found);
        }
      } else {
        // First time — persist the current default so contractors see it too
        setActivePeriodStart(defaultPeriod.start);
        setSetting('active_payroll_period', defaultPeriod.start).catch(console.error);
      }
    });
  }, []);

  // Guards against out-of-order async responses (e.g. the initial render firing fetches
  // with default settings, then again with the real persisted settings) overwriting fresh
  // data with stale data — only the response from the latest call gets applied.
  const payrollSeqRef = useRef(0);
  const workflowSeqRef = useRef(0);

  // Payout workflow state
  const [payoutsMap, setPayoutsMap] = useState<Record<string, any>>({});
  // All fund-transfer batches for the selected period. A period can have more
  // than one: an off-cycle final payout for a leaver gets its own batch, and
  // the regular end-of-period run is a separate batch for everyone else.
  const [batches, setBatches] = useState<any[]>([]);
  const [workflowLoading, setWorkflowLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [slackSyncFailed, setSlackSyncFailed] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  // Disputes map: payout_id → dispute
  const [disputesMap, setDisputesMap] = useState<Record<string, any>>({});
  // Notes input per dispute (dispute_id → note text)
  const [disputeNotesMap, setDisputeNotesMap] = useState<Record<string, string>>({});

  // Notices to explain for the period: contractor_id → notices (oldest first)
  const [noticesMap, setNoticesMap] = useState<Record<string, any[]>>({});
  const [noticeRow, setNoticeRow] = useState<PayRow | null>(null);
  const [noticeDates, setNoticeDates] = useState<Record<string, number>>({});
  const [noticeDetails, setNoticeDetails] = useState('');
  const [noticeReplyBy, setNoticeReplyBy] = useState('');
  const [noticeSaving, setNoticeSaving] = useState(false);
  // Decision being drafted per notice (notice_id → decision + note)
  const [decisionDrafts, setDecisionDrafts] = useState<Record<string, { decision: string; note: string }>>({});

  // Bank details lookup modal
  const [bankInfoContractor, setBankInfoContractor] = useState<Contractor | null>(null);

  // Row edit overrides (before approval)
  const [editRowId, setEditRowId] = useState<string | null>(null);
  const [editHours, setEditHours] = useState('');
  const [editPay, setEditPay] = useState('');
  const [editOTHours, setEditOTHours] = useState('');
  const [editOTDate, setEditOTDate] = useState('');
  const [editOTRate, setEditOTRate] = useState('');
  const [rowOverrides, setRowOverrides] = useState<Record<string, { hours?: number; pay?: number; otHours?: number; otRate?: number; otDate?: string }>>({});
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const toggleRowExpanded = (id: string) =>
    setExpandedRows((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const [editAdjItems, setEditAdjItems] = useState<{ label: string; amount: number; type: string }[]>([]);
  const [editAdjLabel, setEditAdjLabel] = useState('');
  const [editAdjAmount, setEditAdjAmount] = useState('');
  const [editAdjType, setEditAdjType] = useState('bonus');
  const [editAdjSign, setEditAdjSign] = useState<'+' | '-'>('+');
  const [editSaving, setEditSaving] = useState(false);

  const ADJ_TYPES = [
    { value: 'bonus', label: 'Bonus' },
    { value: 'referral', label: 'Referral Fee' },
    { value: 'reimbursement', label: 'Reimbursement' },
    { value: 'allowance', label: 'Allowance' },
    { value: 'deduction', label: 'Deduction' },
    { value: 'other', label: 'Other' },
  ];

  const isAutoPayrollContractor = (contractor: Contractor) => isAutoPayrollUser(contractor);

  const openEditRow = (r: PayRow) => {
    const override = rowOverrides[r.contractor.id];
    const p = payoutsMap[r.contractor.id];
    setEditHours(String(override?.hours ?? r.cappedHours));
    setEditPay(String(override?.pay !== undefined ? override.pay : parseFloat(r.pay.toFixed(2))));
    setEditOTHours(String(override?.otHours !== undefined ? override.otHours : r.overtimeHours));
    setEditOTRate(String(override?.otRate !== undefined ? override.otRate : r.derivedHourlyRate));
    // The day the overtime is already recorded against, so the dialog shows what
    // is stored rather than asking again. Blank when there is none, which is what
    // used to send the save path guessing.
    setEditOTDate(override?.otDate ?? (r.dailyBreakdown.find(d => (d.overtime || 0) > 0)?.date ?? ''));
    setEditAdjItems((p?.adjustments || []).map((a: any) => ({ ...a, type: a.type || 'other' })));
    setEditAdjLabel('');
    setEditAdjAmount('');
    setEditAdjType('bonus');
    setEditAdjSign('+');
    setEditRowId(r.contractor.id);
  };

  const addEditAdjItem = () => {
    const amt = parseFloat(editAdjAmount);
    if (isNaN(amt)) return;
    const label = editAdjLabel.trim() || ADJ_TYPES.find(t => t.value === editAdjType)?.label || editAdjType;
    const signedAmt = editAdjSign === '-' ? -Math.abs(amt) : Math.abs(amt);
    setEditAdjItems(prev => [...prev, { label, amount: signedAmt, type: editAdjType }]);
    setEditAdjLabel('');
    setEditAdjAmount('');
    setEditAdjSign('+');
  };

  const saveEditRow = async (contractorId: string) => {
    // A payslip in a fund transfer (or already paid) is locked: the owner
    // approved that total. Cancel the transfer or undo the payment first.
    const locked = payoutsMap[contractorId];
    if (locked?.status === 'paid' || locked?.batch_id) {
      alert(locked.status === 'paid'
        ? 'This payslip is already paid. Undo the payment first if it needs to change.'
        : 'This payslip is in a fund transfer. Cancel that transfer first, then edit it.');
      return;
    }
    setEditSaving(true);

    // Auto-flush any unsaved adj item in the input fields
    let finalAdjItems = [...editAdjItems];
    const pendingAmt = parseFloat(editAdjAmount);
    if (!isNaN(pendingAmt)) {
      const label = editAdjLabel.trim() || ADJ_TYPES.find(t => t.value === editAdjType)?.label || editAdjType;
      const signedAmt = editAdjSign === '-' ? -Math.abs(pendingAmt) : Math.abs(pendingAmt);
      finalAdjItems = [...finalAdjItems, { label, amount: signedAmt, type: editAdjType }];
    }

    const h = parseFloat(editHours);
    const p = parseFloat(editPay);
    // An empty OT field means no overtime. parseFloat('') is NaN, and NaN was
    // checked in three places below -- so clearing the box skipped the write
    // entirely and the hours stayed on the payslip. Typing 0 worked; deleting
    // the value silently did nothing.
    const otRaw = editOTHours.trim();
    const otH = otRaw === '' ? 0 : parseFloat(otRaw);
    const otR = parseFloat(editOTRate);
    setRowOverrides(prev => ({
      ...prev,
      [contractorId]: {
        hours: isNaN(h) ? undefined : h,
        pay: isNaN(p) ? undefined : p,
        otHours: isNaN(otH) ? undefined : otH,
        otDate: editOTDate || undefined,
        otRate: isNaN(otR) ? undefined : otR,
      },
    }));

    const row = rows.find(r => r.contractor.id === contractorId);
    const basePay = isNaN(p) ? (row?.pay ?? 0) : p;
    const computedOTPay = (!isNaN(otH) && !isNaN(otR)) ? otH * otR : (row?.overtimePay ?? 0);
    const adjTotal = finalAdjItems.reduce((s, i) => s + i.amount, 0);
    const finalPay = basePay + computedOTPay + adjTotal;

    // Write edited OT hours back to hub_daily_hours and mark them manual so Slack sync
    // cannot overwrite them. Always write when OT > 0 (not just when value changed).
    if (!isNaN(otH) && row && editOTDate) {
      // The dialog now asks which day. Clear OT from every other day in the
      // period first, so correcting a wrong date moves the hours instead of
      // duplicating them, then write the total to the named day without
      // touching the hours actually worked on it.
      await supabase
        .from('hub_daily_hours')
        .update({ overtime_hours: 0, is_manual: true, updated_at: new Date().toISOString() })
        .eq('user_id', contractorId)
        .gte('date', selectedPeriod.start)
        .lte('date', selectedPeriod.end)
        .neq('date', editOTDate)
        .gt('overtime_hours', 0);

      if (otH > 0) {
        const { data: existingRow } = await supabase.from('hub_daily_hours')
          .select('id').eq('user_id', contractorId).eq('date', editOTDate).maybeSingle();
        if (existingRow) {
          await supabase.from('hub_daily_hours')
            .update({ overtime_hours: otH, is_manual: true, updated_at: new Date().toISOString() })
            .eq('user_id', contractorId).eq('date', editOTDate);
        } else {
          await supabase.from('hub_daily_hours').insert({
            user_id: contractorId, date: editOTDate, overtime_hours: otH,
            hours_capped: 0, hours_raw: 0, is_manual: true,
          });
        }
      } else {
        await supabase.from('hub_daily_hours')
          .update({ overtime_hours: 0, is_manual: true, updated_at: new Date().toISOString() })
          .eq('user_id', contractorId).eq('date', editOTDate);
      }
    } else if (!isNaN(otH) && row) {
      const { data: dailyRows } = await supabase
        .from('hub_daily_hours')
        .select('date, overtime_hours')
        .eq('user_id', contractorId)
        .gte('date', selectedPeriod.start)
        .lte('date', selectedPeriod.end)
        .gt('overtime_hours', 0)
        .order('date', { ascending: true });

      if (dailyRows && dailyRows.length > 0) {
        // Mark all existing OT days as manual so Slack can't overwrite them,
        // and consolidate the adjusted total onto the last OT day.
        const otDays = [...dailyRows];
        const lastOTDate = otDays[otDays.length - 1].date;
        const otherDays = otDays.slice(0, -1);
        const otherTotal = otherDays.reduce((s: number, d: any) => s + (d.overtime_hours || 0), 0);
        const lastDayOT = Math.max(0, otH - otherTotal);
        // Mark other OT days as manual (preserve their hours, just set flag)
        await Promise.all(otherDays.map((d: any) =>
          supabase.from('hub_daily_hours').update({ is_manual: true, updated_at: new Date().toISOString() })
            .eq('user_id', contractorId).eq('date', d.date)
        ));
        await supabase.from('hub_daily_hours').upsert({
          user_id: contractorId,
          date: lastOTDate,
          overtime_hours: lastDayOT,
          is_manual: true,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'user_id,date' });
      } else if (otH > 0) {
        // No daily-hours row in this period already carries OT. The old code put
        // the hours on selectedPeriod.end, which invents a date -- and on a
        // current period that date has not happened yet, so a payslip showed
        // overtime dated in the future.
        //
        // The contractor filed the OT against a real date, so use that. The
        // lookup above misses it because it filters on overtime_hours > 0: a day
        // worked with the OT not yet recorded has a row, just a zero one.
        const { data: otReqs } = await supabase
          .from('hub_overtime_requests')
          .select('date')
          .eq('contractor_id', contractorId)
          .eq('status', 'approved')
          .gte('date', selectedPeriod.start)
          .lte('date', selectedPeriod.end)
          .order('date', { ascending: true });

        // Failing that, the most recent day actually worked -- still a real date
        // someone can check against a timesheet. Period end is used only when the
        // period is over, so it can never be in the future.
        const { data: workedDays } = await supabase
          .from('hub_daily_hours')
          .select('date')
          .eq('user_id', contractorId)
          .gte('date', selectedPeriod.start)
          .lte('date', selectedPeriod.end)
          .order('date', { ascending: true });

        const today = localToday();
        const lastDay =
          otReqs?.length ? otReqs[otReqs.length - 1].date
          : workedDays?.length ? workedDays[workedDays.length - 1].date
          : (selectedPeriod.end <= today ? selectedPeriod.end : today);
        const { data: lastDayRow } = await supabase.from('hub_daily_hours')
          .select('id').eq('user_id', contractorId).eq('date', lastDay).maybeSingle();
        if (lastDayRow) {
          await supabase.from('hub_daily_hours').update({ overtime_hours: otH, is_manual: true, updated_at: new Date().toISOString() })
            .eq('user_id', contractorId).eq('date', lastDay);
        } else {
          await supabase.from('hub_daily_hours').insert({ user_id: contractorId, date: lastDay, overtime_hours: otH, hours_capped: 0, hours_raw: 0, is_manual: true });
        }
      }
    }

    // Clean up after ourselves. Zeroing overtime on a stub -- a row this page
    // created purely to carry OT -- leaves a row with nothing in it, which then
    // lingers in the daily breakdown and counts as a day worked. Removing
    // overtime should not leave a database chore behind.
    //
    // Punch times are the guard: a row with no hours and no overtime can still
    // hold first_on/last_off from a broken punch, and that is real attendance
    // data worth keeping. Only rows empty on every count are removed.
    if (row) {
      // Decided in JS rather than as chained .or() filters: each .or() emits its
      // own or= parameter, and if PostgREST keeps only the last one the delete
      // would widen to rows that still have hours. Reading the candidates and
      // deleting explicit ids cannot misfire.
      const { data: periodRows } = await supabase
        .from('hub_daily_hours')
        .select('id, hours_capped, hours_raw, overtime_hours, first_on, last_off')
        .eq('user_id', contractorId)
        .gte('date', selectedPeriod.start)
        .lte('date', selectedPeriod.end);

      const emptyIds = (periodRows ?? [])
        .filter((r: any) =>
          !(r.hours_capped || 0) && !(r.hours_raw || 0) && !(r.overtime_hours || 0)
          && !r.first_on && !r.last_off)
        .map((r: any) => r.id);

      if (emptyIds.length) {
        await supabase.from('hub_daily_hours').delete().in('id', emptyIds);
      }
    }

    const existing = payoutsMap[contractorId];

    // Use explicit UPDATE when row exists, INSERT when new — avoids PostgREST
    // ambiguity when both an id and onConflict columns are passed together.
    let saveError: any = null;
    const payoutData = {
      contractor_id: contractorId,
      cutoff_start: selectedPeriod.start,
      cutoff_end: selectedPeriod.end,
      final_payout: finalPay,
      overtime_pay: computedOTPay,
      adjustments: finalAdjItems,
      // HR's base-pay edit, kept on the row so approving after a reload uses it.
      base_pay_override: isNaN(p) ? null : p,
    };
    if (existing) {
      const { error } = await supabase.from('hub_payouts')
        .update({ ...payoutData, status: existing.status, locked: existing.locked ?? false })
        .eq('id', existing.id);
      saveError = error;
    } else {
      const { error } = await supabase.from('hub_payouts')
        .insert({ ...payoutData, status: 'pending', locked: false });
      saveError = error;
    }

    if (saveError) {
      console.error('Failed to save payout row', saveError);
      alert('Failed to save changes: ' + saveError.message);
      setEditSaving(false);
      return;
    }

    await fetchWorkflow();
    setEditSaving(false);
    setEditRowId(null);
  };

  const handleYearChange = (year: string) => {
    setSelectedYear(year);
    const firstMonth = periods.find(p => p.start.startsWith(year))?.start.slice(0, 7) || '';
    setSelectedMonth(firstMonth);
    const latestPeriod = periods.filter(p => p.start.startsWith(firstMonth)).at(-1);
    if (latestPeriod) setSelectedPeriod(latestPeriod);
  };

  const handleMonthChange = (month: string) => {
    setSelectedMonth(month);
    const latestPeriod = periods.filter(p => p.start.startsWith(month)).at(-1);
    if (latestPeriod) setSelectedPeriod(latestPeriod);
  };

  const fetchWorkflow = async () => {
    const mySeq = ++workflowSeqRef.current;
    const [payoutsRes, batchRes] = await Promise.all([
      supabase
        .from('hub_payouts')
        .select('id, contractor_id, status, final_payout, payment_date, batch_id, adjustments, payslip_sent_at, overtime_pay, cutoff_start, base_pay_override, hr_note, submitted_at')
        // Exact-period rows always show; overlapping rows from old (pre-unification) cutoffs only
        // show while still unpaid/actionable, so already-settled one-off rows stop bleeding into
        // later periods once they're done.
        .or(`cutoff_start.eq.${selectedPeriod.start},and(cutoff_end.gte.${selectedPeriod.start},cutoff_start.lte.${selectedPeriod.end},status.neq.paid)`),
      supabase
        .from('hub_payroll_batches')
        .select('*')
        .eq('period_start', selectedPeriod.start)
        .order('created_at', { ascending: true }),
    ]);
    if (mySeq !== workflowSeqRef.current) return; // a newer call already started — discard this stale response
    const map: Record<string, any> = {};
    for (const p of payoutsRes.data || []) {
      const existing = map[p.contractor_id];
      // Prefer the payout whose cutoff_start exactly matches the period over overlapping hourly ones
      if (!existing || p.cutoff_start === selectedPeriod.start) map[p.contractor_id] = p;
    }
    setPayoutsMap(map);
    setBatches(batchRes.data ?? []);

    // Fetch open disputes for this period's payouts
    const payoutIds = (payoutsRes.data || []).map((p: any) => p.id);
    if (payoutIds.length > 0) {
      const { data: disputes } = await supabase
        .from('hub_payslip_disputes')
        .select('id, payout_id, reason, status, admin_notes')
        .in('payout_id', payoutIds)
        .eq('status', 'open');
      if (mySeq !== workflowSeqRef.current) return;
      const dm: Record<string, any> = {};
      for (const d of disputes || []) dm[d.payout_id] = d;
      setDisputesMap(dm);
    } else {
      setDisputesMap({});
    }

    const { data: notices } = await supabase
      .from('hub_notices_to_explain')
      .select('*')
      .eq('period_start', selectedPeriod.start)
      .order('created_at', { ascending: true });
    if (mySeq !== workflowSeqRef.current) return;
    const nm: Record<string, any[]> = {};
    for (const n of notices || []) (nm[n.contractor_id] ??= []).push(n);
    setNoticesMap(nm);
  };

  const refreshPayrollPage = async () => {
    setRefreshing(true);
    try {
      await Promise.all([fetchPayroll(), fetchWorkflow()]);
    } finally {
      setRefreshing(false);
    }
  };

  const approvePayout = async (contractorId: string, computedPay: number) => {
    setWorkflowLoading(true);
    const row = rows.find(r => r.contractor.id === contractorId);
    const override = rowOverrides[contractorId];
    const savedBase = payoutsMap[contractorId]?.base_pay_override;
    const basePay = override?.pay !== undefined ? override.pay : (savedBase != null ? Number(savedBase) : computedPay);
    const otPay = override?.otHours !== undefined && override?.otRate !== undefined
      ? override.otHours * override.otRate
      : (row?.overtimePay ?? 0);
    const adjs: any[] = payoutsMap[contractorId]?.adjustments || [];
    const adjTotal = adjs.reduce((s: number, a: any) => s + (a.amount || 0), 0);
    const finalPay = basePay + otPay + adjTotal;
    const existing = payoutsMap[contractorId];
    const contractorName = rows.find(r => r.contractor.id === contractorId)?.contractor.full_name ?? contractorId;
    if (existing) {
      await supabase.from('hub_payouts').update({ status: 'hr_approved', approved_at: new Date().toISOString(), final_payout: finalPay }).eq('id', existing.id);
    } else {
      await supabase.from('hub_payouts').insert({
        contractor_id: contractorId,
        cutoff_start: selectedPeriod.start,
        cutoff_end: selectedPeriod.end,
        final_payout: finalPay,
        status: 'hr_approved',
        approved_at: new Date().toISOString(),
      });
    }
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'approve', entity_type: 'payout', entity_id: contractorId, description: `Approved payout of ${fmt(finalPay)} for ${contractorName} — ${selectedPeriod.label}` });
    // Notify contractor of approval (fire-and-forget)
    const approvedPayout = existing
      ? { id: existing.id }
      : (await supabase.from('hub_payouts').select('id').eq('contractor_id', contractorId).eq('cutoff_start', selectedPeriod.start).single()).data;
    if (approvedPayout?.id && contractorId !== hubUser?.id) {
      supabase.functions.invoke('notify-contractor', { body: { payout_id: approvedPayout.id, type: 'hr_approved' } }).catch(console.error);
      supabase.from('hub_notifications').insert({
        user_id: contractorId, type: 'payroll_approved',
        title: 'Payout approved',
        body: `Your payout of ${fmt(finalPay)} for ${selectedPeriod.label} has been approved`,
        link: '/hub/contractor/payouts', read: false,
      }).then(({ error }) => { if (error) console.error(error); });
    }
    await fetchWorkflow();
    setWorkflowLoading(false);
  };

  const approveAll = async () => {
    const toApprove = rows.filter(r => {
      const p = payoutsMap[r.contractor.id];
      return !isSelectedPeriodClosed && (!p || p.status === 'pending' || p.status === 'submitted');
    });
    if (toApprove.length === 0) return;
    setWorkflowLoading(true);
    const now = new Date().toISOString();
    await Promise.all(toApprove.map(async r => {
      const override = rowOverrides[r.contractor.id];
      const savedBase = payoutsMap[r.contractor.id]?.base_pay_override;
      const basePay = override?.pay !== undefined ? override.pay : (savedBase != null ? Number(savedBase) : r.pay);
      const otPay = override?.otHours !== undefined && override?.otRate !== undefined
        ? override.otHours * override.otRate
        : r.overtimePay;
      const adjs: any[] = payoutsMap[r.contractor.id]?.adjustments || [];
      const adjTotal = adjs.reduce((s: number, a: any) => s + (a.amount || 0), 0);
      const finalPay = basePay + otPay + adjTotal;
      const existing = payoutsMap[r.contractor.id];
      if (existing) {
        await supabase.from('hub_payouts').update({ status: 'hr_approved', approved_at: now, final_payout: finalPay }).eq('id', existing.id);
      } else {
        await supabase.from('hub_payouts').insert({
          contractor_id: r.contractor.id,
          cutoff_start: selectedPeriod.start,
          cutoff_end: selectedPeriod.end,
          final_payout: finalPay,
          status: 'hr_approved',
          approved_at: now,
        });
      }
    }));
    // Notify each contractor (fire-and-forget — fetch IDs after batch update)
    const { data: newPayouts } = await supabase
      .from('hub_payouts')
      .select('id, contractor_id')
      .eq('cutoff_start', selectedPeriod.start)
      .eq('status', 'hr_approved');
    for (const np of newPayouts ?? []) {
      if (np.contractor_id !== hubUser?.id && toApprove.some(r => r.contractor.id === np.contractor_id)) {
        supabase.functions.invoke('notify-contractor', { body: { payout_id: np.id, type: 'hr_approved' } }).catch(console.error);
        supabase.from('hub_notifications').insert({
          user_id: np.contractor_id, type: 'payroll_approved',
          title: 'Payout approved',
          body: `Your payout for ${selectedPeriod.label} has been approved`,
          link: '/hub/contractor/payouts', read: false,
        }).then(({ error }) => { if (error) console.error(error); });
      }
    }
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'approve', entity_type: 'payout', entity_id: selectedPeriod.start, description: `Bulk approved ${toApprove.length} payouts for ${selectedPeriod.label}` });
    await fetchWorkflow();
    setWorkflowLoading(false);
  };

  const requestFundTransfer = async () => {
    setWorkflowLoading(true);
    // Only approved payouts not already attached to a transfer. This is what
    // lets a period hold several batches: once a leaver's batch is created,
    // their payout has a batch_id and is skipped by the next request.
    const approved = rows.filter(r => {
      const p = payoutsMap[r.contractor.id];
      return p?.status === 'hr_approved' && !p.batch_id;
    });
    if (approved.length === 0) {
      setWorkflowLoading(false);
      return;
    }
    const total = approved.reduce((s, r) => {
      const p = payoutsMap[r.contractor.id];
      return s + (p?.final_payout ?? r.pay);
    }, 0);
    const { data: newBatch, error: batchError } = await supabase.from('hub_payroll_batches').insert({
      period_start: selectedPeriod.start,
      period_end: selectedPeriod.end,
      period_label: selectedPeriod.label,
      total_amount: total,
      contractor_count: approved.length,
      status: 'pending_owner',
      requested_by: hubUser?.id,
    }).select('id').single();

    if (batchError) {
      console.error('Fund transfer request failed:', batchError);
      alert('Failed to request fund transfer: ' + batchError.message);
      setWorkflowLoading(false);
      return;
    }

    if (newBatch) {
      const approvedIds = approved.map(r => payoutsMap[r.contractor.id]?.id).filter(Boolean);
      const { error: linkError } = await supabase.from('hub_payouts').update({ batch_id: newBatch.id }).in('id', approvedIds);
      if (linkError) {
        console.error('Failed to link payouts to batch:', linkError);
        alert('Batch created but linking payouts failed: ' + linkError.message + '. Please retry or contact support.');
        setWorkflowLoading(false);
        return;
      }
      supabase.functions.invoke('notify-owner', { body: { batch_id: newBatch.id } }).catch(console.error);
    }
    await fetchWorkflow();
    setWorkflowLoading(false);
  };

  const approveBatch = async (b: any) => {
    if (!b) return;
    setWorkflowLoading(true);
    await supabase.from('hub_payroll_batches').update({
      status: 'owner_approved',
      approved_by: hubUser?.id,
      approved_at: new Date().toISOString(),
    }).eq('id', b.id);
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'approve', entity_type: 'payroll_batch', entity_id: b.id, description: `Approved fund transfer of ${fmt(b.total_amount)} for ${b.period_label} (${b.contractor_count} contractors)` });
    supabase.functions.invoke('notify-owner', { body: { batch_id: b.id, type: 'fund_approved' } }).catch(console.error);
    await fetchWorkflow();
    setWorkflowLoading(false);
  };

  // Scrap a fund transfer that hasn't paid anyone yet: detach its payouts
  // (they drop back to hr_approved and can be re-requested) and delete the
  // batch. This is the no-SQL escape for a transfer created by mistake or one
  // stranded by a since-removed employee.
  // Rules: nobody can cancel once someone in it is paid. HR can cancel a
  // request the owner hasn't approved; only the owner can cancel an approved
  // one (money may already be on its way). The other side is told why.
  const cancelBatch = async (b: any) => {
    if (!b || (paidByBatch[b.id]?.paid ?? 0) > 0) return;
    const approved = b.status === 'owner_approved';
    if (approved && !isOwner) {
      alert('The owner already approved this transfer. Ask the owner to cancel it.');
      return;
    }
    const reason = window.prompt(
      `Cancel the ${fmt(b.total_amount)} transfer for ${b.period_label}?${approved ? '\n\nYou already approved it: funds may already be on the way.' : ''}\n\nThe ${b.contractor_count} payslip${b.contractor_count !== 1 ? 's' : ''} go back to Approved. Reason (sent to ${approved ? 'HR' : 'the owner'}):`,
      '',
    );
    if (reason === null) return;
    setWorkflowLoading(true);
    await supabase.from('hub_payouts').update({ batch_id: null }).eq('batch_id', b.id);
    await supabase.from('hub_payroll_batches').delete().eq('id', b.id);
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'delete', entity_type: 'payroll_batch', entity_id: b.id, description: `Cancelled fund transfer of ${fmt(b.total_amount)} for ${b.period_label}${reason.trim() ? ` — ${reason.trim()}` : ''}` });
    supabase.functions.invoke('notify-owner', {
      body: { type: 'fund_cancelled', period_label: b.period_label, total_amount: b.total_amount, reason: reason.trim() },
    }).catch(console.error);
    await fetchWorkflow();
    setWorkflowLoading(false);
  };


  // Undo steps a payslip back one stage and never deletes it (deleting lost
  // HR's adjustments and the employee's dispute, and left the transfer
  // impossible to close).
  //   paid → approved (owner only) · approved → submitted/pending (pulled out
  //   of an unapproved transfer) · submitted → back to the employee with a note
  const cancelPayout = async (contractorId: string) => {
    const p = payoutsMap[contractorId];
    if (!p) return;
    const name = rows.find(r => r.contractor.id === contractorId)?.contractor.full_name ?? 'this employee';
    const batch = p.batch_id ? batches.find((x: any) => x.id === p.batch_id) : null;

    if (p.status === 'paid') {
      if (!isOwner) { alert('Only the owner can undo a payment.'); return; }
      if (!window.confirm(`Undo the payment to ${name}? Their payslip goes back to Approved. Marking it paid again re-sends the payslip.`)) return;
    } else if (p.status === 'hr_approved' && batch?.status === 'owner_approved') {
      alert('The owner already approved the transfer this payslip is in. Ask the owner to cancel the transfer first.');
      setConfirmCancelId(null);
      return;
    }

    let note = '';
    if (p.status === 'submitted') {
      const typed = window.prompt(`Send ${name}'s payslip back to them? Tell them what to fix (they'll see this):`, '');
      if (typed === null) return;
      note = typed.trim();
    }

    setWorkflowLoading(true);
    let notice: { title: string; body: string } | null = null;
    if (p.status === 'paid') {
      await supabase.from('hub_payouts').update({ status: 'hr_approved', payment_date: null, paid_at: null }).eq('id', p.id);
    } else if (p.status === 'hr_approved') {
      await supabase.from('hub_payouts').update({
        status: p.submitted_at ? 'submitted' : 'pending',
        approved_at: null,
        batch_id: null,
      }).eq('id', p.id);
      notice = { title: 'Payslip approval withdrawn', body: `HR is reviewing your ${selectedPeriod.label} payslip again.` };
    } else if (p.status === 'submitted') {
      await supabase.from('hub_payouts').update({ status: 'pending', hr_note: note || null }).eq('id', p.id);
      notice = { title: 'Payslip sent back to you', body: note ? `${selectedPeriod.label}: ${note}` : `Please review and resubmit your ${selectedPeriod.label} payslip.` };
    }

    // Keep an unapproved transfer's total in step with what's left in it.
    if (p.batch_id && p.status === 'hr_approved') {
      const { data: left } = await supabase.from('hub_payouts').select('final_payout').eq('batch_id', p.batch_id);
      if (!left?.length) {
        await supabase.from('hub_payroll_batches').delete().eq('id', p.batch_id);
      } else {
        await supabase.from('hub_payroll_batches').update({
          total_amount: left.reduce((s: number, r: any) => s + Number(r.final_payout ?? 0), 0),
          contractor_count: left.length,
        }).eq('id', p.batch_id);
      }
    }

    if (notice) {
      createHubNotifications([{ user_id: contractorId, type: 'payslip_returned', title: notice.title, body: notice.body, link: '/hub/contractor/payouts' }]).catch(console.error);
    }
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'update', entity_type: 'payout', entity_id: String(p.id), description: `Undid ${p.status} payslip for ${name} (${selectedPeriod.label})${note ? ` — ${note}` : ''}` });
    setConfirmCancelId(null);
    await fetchWorkflow();
    setWorkflowLoading(false);
  };

  const markPaid = async (contractorId: string) => {
    const existing = payoutsMap[contractorId];
    if (!existing) return;
    setWorkflowLoading(true);
    const row = rows.find(r => r.contractor.id === contractorId);
    await supabase.from('hub_payouts').update({
      status: 'paid',
      payment_date: new Date().toISOString().slice(0, 10),
      paid_at: new Date().toISOString(),
      approved_hours: row?.cappedHours ?? existing.approved_hours ?? 0,
    }).eq('id', existing.id);
    // Fire payslip email (non-blocking — ignore failures)
    supabase.functions.invoke('send-payslip', { body: { payout_id: existing.id } }).catch(console.error);
    await fetchWorkflow();
    setWorkflowLoading(false);
  };

  const [savingToDrive, setSavingToDrive] = useState(false);
  const [savedPdfPeriods, setSavedPdfPeriods] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!closedPeriods.has(selectedPeriod.start) || isDemo) return;
    let cancelled = false;
    getSetting(`payroll_pdf_saved_${selectedPeriod.start}`, 'false').then((value) => {
      if (cancelled || value !== 'true') return;
      setSavedPdfPeriods((prev) => {
        if (prev.has(selectedPeriod.start)) return prev;
        const next = new Set(prev);
        next.add(selectedPeriod.start);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [closedPeriods, isDemo, selectedPeriod.start]);

  // Save the period's report to Google Drive. The report is built server-side
  // from the period's persisted payout records and rendered with PDFShift —
  // the live table intentionally zeroes out hours already covered by a paid
  // payout, so UI state is the wrong data source. Closing a period triggers
  // the same edge function from a DB trigger on hub_payroll_batches, so this
  // button is a manual retry; the function's own `payroll_pdf_saved_<period>`
  // flag in hub_settings makes both paths idempotent.
  const savePayrollPdfToDrive = async (period: typeof selectedPeriod): Promise<boolean> => {
    if (isDemo) return false;
    try {
      const { data, error } = await supabase.functions.invoke('save-payroll-report', {
        body: { period_start: period.start, period_end: period.end, period_label: period.label },
      });
      if (error || (data as any)?.error) {
        console.error('Payroll Drive upload failed:', error?.message || (data as any)?.error);
        return false;
      }
      setSavedPdfPeriods((prev) => new Set(prev).add(period.start));
      return true;
    } catch (e) {
      console.error('Payroll Drive upload failed:', e);
      return false;
    }
  };

  // Manual "Save PDF to Drive" button handler (unchanged behavior for the user).
  const savePayrollToDrive = async () => {
    if (isDemo) return;
    setSavingToDrive(true);
    const ok = await savePayrollPdfToDrive(selectedPeriod);
    setSavingToDrive(false);
    alert(ok ? 'Saved PDF to Google Drive ✓' : 'Drive upload failed — check the console.');
  };

  const closePeriod = async () => {
    const openForPeriod = batches.filter(b => b.status !== 'closed');
    if (openForPeriod.length === 0 || isDemo) return;
    const nextP = nextPeriodToOpen;
    const confirmed = window.confirm(
      `Close payroll period "${selectedPeriod.label}"${nextP ? ` and open ${nextP.label}` : ''}?\n\nThis will:\n• Lock ${openForPeriod.length === 1 ? 'the fund transfer' : `all ${openForPeriod.length} fund transfers`} permanently\n• Make all payslips read-only\n• Archive this period from the active view${nextP ? `\n• Open ${nextP.label} for employees` : ''}\n\nThis cannot be undone.`
    );
    if (!confirmed) return;
    setWorkflowLoading(true);
    // Close every still-open batch for this period in one shot. The
    // save-payroll-report DB trigger fires per row but is idempotent via its
    // payroll_pdf_saved_<period> flag, so multiple fires are harmless.
    const { error } = await supabase.from('hub_payroll_batches').update({
      status: 'closed',
      closed_at: new Date().toISOString(),
      closed_by: hubUser?.id ?? null,
    }).eq('period_start', selectedPeriod.start).neq('status', 'closed');
    if (error) {
      console.error('Close period failed:', error);
      alert('Failed to close period: ' + error.message);
    } else {
      logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'close', entity_type: 'payroll_batch', entity_id: selectedPeriod.start, description: `Closed payroll period ${selectedPeriod.label}` });
      supabase.functions.invoke('notify-payroll-closed', {
        body: { period_start: selectedPeriod.start },
      }).catch((invokeError) => {
        console.error('Failed to queue payroll closed Slack notification:', invokeError);
      });
      // The DB trigger on hub_payroll_batches fires save-payroll-report for
      // this close — no browser-side save, so a dropped connection here can't
      // lose the report. "Save PDF to Drive" remains as a manual retry.
      await fetchWorkflow();
      if (nextP) await openNextPeriod();
      alert(`Payroll period closed${nextP ? ` and ${nextP.label} is open` : ''}. The PDF report is being saved to Google Drive automatically — it will appear in the Payroll folder within a minute.`);
    }
    setWorkflowLoading(false);
  };

  const isPdfSavedToDrive = savedPdfPeriods.has(selectedPeriod.start);

  const resolveDispute = async (dispute: any, payout: any) => {
    const note = disputeNotesMap[dispute.id]?.trim() || null;
    await supabase.from('hub_payslip_disputes').update({ status: 'resolved', admin_notes: note }).eq('id', dispute.id);
    if (payout?.id) {
      supabase.functions.invoke('notify-contractor', { body: { payout_id: payout.id, type: 'dispute_resolved' } }).catch(console.error);
    }
    setDisputeNotesMap(prev => { const n = { ...prev }; delete n[dispute.id]; return n; });
    await fetchWorkflow();
  };

  // Shown inline on any flagged row (expanded panel) and inside the Edit modal,
  // so the flag and its resolution are visible without opening the modal.
  const renderDisputeBanner = (dispute: any, payout: any) => (
    <div className="p-3 bg-rose-50 border border-rose-100 rounded-xl space-y-2.5">
      <div className="flex items-start gap-2.5">
        <i className="ri-flag-fill text-rose-500 text-sm mt-0.5 flex-shrink-0"></i>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold text-rose-700">Flagged by employee</p>
          <p className="text-xs text-rose-600 mt-0.5 whitespace-pre-wrap">{dispute.reason}</p>
          {dispute.admin_notes && (
            <p className="text-xs text-gray-500 mt-1 italic">Note: {dispute.admin_notes}</p>
          )}
        </div>
      </div>
      <textarea
        rows={3}
        placeholder="Resolution note (optional) — the employee sees this"
        value={disputeNotesMap[dispute.id] ?? ''}
        onChange={e => setDisputeNotesMap(prev => ({ ...prev, [dispute.id]: e.target.value }))}
        onClick={e => e.stopPropagation()}
        className="w-full text-xs border border-rose-200 rounded-lg px-2.5 py-2 bg-white focus:outline-none focus:ring-1 focus:ring-rose-300 placeholder-gray-300 resize-y min-h-[64px]"
      />
      <div className="flex justify-end">
        <button
          onClick={(e) => { e.stopPropagation(); resolveDispute(dispute, payout); }}
          className="text-xs px-3 py-1.5 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 cursor-pointer whitespace-nowrap"
        >
          Mark resolved
        </button>
      </div>
    </div>
  );

  // --- Notice to explain ---
  // Scheduled workdays so far this period, plus any day with logged hours, so
  // HR can tick both absences (no hours) and days logged but not worked.
  const noticeCandidateDays = (r: PayRow) => {
    const logged: Record<string, number> = {};
    for (const d of r.dailyBreakdown) if (!d.leave) logged[d.date] = d.billed;
    // A period's end is its last working day; weekend shifts after it still belong to it.
    const [py, pm, pd] = selectedPeriod.start.split('-').map(Number);
    const calendarEnd = pd >= 16 ? `${selectedPeriod.start.slice(0, 8)}${String(new Date(py, pm, 0).getDate()).padStart(2, '0')}` : selectedPeriod.end;
    const last = calendarEnd < todayStr ? calendarEnd : todayStr;
    const days: { date: string; hours: number }[] = [];
    const cur = new Date(`${selectedPeriod.start}T12:00:00`);
    while (true) {
      const date = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
      if (date > last) break;
      if (date in logged || isScheduledWorkday(date, r.contractor.work_days)) days.push({ date, hours: logged[date] ?? 0 });
      cur.setDate(cur.getDate() + 1);
    }
    return days;
  };

  const openNotice = (r: PayRow) => {
    const due = new Date(`${todayStr}T12:00:00`);
    due.setDate(due.getDate() + 5);
    setNoticeRow(r);
    setNoticeDates({});
    setNoticeDetails('');
    setNoticeReplyBy(`${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`);
  };

  const sendNotice = async () => {
    if (!noticeRow || isDemo) return;
    const incidents = Object.entries(noticeDates)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, hours]) => ({ date, hours }));
    if (incidents.length === 0 || !noticeDetails.trim() || !noticeReplyBy) return;
    setNoticeSaving(true);
    const { data, error } = await supabase.from('hub_notices_to_explain').insert({
      contractor_id: noticeRow.contractor.id,
      period_start: selectedPeriod.start,
      period_end: selectedPeriod.end,
      incidents,
      details: noticeDetails.trim(),
      reply_by: noticeReplyBy,
      issued_by: hubUser?.id ?? null,
    }).select('id').single();
    setNoticeSaving(false);
    if (error || !data) {
      alert('Failed to send the notice: ' + (error?.message ?? 'unknown error'));
      return;
    }
    supabase.functions.invoke('notify-notice-to-explain', { body: { notice_id: data.id, event: 'sent' } }).catch(console.error);
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'create', entity_type: 'notice_to_explain', entity_id: data.id, description: `Sent a notice to explain to ${noticeRow.contractor.full_name} — ${incidents.map(i => formatDayLabel(i.date)).join(', ')}` });
    setNoticeRow(null);
    await fetchWorkflow();
  };

  const decideNotice = async (notice: any, name: string) => {
    const draft = decisionDrafts[notice.id];
    if (!draft?.decision || isDemo) return;
    if (!window.confirm(`Send this decision to ${name}?\n\n${NOTICE_DECISIONS[draft.decision]}\n\nIt is emailed as the written decision.`)) return;
    const { error } = await supabase.from('hub_notices_to_explain').update({
      status: 'decided',
      decision: draft.decision,
      decision_note: draft.note.trim() || null,
      decided_at: new Date().toISOString(),
      decided_by: hubUser?.id ?? null,
    }).eq('id', notice.id);
    if (error) {
      alert('Failed to record the decision: ' + error.message);
      return;
    }
    supabase.functions.invoke('notify-notice-to-explain', { body: { notice_id: notice.id, event: 'decided' } }).catch(console.error);
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'update', entity_type: 'notice_to_explain', entity_id: notice.id, description: `Notice to explain decision for ${name}: ${NOTICE_DECISIONS[draft.decision]}` });
    setDecisionDrafts(prev => { const n = { ...prev }; delete n[notice.id]; return n; });
    await fetchWorkflow();
  };

  const renderNoticeBanner = (notice: any, name: string) => {
    const firstName = name.split(' ')[0];
    const dates = (notice.incidents ?? []).map((i: { date: string; hours: number }) =>
      `${formatDayLabel(i.date)} (${i.hours > 0 ? `${formatHoursMinutes(i.hours)} logged` : 'no hours'})`).join(' · ');
    if (notice.status === 'decided') {
      return (
        <div className="px-3 py-2 bg-gray-50 border border-gray-100 rounded-xl flex items-start gap-2.5">
          <i className="ri-file-text-line text-gray-400 text-sm mt-0.5 flex-shrink-0"></i>
          <div className="flex-1 min-w-0 text-xs">
            <p className="text-gray-600"><span className="font-semibold">Notice to explain · {NOTICE_DECISIONS[notice.decision] ?? notice.decision}</span> · {dates}</p>
            {notice.decision_note && <p className="text-gray-500 mt-0.5 whitespace-pre-wrap">{notice.decision_note}</p>}
          </div>
        </div>
      );
    }
    const overdue = notice.status === 'open' && notice.reply_by < todayStr;
    const canDecide = notice.status === 'answered' || overdue;
    const draft = decisionDrafts[notice.id] ?? { decision: '', note: '' };
    const setDraft = (patch: Partial<{ decision: string; note: string }>) =>
      setDecisionDrafts(prev => ({ ...prev, [notice.id]: { ...draft, ...patch } }));
    return (
      <div className="p-3 bg-amber-50 border border-amber-100 rounded-xl space-y-2.5" onClick={e => e.stopPropagation()}>
        <div className="flex items-start gap-2.5">
          <i className="ri-file-warning-line text-amber-600 text-sm mt-0.5 flex-shrink-0"></i>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-amber-800">
              Notice to explain · {notice.status === 'answered'
                ? `${firstName} replied`
                : overdue ? `no reply, was due ${formatDayLabel(notice.reply_by)}` : `reply due ${formatDayLabel(notice.reply_by)}`}
            </p>
            <p className="text-xs text-amber-700 mt-0.5">{dates}</p>
            <p className="text-xs text-gray-600 mt-1 whitespace-pre-wrap">{notice.details}</p>
          </div>
        </div>
        {notice.response && (
          <div className="ml-6 px-2.5 py-2 bg-white border border-amber-100 rounded-lg">
            <p className="text-[11px] font-semibold text-gray-500 mb-0.5">{firstName}'s reply · {new Date(notice.responded_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</p>
            <p className="text-xs text-gray-700 whitespace-pre-wrap">{notice.response}</p>
          </div>
        )}
        {canDecide && (
          <div className="ml-6 space-y-2">
            <select
              value={draft.decision}
              onChange={e => setDraft({ decision: e.target.value })}
              className="w-full text-xs border border-amber-200 rounded-lg px-2.5 py-2 bg-white focus:outline-none focus:ring-1 focus:ring-amber-300 cursor-pointer"
            >
              <option value="">Decision…</option>
              {Object.entries(NOTICE_DECISIONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <textarea
              rows={2}
              placeholder={`Note to ${firstName} (optional), e.g. suspension dates or what happens next`}
              value={draft.note}
              onChange={e => setDraft({ note: e.target.value })}
              className="w-full text-xs border border-amber-200 rounded-lg px-2.5 py-2 bg-white focus:outline-none focus:ring-1 focus:ring-amber-300 placeholder-gray-300 resize-y"
            />
            <div className="flex justify-end">
              <button
                onClick={() => decideNotice(notice, name)}
                disabled={!draft.decision}
                className="text-xs px-3 py-1.5 bg-[#111827] text-white rounded-lg hover:bg-gray-700 cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                Send decision
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  useEffect(() => {
    if (isDemo) {
      // Build PayRow[] from DEMO_PAYOUTS
      const demoRows: PayRow[] = DEMO_PAYOUTS.map(p => {
        const c = DEMO_CONTRACTORS.find(x => x.id === p.contractor_id)!;
        const isFixed = c.payment_type === 'fixed';
        return {
          contractor: {
            id: c.id,
            full_name: c.full_name,
            avatar_url: null,
            department: c.department || null,
            currency: c.currency || 'PHP',
            payment_type: (c.payment_type || 'hourly') as 'hourly' | 'fixed' | 'fixed_flexible',
            hourly_rate: c.hourly_rate || null,
            monthly_rate: c.monthly_rate || null,
            start_date: c.start_date || null,
            work_days: c.work_days || null,
          },
          hours: p.approved_hours,
          cappedHours: p.approved_hours,
          overtimeHours: p.overtime_pay > 0 ? p.overtime_pay / (c.hourly_rate || 1) : 0,
          overtimePay: p.overtime_pay,
          derivedHourlyRate: c.hourly_rate || (c.monthly_rate ? c.monthly_rate / 176 : 0),
          pay: p.base_pay,
          days: isFixed ? 10 : Math.round(p.approved_hours / 8),
          dailyBreakdown: [],
          prorated: false,
        };
      });
      // Build payouts map from DEMO_PAYOUTS
      const map: Record<string, any> = {};
      for (const p of DEMO_PAYOUTS) {
        map[p.contractor_id] = {
          id: p.id,
          contractor_id: p.contractor_id,
          status: p.status,
          final_payout: p.final_payout,
          payment_date: null,
          batch_id: null,
          adjustments: [],
          payslip_sent_at: null,
          overtime_pay: p.overtime_pay,
        };
      }
      setRows(demoRows);
      setPayoutsMap(map);
      setBatches([]);
      setLoading(false);
      setWorkflowLoading(false);
      return;
    }
    fetchPayroll();
    fetchWorkflow();

    if (!isDemo) {
      const channel = supabase
        .channel(`payouts-${selectedPeriod.start}`)
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'hub_payouts',
          filter: `cutoff_start=eq.${selectedPeriod.start}`,
        }, () => { fetchWorkflow(); })
        .subscribe();
      return () => { supabase.removeChannel(channel); };
    }
  }, [isDemo, selectedPeriod, usdRate]);

  const fetchPayroll = async () => {
    const mySeq = ++payrollSeqRef.current;
    setLoading(true);
    try {
    const today = localToday();
    const isCurrentPeriod = today >= selectedPeriod.start && today <= selectedPeriod.end;

    // Payroll reads from hub_daily_hours, so sync Slack punches first for the live cutoff.
    const [slackRes, contractorsRes, hoursRes, allPayoutsRes] = await Promise.all([
      isCurrentPeriod ? supabase.functions.invoke('slack-attendance') : Promise.resolve({ data: null } as any),
      supabase
        .from('hub_users')
        .select('id, full_name, role, avatar_url, department, currency, payment_type, hourly_rate, monthly_rate, start_date, work_days, shift_start, shift_end, payment_method, bank_name, bank_account_name, bank_account_number, bank_account_type')
        .eq('status', 'active')
        .in('role', ['contractor', 'admin']),
      supabase
        .from('hub_daily_hours')
        .select('user_id, hours_capped, hours_raw, overtime_hours, date, is_manual')
        .gte('date', selectedPeriod.start)
        .lte('date', selectedPeriod.end),
      supabase
        .from('hub_payouts')
        .select('contractor_id, payment_date, overtime_pay, status')
        .eq('cutoff_start', selectedPeriod.start),
    ]);
    const { data: approvedLeave } = await supabase
      .from('hub_time_off')
      .select('contractor_id, type, start_date, end_date, half_day')
      .eq('status', 'approved')
      .neq('type', 'unpaid')
      .lte('start_date', selectedPeriod.end)
      .gte('end_date', selectedPeriod.start);

    // Map contractor_id → payment_date for already-paid payouts (to exclude settled hours).
    const paidPaymentDateMap: Record<string, string> = {};
    // Map contractor_id → saved overtime_pay for any manually edited payout.
    const savedOTPay: Record<string, number> = {};
    for (const p of allPayoutsRes.data || []) {
      if (p.payment_date && p.status === 'paid') paidPaymentDateMap[p.contractor_id] = p.payment_date;
      if (p.overtime_pay != null && p.overtime_pay > 0) savedOTPay[p.contractor_id] = p.overtime_pay;
    }

    const eligibleContractors = (contractorsRes.data || []).filter((c: any) =>
      c.payment_type !== 'project_based' &&
      (!c.start_date || c.start_date <= selectedPeriod.end)
    );

    if (isCurrentPeriod) setSlackSyncFailed(!!(slackRes as any)?.error || !(slackRes as any)?.data?.attendance);
    const liveAttendance = (slackRes as any)?.data?.attendance || [];
    const mergedHoursRows = mergeLiveAttendanceIntoDailyHours(
      (hoursRes.data || []).map((h: any) => ({ ...h })),
      liveAttendance,
      eligibleContractors.map((c: any) => c.id),
      today,
    );

    // Paid leave credit: approved leave (all types except unpaid) counts as
    // 8h/day on the contractor's scheduled workdays — 4h for half-days — so
    // leave days pay out without manual adjustments. Days that already have
    // logged hours are skipped (no double credit), and the existing
    // paid-payout date guard below still applies.
    const contractorById: Record<string, any> = Object.fromEntries(eligibleContractors.map((c: any) => [c.id, c]));
    const datesWithHours = new Set(mergedHoursRows.filter((h: any) => (h.hours_capped || 0) > 0).map((h: any) => `${h.user_id}::${h.date}`));
    const leaveByDate: Record<string, Set<string>> = {};
    for (const lv of approvedLeave || []) {
      const c = contractorById[lv.contractor_id];
      if (!c) continue;
      const creditHours = lv.half_day ? 4 : 8;
      const rangeEnd = lv.half_day ? lv.start_date : lv.end_date;
      const from = lv.start_date < selectedPeriod.start ? selectedPeriod.start : lv.start_date;
      const to = rangeEnd > selectedPeriod.end ? selectedPeriod.end : rangeEnd;
      const cur = new Date(`${from}T00:00:00`);
      const endD = new Date(`${to}T00:00:00`);
      while (cur <= endD) {
        const dateStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
        cur.setDate(cur.getDate() + 1);
        if (!isScheduledWorkday(dateStr, c.work_days)) continue;
        const key = `${lv.contractor_id}::${dateStr}`;
        if (datesWithHours.has(key)) continue;
        datesWithHours.add(key);
        mergedHoursRows.push({ user_id: lv.contractor_id, date: dateStr, hours_capped: creditHours, hours_raw: creditHours, overtime_hours: 0 } as any);
        (leaveByDate[lv.contractor_id] ??= new Set()).add(dateStr);
      }
    }

    // Per-user per-date hours map (for hourly proration)
    const hoursByDate: Record<string, Record<string, number>> = {};
    const overtimeByDate: Record<string, Record<string, number>> = {};
    const hoursMap: Record<string, { capped: number; raw: number; overtime: number; days: number }> = {};
    for (const h of mergedHoursRows) {
      // Skip dates outside the selected period (live Slack data can include yesterday's entries)
      if (h.date < selectedPeriod.start || h.date > selectedPeriod.end) continue;
      // Skip hours already covered by a paid payout (on or before payment_date)
      const paymentDate = paidPaymentDateMap[h.user_id];
      if (paymentDate && h.date <= paymentDate) continue;
      // A row with no hours and no overtime is not a day worked. These exist as
      // leftovers -- an OT stub whose hours were later cleared, for one -- and
      // counting them inflated the days figure and printed an empty line in the
      // daily breakdown.
      if (!(h.hours_capped || 0) && !(h.hours_raw || 0) && !(h.overtime_hours || 0)) continue;

      if (!hoursMap[h.user_id]) hoursMap[h.user_id] = { capped: 0, raw: 0, overtime: 0, days: 0 };
      hoursMap[h.user_id].capped += h.hours_capped || 0;
      hoursMap[h.user_id].raw += h.hours_raw || 0;
      hoursMap[h.user_id].overtime += h.overtime_hours || 0;
      hoursMap[h.user_id].days += 1;
      if (!hoursByDate[h.user_id]) hoursByDate[h.user_id] = {};
      hoursByDate[h.user_id][h.date] = (hoursByDate[h.user_id][h.date] || 0) + (h.hours_capped || 0);
      if (h.overtime_hours) {
        if (!overtimeByDate[h.user_id]) overtimeByDate[h.user_id] = {};
        overtimeByDate[h.user_id][h.date] = (overtimeByDate[h.user_id][h.date] || 0) + h.overtime_hours;
      }
    }

    // Fetch all rate history for eligible contractors up to period end
    const ids = eligibleContractors.map((c: any) => c.id);
    const { data: rateHistoryAll } = ids.length > 0
      ? await supabase
          .from('hub_rate_history')
          .select('contractor_id, effective_date, payment_type, hourly_rate, monthly_rate')
          .in('contractor_id', ids)
          .lte('effective_date', selectedPeriod.end)
          .order('effective_date', { ascending: true })
      : { data: [] };

    // Group rate history by contractor
    const rateHistoryMap: Record<string, RateEntry[]> = {};
    for (const r of rateHistoryAll || []) {
      if (!rateHistoryMap[r.contractor_id]) rateHistoryMap[r.contractor_id] = [];
      rateHistoryMap[r.contractor_id].push(r);
    }

    const result: PayRow[] = eligibleContractors.map((c: any) => {
      const hrs = hoursMap[c.id] || { capped: 0, raw: 0, overtime: 0, days: 0 };
      const payType = c.payment_type || 'hourly';
      const history = rateHistoryMap[c.id] || [];
      const hoursPerDay = deriveHoursPerDay(c.shift_start, c.shift_end);

      // Rate change that occurred DURING this period (first one only)
      const changeInPeriod = history.find(r =>
        r.effective_date >= selectedPeriod.start && r.effective_date <= selectedPeriod.end
      );

      // Rate in effect at the START of the period = most recent entry before period start
      const rateAtStart = [...history]
        .filter(r => r.effective_date < selectedPeriod.start)
        .pop() || null;

      // Every rate lookup below ends in `?? 0`, so someone with no rate on file
      // and no rate on their user row computes to a clean zero and reads as a
      // finished payslip. Flagged here rather than inferred from pay === 0,
      // which is also what a legitimate zero-hours period looks like.
      const noRateOnFile =
        (rateAtStart?.monthly_rate ?? c.monthly_rate ?? 0) <= 0 &&
        (rateAtStart?.hourly_rate ?? c.hourly_rate ?? 0) <= 0 &&
        history.every(r => (r.monthly_rate ?? 0) <= 0 && (r.hourly_rate ?? 0) <= 0);

      let pay = 0;
      let overtimePay = 0;
      let derivedHourlyRate = 0;
      let prorated = false;
      let proratedNote = '';
      let accrualTotalOriginalCurrency: number | undefined;

      if (changeInPeriod) {
        prorated = true;
        // Old rate = rateAtStart if it exists, else the contractor's current rate
        // (current rate in hub_users = new rate after the change was saved)
        // We need the rate BEFORE changeInPeriod — look at entry just before it
        const beforeChange = [...history]
          .filter(r => r.effective_date < changeInPeriod.effective_date)
          .pop();

        const oldMonthly = beforeChange ? (beforeChange.monthly_rate || 0) : (c.monthly_rate || 0);
        const oldHourly  = beforeChange ? (beforeChange.hourly_rate  || 0) : (c.hourly_rate  || 0);
        const newMonthly = changeInPeriod.monthly_rate || 0;
        const newHourly  = changeInPeriod.hourly_rate  || 0;

        if (payType === 'fixed' || payType === 'fixed_flexible') {
          const today = localToday();
          const isCurrentPeriod = today >= selectedPeriod.start && today <= selectedPeriod.end;
          const autoPayroll = isAutoPayrollContractor(c as Contractor);
          const datesMap = hoursByDate[c.id] || {};
          let hrsAtOld = 0;
          let hrsAtNew = 0;
          for (const [date, h] of Object.entries(datesMap)) {
            if (date < changeInPeriod.effective_date) hrsAtOld += h;
            else hrsAtNew += h;
          }
          const splitAccrual = computeSplitFixedAccrual({
            periodStart: selectedPeriod.start,
            periodEnd: selectedPeriod.end,
            changeDate: changeInPeriod.effective_date,
            workDays: c.work_days,
            oldMonthlyRate: oldMonthly,
            newMonthlyRate: newMonthly,
            oldCappedHours: autoPayroll ? Number.MAX_SAFE_INTEGER : hrsAtOld,
            newCappedHours: autoPayroll ? Number.MAX_SAFE_INTEGER : hrsAtNew,
            hoursPerDay,
          });
          const isStillAccruing = !autoPayroll && isCurrentPeriod
            && (splitAccrual.oldEarnedDayUnits + splitAccrual.newEarnedDayUnits) > 0
            && (splitAccrual.oldEarnedDayUnits + splitAccrual.newEarnedDayUnits) < splitAccrual.totalScheduledDays;

          // Split OT by date so pre-raise OT uses old OT rate, post-raise uses new
          const oldHourlyForOT = (beforeChange?.hourly_rate) || oldMonthly / standardMonthlyHours(hoursPerDay);
          const newHourlyForOT = changeInPeriod.hourly_rate || newMonthly / standardMonthlyHours(hoursPerDay);
          const otDates = overtimeByDate[c.id] || {};
          let otAtOld = 0;
          let otAtNew = 0;
          for (const [date, ot] of Object.entries(otDates)) {
            if (date < changeInPeriod.effective_date) otAtOld += ot;
            else otAtNew += ot;
          }
          derivedHourlyRate = newHourlyForOT;
          overtimePay = otAtOld * oldHourlyForOT + otAtNew * newHourlyForOT;
          pay = splitAccrual.accruedPay;
          accrualTotalOriginalCurrency = splitAccrual.oldPortion + splitAccrual.newPortion;
          proratedNote = `${splitAccrual.oldEarnedDayUnits.toFixed(2)}/${splitAccrual.oldScheduledDays} earned days @ ₱${oldMonthly.toLocaleString()}/mo · ${splitAccrual.newEarnedDayUnits.toFixed(2)}/${splitAccrual.newScheduledDays} earned days @ ₱${newMonthly.toLocaleString()}/mo${isStillAccruing ? ' · accruing' : ''}`;
        } else {
          // Hourly: split hours by date
          const datesMap = hoursByDate[c.id] || {};
          let hrsAtOld = 0;
          let hrsAtNew = 0;
          for (const [date, h] of Object.entries(datesMap)) {
            if (date < changeInPeriod.effective_date) hrsAtOld += h;
            else hrsAtNew += h;
          }
          derivedHourlyRate = newHourly;
          overtimePay = hrs.overtime * newHourly;
          pay = hrsAtOld * oldHourly + hrsAtNew * newHourly;
          proratedNote = `${hrsAtOld.toFixed(1)}h @ ₱${oldHourly}/hr · ${hrsAtNew.toFixed(1)}h @ ₱${newHourly}/hr`;
        }
      } else {
        // No change in period — use rate in effect at period start (or current hub_users rate)
        const effectiveRate = rateAtStart || null;
        const monthly = effectiveRate?.monthly_rate ?? c.monthly_rate ?? 0;
        const hourly  = effectiveRate?.hourly_rate  ?? c.hourly_rate  ?? 0;

        // For fixed: use explicit hourly_rate as OT rate if set, else derive from monthly
        derivedHourlyRate = payType === 'fixed' ? (hourly || monthly / standardMonthlyHours(hoursPerDay)) : hourly;

        if (payType === 'hourly') {
          overtimePay = hrs.overtime * derivedHourlyRate;
          pay = hrs.capped * derivedHourlyRate;
        } else {
          overtimePay = hrs.overtime * derivedHourlyRate;
          const today = localToday();
          const isCurrentPeriod = today >= selectedPeriod.start && today <= selectedPeriod.end;
          const autoPayroll = isAutoPayrollContractor(c as Contractor);
          const fixedAccrual = computeFixedAccrual({
            periodStart: selectedPeriod.start,
            periodEnd: selectedPeriod.end,
            monthlyRate: monthly,
            workDays: c.work_days,
            cappedHours: autoPayroll ? Number.MAX_SAFE_INTEGER : hrs.capped,
            hoursPerDay,
          });
          const isStillAccruing = !autoPayroll && isCurrentPeriod
            && fixedAccrual.earnedDayUnits > 0
            && fixedAccrual.earnedDayUnits < fixedAccrual.totalScheduledDays;
          pay = fixedAccrual.accruedPay;
          prorated = true;
          accrualTotalOriginalCurrency = fixedAccrual.fullPeriodPay;
          proratedNote = autoPayroll
            ? `auto-included full cutoff`
            : `${fixedAccrual.earnedDayUnits.toFixed(2)}/${fixedAccrual.totalScheduledDays} earned days${isStillAccruing ? ' · accruing' : ''}`;
        }
      }

      const isUSD = c.currency === 'USD';
      const payInPHP = isUSD ? pay * usdRate : pay;

      // If a payout was manually saved with overtime_pay, honour that over the recalculated value
      const calculatedOTPHP = isUSD ? overtimePay * usdRate : overtimePay;
      const resolvedOTPHP = savedOTPay[c.id] != null ? savedOTPay[c.id] : calculatedOTPHP;
      const resolvedOTHours = resolvedOTPHP !== calculatedOTPHP && derivedHourlyRate > 0
        ? resolvedOTPHP / derivedHourlyRate
        : hrs.overtime;

      const isAccruing = prorated && proratedNote?.includes('accruing');

      // Per-day breakdown of days worked + hours logged this period (shown when the row is expanded)
      const billedByDate = hoursByDate[c.id] || {};
      const otByDate = overtimeByDate[c.id] || {};
      const dailyBreakdown: DayHours[] = Object.keys(billedByDate)
        .sort()
        .map((date) => ({
          date,
          billed: parseFloat((billedByDate[date] || 0).toFixed(2)),
          overtime: parseFloat((otByDate[date] || 0).toFixed(2)),
          leave: leaveByDate[c.id]?.has(date) || undefined,
        }));

      return {
        contractor: c as Contractor,
        hours: parseFloat(hrs.raw.toFixed(2)),
        cappedHours: parseFloat(hrs.capped.toFixed(2)),
        overtimeHours: parseFloat(resolvedOTHours.toFixed(2)),
        overtimePay: parseFloat(resolvedOTPHP.toFixed(2)),
        derivedHourlyRate: parseFloat(derivedHourlyRate.toFixed(2)),
        pay: payInPHP,
        payOriginalCurrency: isUSD ? parseFloat(pay.toFixed(2)) : undefined,
        days: hrs.days,
        dailyBreakdown,
        prorated,
        proratedNote,
        noRateOnFile,
        accruing: isAccruing,
        accrualTotal: isAccruing && accrualTotalOriginalCurrency !== undefined
          ? (isUSD ? accrualTotalOriginalCurrency * usdRate : accrualTotalOriginalCurrency)
          : undefined,
      };
    });

    result.sort((a, b) => b.pay - a.pay);
    if (mySeq !== payrollSeqRef.current) return; // a newer call superseded this one — discard
    setRows(result);
    } catch (_e) {
    } finally {
      if (mySeq === payrollSeqRef.current) setLoading(false);
    }
  };

  const totalPay = rows.reduce((s, r) => {
    const p = payoutsMap[r.contractor.id];
    const override = rowOverrides[r.contractor.id];
    const basePay = override?.pay !== undefined ? override.pay : r.pay;
    const otPay = override?.otHours !== undefined && override?.otRate !== undefined
      ? override.otHours * override.otRate
      : r.overtimePay;
    const adjs: any[] = p?.adjustments || [];
    const adjTotal = adjs.reduce((as: number, a: any) => as + (a.amount || 0), 0);
    return s + basePay + otPay + adjTotal;
  }, 0);
  const isSelectedPeriodClosed = closedPeriods.has(selectedPeriod.start);
  const getRowDisplayTotal = (row: PayRow) => {
    const payout = payoutsMap[row.contractor.id];
    if (isSelectedPeriodClosed && payout?.final_payout != null) {
      return Number(payout.final_payout);
    }

    const override = rowOverrides[row.contractor.id];
    const basePay = override?.pay !== undefined ? override.pay : row.pay;
    const otPay = override?.otHours !== undefined && override?.otRate !== undefined
      ? override.otHours * override.otRate
      : row.overtimePay;
    const adjs: any[] = payout?.adjustments || [];
    const adjTotal = adjs.reduce((s: number, a: any) => s + (a.amount || 0), 0);
    return basePay + otPay + adjTotal;
  };
  // --- Fund-transfer batch helpers (a period can hold more than one batch) ---
  const batchById: Record<string, any> = {};
  for (const b of batches) batchById[b.id] = b;
  // Paid / total counts per batch, derived from the payouts linked to each.
  const paidByBatch: Record<string, { paid: number; total: number }> = {};
  for (const p of Object.values(payoutsMap)) {
    if (!(p as any)?.batch_id) continue;
    const bid = (p as any).batch_id;
    (paidByBatch[bid] ??= { paid: 0, total: 0 }).total++;
    if ((p as any).status === 'paid') paidByBatch[bid].paid++;
  }
  const batchSettled = (b: any) =>
    b.contractor_count > 0 && (paidByBatch[b.id]?.paid ?? 0) >= b.contractor_count;
  // Approved payouts not yet attached to any transfer — these start the next one.
  const unbatchedApprovedRows = rows.filter(r => {
    const p = payoutsMap[r.contractor.id];
    return p?.status === 'hr_approved' && !p.batch_id;
  });
  // Closable only when every current employee is paid and every batch is
  // settled — so a leaver's early transfer being "complete" can't archive the
  // period out from under the rest of the team.
  const allVisibleRowsPaid =
    rows.length > 0 && rows.every(r => payoutsMap[r.contractor.id]?.status === 'paid');
  // The period after the selected one, if it isn't open for employees yet.
  // Offered on the same button as Close Period so it never gets forgotten.
  const nextPeriodToOpen = (() => {
    const idx = periods.findIndex(p => p.start === selectedPeriod.start);
    const nextP = idx !== -1 && idx < periods.length - 1 ? periods[idx + 1] : null;
    if (!nextP || (activePeriodStart && nextP.start <= activePeriodStart)) return null;
    return nextP;
  })();

  const canCloseSelectedPeriod =
    !isSelectedPeriodClosed &&
    batches.length > 0 &&
    allVisibleRowsPaid &&
    unbatchedApprovedRows.length === 0 &&
    batches.every(b => b.status === 'closed' || batchSettled(b));

  const closedBatchTotal = batches
    .filter(b => b.status === 'closed')
    .reduce((s, b) => s + Number(b.total_amount || 0), 0);
  const displayTotalPay = isSelectedPeriodClosed && closedBatchTotal > 0
    ? closedBatchTotal
    : rows.reduce((s, r) => s + getRowDisplayTotal(r), 0);

  useEffect(() => {
    if (rows.length > 0) {
      supabase.from('hub_payroll_cache').upsert(
        { period_start: selectedPeriod.start, computed_total: displayTotalPay, updated_at: new Date().toISOString() },
        { onConflict: 'period_start' }
      );
    }
  }, [displayTotalPay, selectedPeriod.start]);
  const totalHours = rows.reduce((s, r) => s + r.cappedHours, 0);
  const hourlyCount = rows.filter(r => r.contractor.payment_type === 'hourly').length;
  const fixedCount = rows.filter(r => r.contractor.payment_type === 'fixed').length;

  const downloadPDF = () => {
    const logoUrl = `${window.location.origin}/images/547b59870e776a20eb28e4f20931787c.png`;
    const win = window.open('', '_blank', 'width=1000,height=800');
    if (!win) return;

    const tableRows = rows.map(r => {
      const c = r.contractor;
      const isFixed = c.payment_type === 'fixed';
      const rate = isFixed
        ? `${fmt(c.monthly_rate || 0, 'PHP')}/mo`
        : `${fmt(c.hourly_rate || 0, 'PHP')}/hr`;
      const otCell = r.overtimeHours > 0
        ? `+${r.overtimeHours}h (${fmt(r.overtimePay, 'PHP')})`
        : '—';
      const total = getRowDisplayTotal(r);
      return `
        <tr>
          <td>${c.full_name}</td>
          <td>${c.department || '—'}</td>
          <td>${isFixed ? 'Fixed' : 'Hourly'}</td>
          <td>${rate}</td>
          <td>${r.days}</td>
          <td>${r.hours.toFixed(2)}h</td>
          <td>${r.cappedHours.toFixed(2)}h</td>
          <td>${otCell}</td>
          <td><strong>${fmt(total, 'PHP')}</strong></td>
        </tr>`;
    }).join('');

    win.document.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Payroll — ${selectedPeriod.label}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #111827; background: #fff; padding: 40px; }
    .header { display: flex; align-items: center; justify-content: space-between; border-bottom: 3px solid #FF6B35; padding-bottom: 20px; margin-bottom: 28px; }
    .header img { height: 48px; object-fit: contain; }
    .header-right { text-align: right; }
    .header-right h1 { font-size: 22px; font-weight: 700; color: #111827; }
    .header-right p { font-size: 13px; color: #6b7280; margin-top: 4px; }
    .summary { display: flex; gap: 24px; margin-bottom: 24px; }
    .summary-item { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px 18px; }
    .summary-item .label { font-size: 11px; color: #9ca3af; text-transform: uppercase; letter-spacing: 0.05em; }
    .summary-item .value { font-size: 18px; font-weight: 700; color: #111827; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th { background: #111827; color: #fff; padding: 10px 12px; text-align: left; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    td { padding: 10px 12px; border-bottom: 1px solid #f3f4f6; }
    tr:nth-child(even) td { background: #fafafa; }
    tfoot td { background: #f3f4f6 !important; font-weight: 700; border-top: 2px solid #e5e7eb; }
    .accent { color: #FF6B35; }
    .footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #e5e7eb; font-size: 11px; color: #9ca3af; text-align: center; }
    @media print { body { padding: 20px; } }
  </style>
</head>
<body>
  <div class="header">
    <img src="${logoUrl}" alt="Huna Creatives" onerror="this.style.display='none'" />
    <div class="header-right">
      <h1>Payroll Report</h1>
      <p>Period: <strong>${selectedPeriod.label}</strong></p>
      <p>Generated: ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</p>
    </div>
  </div>
  <div class="summary">
    <div class="summary-item">
      <div class="label">Total Payroll</div>
      <div class="value accent">${fmt(displayTotalPay, 'PHP')}</div>
    </div>
    <div class="summary-item">
      <div class="label">Total Hours</div>
      <div class="value">${totalHours.toFixed(1)}h</div>
    </div>
    <div class="summary-item">
      <div class="label">Employees</div>
      <div class="value">${rows.length}</div>
    </div>
    <div class="summary-item">
      <div class="label">Hourly / Fixed</div>
      <div class="value">${hourlyCount} / ${fixedCount}</div>
    </div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Employee</th>
        <th>Department</th>
        <th>Type</th>
        <th>Rate</th>
        <th>Days</th>
        <th>Raw Hours</th>
        <th>Billed Hours</th>
        <th>Overtime</th>
        <th>Pay</th>
      </tr>
    </thead>
    <tbody>${tableRows}</tbody>
    <tfoot>
      <tr>
        <td colspan="6">Total</td>
        <td>${totalHours.toFixed(2)}h</td>
        <td></td>
        <td>${fmt(displayTotalPay, 'PHP')}</td>
      </tr>
    </tfoot>
  </table>
  <div class="footer">Huna Creatives · Payroll · ${selectedPeriod.label}</div>
  <script>window.onload = function() { setTimeout(function() { window.print(); }, 400); };<\/script>
</body>
</html>`);
    win.document.close();
  };

  return (
    <AdminLayout title="Payroll">
      <div className="space-y-5">

        {/* Payroll cutoff banner — hidden for closed periods */}
        {!closedPeriods.has(selectedPeriod.start) && (() => {
          const cutoff = getNextPayrollCutoff();
          if (cutoff.daysAway > 3) return null;
          const urgent = cutoff.daysAway <= 3;
          const soon = cutoff.daysAway <= 7;
          return (
            <div className={`flex items-center gap-3 rounded-xl px-4 py-3 border ${urgent ? 'bg-red-50 border-red-200' : soon ? 'bg-amber-50 border-amber-200' : 'bg-gray-50 border-gray-200'}`}>
              <i className={`ri-calendar-check-line text-lg flex-shrink-0 ${urgent ? 'text-red-500' : soon ? 'text-amber-500' : 'text-gray-400'}`}></i>
              <div className="min-w-0">
                <p className={`text-xs font-semibold ${urgent ? 'text-red-700' : soon ? 'text-amber-700' : 'text-gray-600'}`}>
                  Payroll processing deadline — {cutoff.label}
                </p>
                <p className={`text-xs ${urgent ? 'text-red-500' : soon ? 'text-amber-500' : 'text-gray-400'}`}>
                  {cutoff.daysAway === 0 ? 'Due today — review and approve all pending payslips' : cutoff.daysAway === 1 ? 'Due tomorrow — ensure all submissions are reviewed' : `${cutoff.daysAway} days remaining to process this period`}
                </p>
              </div>
              {urgent && <span className="ml-auto text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full bg-red-100 text-red-600 flex-shrink-0">Urgent</span>}
              {!urgent && soon && <span className="ml-auto text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full bg-amber-100 text-amber-600 flex-shrink-0">Soon</span>}
            </div>
          );
        })()}

        {rows.some(r => r.noRateOnFile) && (
          <div className="flex items-start gap-3 px-4 py-2.5 rounded-xl bg-red-50 border border-red-100">
            <i className="ri-error-warning-line text-red-500 mt-0.5"></i>
            <p className="text-xs font-semibold text-red-700 flex-1 min-w-0">
              No rate on file for {rows.filter(r => r.noRateOnFile).map(r => r.contractor.full_name).join(', ')}.
              {' '}Their pay is calculating as zero, not because they earned nothing — set a rate before approving.
            </p>
          </div>
        )}

        {slackSyncFailed && (
          <div className="flex items-center gap-3 px-4 py-2.5 rounded-xl bg-red-50 border border-red-100">
            <i className="ri-error-warning-line text-red-500"></i>
            <p className="text-xs font-semibold text-red-700 flex-1 min-w-0">
              Slack hours sync failed — today's hours may show as zero until this is fixed.
            </p>
            <button
              onClick={refreshPayrollPage}
              disabled={refreshing}
              className="text-xs font-semibold text-red-700 underline underline-offset-2 hover:text-red-800 cursor-pointer disabled:opacity-50 flex-shrink-0"
            >
              {refreshing ? 'Retrying…' : 'Retry sync'}
            </button>
          </div>
        )}

        {/* Header card */}
        <div className="bg-[#111827] rounded-2xl p-4 sm:p-5 text-white">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
            {/* Left: period selector + KPIs */}
            <div className="flex-1 min-w-0">
              {/* Period controls */}
              <div className="flex items-center gap-2 flex-nowrap overflow-x-auto scrollbar-hide sm:flex-wrap mb-3 sm:mb-5">
                <select
                  value={selectedYear}
                  onChange={e => handleYearChange(e.target.value)}
                  className="flex-shrink-0 bg-white/10 border border-white/10 text-white text-xs rounded-lg px-3 py-2 sm:py-1.5 focus:outline-none focus:ring-1 focus:ring-white/30 cursor-pointer appearance-none"
                >
                  {years.map(y => <option key={y} value={y} className="text-gray-900 bg-white">{y}</option>)}
                </select>
                <select
                  value={selectedMonth}
                  onChange={e => handleMonthChange(e.target.value)}
                  className="flex-shrink-0 bg-white/10 border border-white/10 text-white text-xs rounded-lg px-3 py-2 sm:py-1.5 focus:outline-none focus:ring-1 focus:ring-white/30 cursor-pointer appearance-none"
                >
                  {monthsInYear.map(m => (
                    <option key={m} value={m} className="text-gray-900 bg-white">{FULL_MONTHS[parseInt(m.slice(5, 7)) - 1]}</option>
                  ))}
                </select>
                <select
                  value={selectedPeriod.start}
                  onChange={e => {
                    const picked = periodsInMonth.find(p => p.start === e.target.value);
                    if (picked) setSelectedPeriod(picked);
                  }}
                  className="flex-1 sm:flex-none min-w-[140px] sm:min-w-[220px] bg-white/10 border border-white/10 text-white text-xs rounded-lg px-3 py-2 sm:py-1.5 focus:outline-none focus:ring-1 focus:ring-white/30 cursor-pointer appearance-none"
                >
                  {openPeriodsInMonth.map((p) => (
                    <option key={p.start} value={p.start} className="text-gray-900 bg-white">
                      {p.label}
                    </option>
                  ))}
                  {archivedPeriodsInMonth.length > 0 && (
                    <option disabled className="text-gray-500 bg-white">────────</option>
                  )}
                  {archivedPeriodsInMonth.map((p) => (
                    <option key={p.start} value={p.start} className="text-gray-900 bg-white">
                      {p.label} (Archived)
                    </option>
                  ))}
                </select>
                <button
                  onClick={refreshPayrollPage}
                  disabled={refreshing || loading || workflowLoading}
                  title="Refresh payroll data and submission statuses"
                  className="flex-shrink-0 bg-white/10 border border-white/10 text-white/60 hover:text-white hover:bg-white/20 text-xs rounded-lg px-2.5 py-2 sm:py-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <i className={`${refreshing ? 'ri-loader-4-line animate-spin' : 'ri-refresh-line'}`}></i>
                </button>
                {(() => {
                  const idx = periods.findIndex(p => p.start === selectedPeriod.start);
                  const nextP = idx !== -1 && idx < periods.length - 1 ? periods[idx + 1] : null;
                  if (!nextP) return null;
                  // Already open (or a later period is): offering to "open" it
                  // again from an archived view would move payroll backwards.
                  if (activePeriodStart && nextP.start <= activePeriodStart) return null;
                  // Once everyone's paid, the Fund Transfer card offers it on the Close button instead.
                  if (canCloseSelectedPeriod || isSelectedPeriodClosed) return null;
                  return (
                    <span className="flex-shrink-0 flex items-center gap-1.5">
                      <button
                        onClick={openNextPeriod}
                        disabled={openingNextPeriod}
                        title={`Open ${nextP.label} for employees`}
                        className="flex items-center gap-1.5 bg-[#FF6B35] hover:bg-[#e55a27] disabled:opacity-50 text-white text-xs font-semibold rounded-lg px-3 py-1.5 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {openingNextPeriod ? <i className="ri-loader-4-line animate-spin"></i> : <i className="ri-arrow-right-circle-line"></i>}
                        Open {nextP.label}
                      </button>
                      <InfoHint id="run-payroll" />
                    </span>
                  );
                })()}
              </div>

              {/* KPIs inline */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-2.5 sm:gap-4">
                {[
                  { label: 'Total Payroll', value: fmt(displayTotalPay, 'PHP'), accent: true },
                  { label: 'Total Hours', value: `${totalHours.toFixed(1)}h` },
                  { label: 'Hourly', value: `${hourlyCount} employee${hourlyCount !== 1 ? 's' : ''}` },
                  { label: 'Fixed Rate', value: `${fixedCount} employee${fixedCount !== 1 ? 's' : ''}` },
                ].map((k) => (
                  <div key={k.label}>
                    <p className="text-white/40 text-[10px] sm:text-[11px] uppercase tracking-wide mb-0.5 sm:mb-1">{k.label}</p>
                    <p className={`text-base sm:text-lg font-bold tabular-nums leading-tight ${k.accent ? 'text-[#FF6B35]' : 'text-white'}`}>{k.value}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Right: export + USD rate */}
            <div className="flex flex-col gap-3 sm:items-end flex-shrink-0">
              <div className="flex gap-2 w-full sm:w-auto">
                <button
                  onClick={() => {
                    const headers = ['Employee', 'Department', 'Type', 'Rate', 'Days', 'Raw Hours', 'Billed Hours', 'Overtime Hours', 'Overtime Pay (PHP)', 'Pay (PHP)'];
                    const csvRows = rows.map(r => {
                      const c = r.contractor;
                      const p = payoutsMap[c.id];
                      const adjs: any[] = p?.adjustments || [];
                      const adjTotal = adjs.reduce((s: number, a: any) => s + (a.amount || 0), 0);
                      const override = rowOverrides[c.id];
                      const displayPay = override?.pay !== undefined ? override.pay : r.pay;
                      const displayOT = override?.otHours !== undefined && override?.otRate !== undefined ? override.otHours * override.otRate : r.overtimePay;
                      const total = getRowDisplayTotal(r);
                      const rate = c.payment_type === 'fixed' ? `${c.monthly_rate}/mo` : `${c.hourly_rate}/hr`;
                      return [c.full_name, c.department || '', c.payment_type, rate, r.days, r.hours.toFixed(2), r.cappedHours.toFixed(2), r.overtimeHours.toFixed(2), r.overtimePay.toFixed(2), total.toFixed(2)];
                    });
                    const csv = [headers, ...csvRows].map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
                    const blob = new Blob([csv], { type: 'text/csv' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `payroll-${selectedPeriod.label.replace(/[^a-z0-9]/gi, '-')}.csv`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  disabled={loading || rows.length === 0}
                  className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2.5 sm:py-1.5 rounded-lg text-xs font-medium bg-white/10 text-white/70 hover:bg-white/20 hover:text-white transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <i className="ri-file-excel-line text-sm"></i>
                  CSV
                </button>
                <button
                  onClick={downloadPDF}
                  disabled={loading || rows.length === 0}
                  className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2.5 sm:py-1.5 rounded-lg text-xs font-medium bg-[#FF6B35] text-white hover:bg-[#e55a27] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <i className="ri-file-pdf-line text-sm"></i>
                  PDF
                </button>
                {closedPeriods.has(selectedPeriod.start) && (
                  <button
                    onClick={savePayrollToDrive}
                    disabled={loading || rows.length === 0 || savingToDrive}
                    className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2.5 sm:py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                      isPdfSavedToDrive
                        ? 'bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/20 hover:text-white'
                        : 'bg-white/10 text-white/70 hover:bg-white/20 hover:text-white'
                    }`}
                    title={isPdfSavedToDrive ? 'This closed payroll PDF has already been saved to Google Drive' : 'Save the closed payroll report as a PDF in Google Drive'}
                  >
                    <i className={`${savingToDrive ? 'ri-loader-4-line animate-spin' : isPdfSavedToDrive ? 'ri-check-line' : 'ri-google-fill'} text-sm`}></i>
                    <span className="hidden sm:inline">{savingToDrive ? 'Saving…' : isPdfSavedToDrive ? 'Already Saved to Drive' : 'Save PDF to Drive'}</span>
                    <span className="sm:hidden">{savingToDrive ? 'Saving…' : isPdfSavedToDrive ? 'Saved' : 'To Drive'}</span>
                  </button>
                )}
              </div>

              {rows.some(r => r.contractor.currency === 'USD') && (
                <div className="flex items-center gap-2 bg-white/10 rounded-xl px-3 py-2">
                  <i className="ri-exchange-dollar-line text-white/40 text-sm"></i>
                  <span className="text-white/50 text-xs">1 USD =</span>
                  {isOwner ? (
                    <div className="flex items-center gap-0.5">
                      <span className="text-white/50 text-xs">₱</span>
                      <input
                        type="number"
                        value={usdRate}
                        onChange={e => setUsdRate(Number(e.target.value))}
                        onBlur={e => setSetting('usd_rate', e.target.value)}
                        step="0.01"
                        min="1"
                        className="w-16 text-xs font-bold text-white bg-white/10 border border-white/20 rounded-lg px-2 py-1 focus:outline-none focus:ring-1 focus:ring-white/30"
                      />
                    </div>
                  ) : (
                    <span className="text-white text-xs font-bold">₱{usdRate}</span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Info strip */}
          <div className="hidden sm:flex mt-4 pt-4 border-t border-white/10 items-center gap-2">
            <i className="ri-information-line text-white/30 text-sm flex-shrink-0"></i>
            <p className="text-white/30 text-[11px]">
              Hours from Slack · 8h daily cap · Fixed-rate contractors earn <strong className="text-white/40 font-medium">day equivalents from capped hours</strong>
            </p>
          </div>
        </div>

        {/* Table */}
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <i className="ri-loader-4-line animate-spin text-2xl text-gray-300"></i>
          </div>
        ) : (
          <>
          {/* Mobile cards */}
          <div className="md:hidden space-y-3">
            {rows.length === 0 ? (
              <div className="bg-white rounded-xl border border-gray-100 p-8 text-center text-sm text-gray-400">No employee data found</div>
            ) : rows.map((r) => {
              const c = r.contractor;
              const isFixed = c.payment_type === 'fixed' || c.payment_type === 'fixed_flexible';
              const isUSD = c.currency === 'USD';
              const rateLabel = isFixed
                ? isUSD ? `$${(c.monthly_rate || 0).toLocaleString()}/mo` : `₱${(c.monthly_rate || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 })}/mo`
                : isUSD ? `$${c.hourly_rate}/hr` : `₱${(c.hourly_rate || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 })}/hr`;
              const override = rowOverrides[c.id];
              const displayPay = override?.pay !== undefined ? override.pay : r.pay;
              const displayHours = override?.hours !== undefined ? override.hours : r.cappedHours;
              const p = payoutsMap[c.id];
              // If already paid but new hours exist (post-payment), reset to pending so admin can approve the new hours
              const effectivePayout = (p?.status === 'paid' && r.cappedHours > 0) ? null : p;
              const adjs: { label: string; amount: number }[] = p?.adjustments || [];
              const adjTotal = adjs.reduce((s, i) => s + i.amount, 0);
              const displayOTHours = override?.otHours !== undefined ? override.otHours : r.overtimeHours;
              const displayOTPay = override?.otHours !== undefined && override?.otRate !== undefined ? override.otHours * override.otRate : r.overtimePay;
              const total = getRowDisplayTotal(r);
              const dispute = p ? disputesMap[p.id] : null;
              const hoursExceeded = r.hours > r.cappedHours;

              return (
                <div key={c.id} className="bg-white rounded-xl border border-gray-100 p-4">
                  {/* Employee row */}
                  <div className="flex items-center gap-3 mb-3">
                    <Avatar name={c.full_name} url={c.avatar_url} size={8} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="font-semibold text-gray-900 text-sm truncate">{c.full_name}</p>
                        {override && <span className="text-[10px] px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded-full font-medium flex-shrink-0">edited</span>}
                        {dispute && <span className="text-[10px] px-1.5 py-0.5 bg-rose-100 text-rose-600 rounded-full font-medium flex items-center gap-0.5 flex-shrink-0"><i className="ri-flag-fill text-[9px]"></i>flagged</span>}
                      </div>
                      <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${isFixed ? 'bg-purple-50 text-purple-600' : 'bg-sky-50 text-sky-600'}`}>
                          {c.payment_type === 'fixed' ? 'Fixed' : c.payment_type === 'fixed_flexible' ? 'Flex' : 'Hourly'}
                        </span>
                        <span className="text-xs text-gray-400">{rateLabel}</span>
                        {c.department && <><span className="text-gray-200">·</span><span className="text-xs text-gray-400">{c.department}</span></>}
                      </div>
                    </div>
                    <button onClick={() => setBankInfoContractor(c)} title="View bank details" className="text-gray-300 hover:text-[#FF6B35] cursor-pointer flex-shrink-0">
                      <i className="ri-bank-line text-sm"></i>
                    </button>
                    <button onClick={() => openNotice(r)} title="Notice to explain" className="text-gray-300 hover:text-amber-600 cursor-pointer flex-shrink-0">
                      <i className="ri-file-warning-line text-sm"></i>
                    </button>
                    <button onClick={() => openEditRow(r)} className="text-gray-300 hover:text-[#FF6B35] cursor-pointer flex-shrink-0">
                      <i className="ri-edit-line text-sm"></i>
                    </button>
                  </div>

                  {/* Stats row — tap anywhere to see the daily breakdown */}
                  <button
                    type="button"
                    onClick={() => toggleRowExpanded(c.id)}
                    title="Show daily hours"
                    className={`relative w-full text-left cursor-pointer group grid grid-cols-3 gap-2 ${expandedRows.has(c.id) ? '' : 'mb-3'}`}
                  >
                    <i className={`ri-arrow-down-s-line absolute -top-1 right-0.5 text-sm text-gray-300 group-hover:text-gray-400 transition-transform ${expandedRows.has(c.id) ? 'rotate-180' : ''}`}></i>
                    <div className="bg-gray-50 group-hover:bg-gray-100 group-active:bg-gray-100 rounded-lg px-3 py-2 transition-colors">
                      <p className="text-[10px] text-gray-400 mb-0.5">Billed</p>
                      <p className="text-sm font-semibold text-gray-900">{displayHours.toFixed(1)}h</p>
                      <p className="text-[10px] text-gray-400">{r.days}d{hoursExceeded ? <span className="text-amber-500 ml-0.5">⚠</span> : ''}</p>
                    </div>
                    <div className="bg-gray-50 group-hover:bg-gray-100 group-active:bg-gray-100 rounded-lg px-3 py-2 transition-colors">
                      <p className="text-[10px] text-gray-400 mb-0.5">Overtime</p>
                      {displayOTHours > 0 ? (
                        <>
                          <p className="text-sm font-semibold text-violet-700">+{displayOTHours}h</p>
                          <p className="text-[10px] text-gray-400">{fmt(displayOTPay, 'PHP')}</p>
                        </>
                      ) : (
                        <p className="text-sm text-gray-300">—</p>
                      )}
                    </div>
                    <div className="bg-gray-50 group-hover:bg-gray-100 group-active:bg-gray-100 rounded-lg px-3 py-2 transition-colors">
                      <p className="text-[10px] text-gray-400 mb-0.5">Pay</p>
                      <p className="text-sm font-bold text-gray-900 tabular-nums">{fmt(total, 'PHP')}</p>
                      {(r.prorated || r.accruing) && (
                        <p className="text-[10px] text-sky-500">{r.accruing ? 'accruing' : 'prorated'}</p>
                      )}
                      {r.noRateOnFile && (
                        <p className="text-[10px] font-semibold text-red-600">no rate on file</p>
                      )}
                    </div>
                  </button>

                  {expandedRows.has(c.id) && (
                    <div className="mb-3 -mt-1">
                      <DailyBreakdownPanel days={r.dailyBreakdown} fullDay={deriveHoursPerDay(r.contractor.shift_start, r.contractor.shift_end)} />
                    </div>
                  )}

                  {dispute && (
                    <div className="mb-3">{renderDisputeBanner(dispute, p)}</div>
                  )}

                  {(noticesMap[c.id] ?? []).map(n => (
                    <div key={n.id} className="mb-3">{renderNoticeBanner(n, c.full_name)}</div>
                  ))}

                  {/* Action row */}
                  <div className="flex items-center justify-between pt-3 border-t border-gray-50">
                    {(() => {
                      if (!effectivePayout || effectivePayout.status === 'pending') return <span className="text-xs text-gray-400">Pending</span>;
                      const cfg = {
                        submitted:   { label: 'Submitted',   cls: 'bg-amber-100 text-amber-700' },
                        hr_approved: { label: 'HR Approved', cls: 'bg-sky-100 text-sky-700' },
                        paid:        { label: 'Paid',        cls: 'bg-emerald-100 text-emerald-700' },
                      }[effectivePayout.status as string] || { label: effectivePayout.status, cls: 'bg-gray-100 text-gray-500' };
                      return (
                        <div className="flex items-center gap-1.5">
                          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${cfg.cls}`}>{cfg.label}</span>
                          {effectivePayout.status === 'paid' && effectivePayout.payslip_sent_at && (
                            <span title={`Receipt sent ${new Date(effectivePayout.payslip_sent_at).toLocaleString()}`} className="text-emerald-400"><i className="ri-mail-check-line text-xs"></i></span>
                          )}
                          {effectivePayout.status === 'paid' && !effectivePayout.payslip_sent_at && (
                            <span title="Receipt email pending" className="text-amber-400"><i className="ri-mail-line text-xs"></i></span>
                          )}
                        </div>
                      );
                    })()}
                    <div className="flex items-center gap-2">
                      {confirmCancelId === c.id ? (
                        <>
                          <span className="text-xs text-gray-500">Undo?</span>
                          <button onClick={() => cancelPayout(c.id)} disabled={workflowLoading} className="text-xs px-2 py-1 bg-rose-500 text-white rounded-lg cursor-pointer disabled:opacity-40">Yes</button>
                          <button onClick={() => setConfirmCancelId(null)} className="text-xs px-2 py-1 bg-gray-100 text-gray-600 rounded-lg cursor-pointer">No</button>
                        </>
                      ) : (
                        <>
                          {effectivePayout && effectivePayout.status !== 'pending' && (
                            <button onClick={() => setConfirmCancelId(c.id)} className="text-gray-300 hover:text-rose-400 cursor-pointer">
                              <i className="ri-arrow-go-back-line text-sm"></i>
                            </button>
                          )}
                          {(() => {
                            const pBatch = effectivePayout?.batch_id ? batchById[effectivePayout.batch_id] : null;
                            const batchApproved = pBatch?.status === 'owner_approved';
                            if (effectivePayout?.status === 'paid') return <i className="ri-checkbox-circle-fill text-emerald-400 text-base"></i>;
                            if (batchApproved && effectivePayout?.status === 'hr_approved') return (
                              <button onClick={() => markPaid(c.id)} disabled={workflowLoading || isSelectedPeriodClosed} className="text-xs px-3 py-1.5 bg-emerald-500 text-white rounded-lg cursor-pointer disabled:opacity-40 font-medium">Mark Paid</button>
                            );
                            if (!effectivePayout || effectivePayout.status === 'pending' || effectivePayout.status === 'submitted') return (
                              <button onClick={() => approvePayout(c.id, r.pay)} disabled={workflowLoading || isSelectedPeriodClosed} className="text-xs px-3 py-1.5 bg-[#111827] text-white rounded-lg cursor-pointer disabled:opacity-40 font-medium">Approve</button>
                            );
                            return null;
                          })()}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {rows.length > 0 && (
              <div className="bg-gray-50 rounded-xl border border-gray-100 px-4 py-3 flex justify-between items-center">
                <span className="text-sm font-semibold text-gray-700">Total</span>
                <div className="flex items-center gap-3">
                  {!isSelectedPeriodClosed && rows.some(r => { const p = payoutsMap[r.contractor.id]; return !p || p.status === 'pending' || p.status === 'submitted'; }) && (
                    <button onClick={approveAll} disabled={workflowLoading} className="text-xs px-3 py-1.5 bg-[#111827] text-white rounded-lg cursor-pointer disabled:opacity-40 font-medium whitespace-nowrap">
                      Approve All
                    </button>
                  )}
                  <div className="text-right">
                    <p className="text-sm font-bold text-gray-900">{fmt(displayTotalPay, 'PHP')}</p>
                    <p className="text-xs text-gray-400">{totalHours.toFixed(1)}h</p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Desktop table */}
          <div className="hidden md:block bg-white rounded-xl border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50/80">
                    {[
                      { label: 'Employee', cls: 'w-64' },
                      { label: 'Hours', cls: 'w-36' },
                      { label: 'Overtime', cls: 'w-32' },
                      { label: 'Pay', cls: 'w-48' },
                      { label: '', cls: 'w-36' },
                    ].map(h => (
                      <th key={h.label} className={`text-left text-xs text-gray-400 font-medium px-5 py-3.5 ${h.cls}`}>{h.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center py-12 text-gray-400 text-sm">
                        No employee data found
                      </td>
                    </tr>
                  ) : rows.map((r) => {
                    const c = r.contractor;
                    const isFixed = c.payment_type === 'fixed' || c.payment_type === 'fixed_flexible';
                    const isUSD = c.currency === 'USD';
                    const rateLabel = isFixed
                      ? isUSD
                        ? `$${(c.monthly_rate || 0).toLocaleString()}/mo`
                        : `₱${(c.monthly_rate || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 })}/mo`
                      : isUSD
                        ? `$${c.hourly_rate}/hr`
                        : `₱${(c.hourly_rate || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 })}/hr`;
                    const otRateLabel = isFixed
                      // A fixed monthly rate ÷ standard hours rarely divides evenly
                      // (₱28,000 ÷ 176 = 159.0909…), so round for display only.
                      ? isUSD
                        ? `$${r.derivedHourlyRate.toLocaleString('en-US', { maximumFractionDigits: 2 })} OT`
                        : `₱${r.derivedHourlyRate.toLocaleString('en-PH', { maximumFractionDigits: 2 })} OT`
                      : null;
                    const hoursExceeded = r.hours > r.cappedHours;
                    const override = rowOverrides[c.id];
                    const displayPay = override?.pay !== undefined ? override.pay : r.pay;
                    const displayHours = override?.hours !== undefined ? override.hours : r.cappedHours;
                    const p = payoutsMap[c.id];
                    const effectivePayout = (p?.status === 'paid' && r.cappedHours > 0) ? null : p;
                    const adjs: { label: string; amount: number }[] = p?.adjustments || [];
                    const adjTotal = adjs.reduce((s: number, i: { label: string; amount: number }) => s + i.amount, 0);
                    const displayOTHours = override?.otHours !== undefined ? override.otHours : r.overtimeHours;
                    const displayOTPay = override?.otHours !== undefined && override?.otRate !== undefined
                      ? override.otHours * override.otRate
                      : r.overtimePay;
                    const total = getRowDisplayTotal(r);
                    const dispute = p ? disputesMap[p.id] : null;

                    return (
                      <Fragment key={c.id}>
                      <tr className="hover:bg-gray-50/60 transition-colors group cursor-pointer" onClick={() => toggleRowExpanded(c.id)}>
                        {/* Employee */}
                        <td className="px-5 py-4">
                          <div className="flex items-center gap-3">
                            <i className={`ri-arrow-down-s-line text-gray-300 group-hover:text-gray-500 transition-transform flex-shrink-0 ${expandedRows.has(c.id) ? 'rotate-180' : ''}`} title="Show daily hours"></i>
                            <Avatar name={c.full_name} url={c.avatar_url} size={8} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <p className="font-semibold text-gray-900 text-sm leading-tight truncate">{c.full_name}</p>
                                {override && <span className="text-[10px] px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded-full font-medium flex-shrink-0">edited</span>}
                                {dispute && <span className="text-[10px] px-1.5 py-0.5 bg-rose-100 text-rose-600 rounded-full font-medium flex items-center gap-0.5 flex-shrink-0"><i className="ri-flag-fill text-[9px]"></i>flagged</span>}
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                                {c.department && <span className="text-xs text-gray-400 truncate">{c.department}</span>}
                                <span className="text-gray-200 flex-shrink-0">·</span>
                                <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium flex-shrink-0 ${isFixed ? 'bg-purple-50 text-purple-600' : 'bg-sky-50 text-sky-600'}`}>
                                  {c.payment_type === 'fixed' ? 'Fixed' : c.payment_type === 'fixed_flexible' ? 'Flex' : 'Hourly'}
                                </span>
                                <span className="text-xs text-gray-400 flex-shrink-0">{rateLabel}</span>
                                {otRateLabel && <><span className="text-gray-200 flex-shrink-0">·</span><span className="text-xs text-gray-400 flex-shrink-0">{otRateLabel}</span></>}
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* Hours */}
                        <td className="px-5 py-4">
                          <div>
                            <p className="text-sm font-semibold text-gray-900">{displayHours.toFixed(2)}h</p>
                            <p className="text-xs text-gray-400 mt-0.5">{r.days} day{r.days !== 1 ? 's' : ''}</p>
                            {hoursExceeded && (
                              <p className="text-[10px] text-amber-500 mt-0.5 flex items-center gap-0.5">
                                <i className="ri-error-warning-line"></i> Raw {r.hours.toFixed(2)}h capped
                              </p>
                            )}
                            {override?.hours !== undefined && (
                              <p className="text-[10px] text-gray-400 line-through">{r.cappedHours.toFixed(2)}h</p>
                            )}
                          </div>
                        </td>

                        {/* Overtime */}
                        <td className="px-5 py-4">
                          {displayOTHours > 0 ? (
                            <div>
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-violet-700 bg-violet-50 px-2 py-0.5 rounded-full">
                                +{displayOTHours}h OT
                              </span>
                              <p className="text-xs text-gray-500 mt-1">
                                {isUSD
                                  ? `$${(displayOTHours * (c.hourly_rate || 0)).toFixed(2)} → ${fmt(displayOTPay, 'PHP')}`
                                  : fmt(displayOTPay, 'PHP')}
                              </p>
                            </div>
                          ) : (
                            <span className="text-gray-300 text-sm">—</span>
                          )}
                        </td>

                        {/* Pay */}
                        <td className="px-5 py-4">
                          <div>
                            <p className="text-sm font-semibold text-gray-900 tabular-nums">{fmt(total, 'PHP')}</p>
                            {/* Single metadata line */}
                            {(() => {
                              const parts: string[] = [];
                              if (r.accruing) parts.push('accruing');
                              else if (r.prorated && r.proratedNote) parts.push(r.proratedNote);
                              if (isUSD && r.payOriginalCurrency !== undefined) parts.push(`$${r.payOriginalCurrency.toFixed(2)} × ₱${usdRate.toFixed(2)}`);
                              if (r.accruing && r.accrualTotal !== undefined) parts.push(`full ${fmt(r.accrualTotal, 'PHP')}`);
                              if (isFixed && r.days === 0 && !r.prorated) parts.push('no attendance');
                              if (parts.length === 0) return null;
                              return <p className="text-[11px] text-gray-400 mt-0.5 leading-snug">{parts.join(' · ')}</p>;
                            })()}
                            {/* Adjustments */}
                            {adjTotal !== 0 && (
                              <div className="mt-1.5 pt-1.5 border-t border-gray-100 space-y-0.5">
                                <p className="text-[10px] text-gray-400">Base {fmt(displayPay, 'PHP')}</p>
                                {adjs.map((a, i) => (
                                  <p key={i} className={`text-[10px] font-medium ${a.amount >= 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
                                    {a.amount > 0 ? '+' : ''}{fmt(a.amount, 'PHP')} · {a.label}
                                  </p>
                                ))}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* Status + Action */}
                        <td className="px-5 py-4" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => setBankInfoContractor(c)}
                              title="View bank details"
                              className="w-7 h-7 flex items-center justify-center rounded-lg text-gray-400 hover:text-[#FF6B35] hover:bg-orange-50 transition-colors cursor-pointer flex-shrink-0"
                            >
                              <i className="ri-bank-line text-sm"></i>
                            </button>
                            <button
                              onClick={() => openNotice(r)}
                              title="Notice to explain"
                              className="w-7 h-7 flex items-center justify-center rounded-lg text-gray-400 hover:text-amber-600 hover:bg-amber-50 transition-colors cursor-pointer flex-shrink-0"
                            >
                              <i className="ri-file-warning-line text-sm"></i>
                            </button>
                            <button
                              onClick={() => openEditRow(r)}
                              title="Edit payroll"
                              className="w-7 h-7 flex items-center justify-center rounded-lg text-gray-400 hover:text-[#FF6B35] hover:bg-orange-50 transition-colors cursor-pointer flex-shrink-0"
                            >
                              <i className="ri-edit-line text-sm"></i>
                            </button>
                            {confirmCancelId === c.id ? (
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs text-gray-500">Undo?</span>
                                <button onClick={() => cancelPayout(c.id)} disabled={workflowLoading}
                                  className="text-xs px-2 py-1 bg-rose-500 text-white rounded-lg hover:bg-rose-600 cursor-pointer disabled:opacity-40">Yes</button>
                                <button onClick={() => setConfirmCancelId(null)}
                                  className="text-xs px-2 py-1 bg-gray-100 text-gray-600 rounded-lg hover:bg-gray-200 cursor-pointer">No</button>
                              </div>
                            ) : (
                              <>
                                {(() => {
                                  if (!effectivePayout || effectivePayout.status === 'pending') return <span className="text-xs text-gray-400 font-medium">Pending</span>;
                                  const cfg = {
                                    submitted:   { label: 'Submitted',   cls: 'bg-amber-100 text-amber-700' },
                                    hr_approved: { label: 'HR Approved', cls: 'bg-sky-100 text-sky-700' },
                                    paid:        { label: 'Paid',        cls: 'bg-emerald-100 text-emerald-700' },
                                  }[effectivePayout.status as string] || { label: effectivePayout.status, cls: 'bg-gray-100 text-gray-500' };
                                  return (
                                    <div className="flex items-center gap-1">
                                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${cfg.cls}`}>{cfg.label}</span>
                                      {effectivePayout.status === 'paid' && effectivePayout.payslip_sent_at && (
                                        <span title={`Receipt sent ${new Date(effectivePayout.payslip_sent_at).toLocaleString()}`} className="text-emerald-400"><i className="ri-mail-check-line text-xs"></i></span>
                                      )}
                                      {effectivePayout.status === 'paid' && !effectivePayout.payslip_sent_at && (
                                        <span title="Receipt email pending" className="text-amber-400"><i className="ri-mail-line text-xs"></i></span>
                                      )}
                                    </div>
                                  );
                                })()}
                                {(() => {
                                  const pBatch = effectivePayout?.batch_id ? batchById[effectivePayout.batch_id] : null;
                                  const batchApproved = pBatch?.status === 'owner_approved';
                                  if (effectivePayout?.status === 'paid') return <i className="ri-checkbox-circle-fill text-emerald-400 text-base"></i>;
                                  if (batchApproved && effectivePayout?.status === 'hr_approved') {
                                    return (
                                      <button onClick={() => markPaid(c.id)} disabled={workflowLoading || isSelectedPeriodClosed}
                                        className="text-xs px-3 py-1.5 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 cursor-pointer disabled:opacity-40 whitespace-nowrap font-medium">
                                        Mark Paid
                                      </button>
                                    );
                                  }
                                  if (!effectivePayout || effectivePayout.status === 'pending' || effectivePayout.status === 'submitted') {
                                    return (
                                      <button onClick={() => approvePayout(c.id, r.pay)} disabled={workflowLoading || isSelectedPeriodClosed}
                                        className="text-xs px-3 py-1.5 bg-[#111827] text-white rounded-lg hover:bg-gray-700 cursor-pointer disabled:opacity-40 whitespace-nowrap font-medium">
                                        Approve
                                      </button>
                                    );
                                  }
                                  return null;
                                })()}
                                {effectivePayout && effectivePayout.status !== 'pending' && (
                                  <button onClick={() => setConfirmCancelId(c.id)} title="Undo"
                                    className="text-gray-200 hover:text-rose-400 cursor-pointer transition-colors opacity-0 group-hover:opacity-100">
                                    <i className="ri-arrow-go-back-line text-sm"></i>
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                      {dispute && (
                        <tr className="bg-rose-50/30">
                          <td colSpan={5} className="px-5 pb-3 pt-1">
                            <div className="pl-11 pr-2 max-w-2xl">{renderDisputeBanner(dispute, p)}</div>
                          </td>
                        </tr>
                      )}
                      {(noticesMap[c.id] ?? []).map(n => (
                        <tr key={n.id} className="bg-amber-50/20">
                          <td colSpan={5} className="px-5 pb-3 pt-1">
                            <div className="pl-11 pr-2 max-w-2xl">{renderNoticeBanner(n, c.full_name)}</div>
                          </td>
                        </tr>
                      ))}
                      {expandedRows.has(c.id) && (
                        <tr className="bg-gray-50/40">
                          <td colSpan={5} className="px-5 pb-4 pt-1">
                            <div className="pl-11 pr-2">
                              <p className="text-[11px] font-semibold text-gray-400 uppercase tracking-wide mb-1.5">Daily hours · {selectedPeriod.label}</p>
                              <DailyBreakdownPanel days={r.dailyBreakdown} fullDay={deriveHoursPerDay(r.contractor.shift_start, r.contractor.shift_end)} />
                            </div>
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    );
                  })}
                </tbody>
                {rows.length > 0 && (
                  <tfoot>
                    <tr className="border-t border-gray-200 bg-gray-50/80">
                      <td className="px-5 py-3.5 text-sm font-semibold text-gray-700">Total</td>
                      <td className="px-5 py-3.5 font-semibold text-gray-800 text-sm">{totalHours.toFixed(2)}h</td>
                      <td className="px-5 py-3.5"></td>
                      <td className="px-5 py-3.5 font-bold text-gray-900">{fmt(displayTotalPay, 'PHP')}</td>
                      <td className="px-5 py-3.5 text-right">
                        {!isSelectedPeriodClosed && rows.some(r => { const p = payoutsMap[r.contractor.id]; return !p || p.status === 'pending' || p.status === 'submitted'; }) && (
                          <button onClick={approveAll} disabled={workflowLoading} className="text-xs px-3 py-1.5 bg-[#111827] text-white rounded-lg cursor-pointer disabled:opacity-40 font-medium whitespace-nowrap">
                            Approve All
                          </button>
                        )}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
          </>
        )}

        {/* Fund Transfer Workflow */}
        {!loading && (
            <div className="bg-white border border-gray-100 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#111827]">Fund Transfer</h3>
                  <p className="text-xs text-gray-400 mt-0.5">{selectedPeriod.label}</p>
                </div>
                {!isSelectedPeriodClosed && unbatchedApprovedRows.length > 0 && (
                  <button
                    onClick={requestFundTransfer}
                    disabled={workflowLoading}
                    className="flex items-center gap-1.5 px-3 py-2 bg-[#FF6B35] text-white text-xs font-medium rounded-lg hover:bg-[#e55a27] cursor-pointer disabled:opacity-40 whitespace-nowrap"
                  >
                    <i className="ri-send-plane-line text-sm"></i>
                    {batches.length > 0
                      ? `Request Another Transfer (${unbatchedApprovedRows.length})`
                      : `Request Fund Transfer (${unbatchedApprovedRows.length} contractor${unbatchedApprovedRows.length !== 1 ? 's' : ''})`}
                  </button>
                )}
              </div>

              {batches.length === 0 && unbatchedApprovedRows.length === 0 && (
                <p className="text-xs text-gray-400">Approve at least one employee to request a fund transfer.</p>
              )}

              {batches.map((b) => {
                const isPending = b.status === 'pending_owner';
                const isApproved = b.status === 'owner_approved';
                const isBatchClosed = b.status === 'closed';
                const counts = paidByBatch[b.id] ?? { paid: 0, total: b.contractor_count };
                const settled = batchSettled(b);
                return (
                  <div key={b.id} className="space-y-3">
                    {/* Status card */}
                    <div className="flex items-center gap-4 rounded-2xl border px-5 py-4" style={{
                      background: isBatchClosed ? '#f9fafb' : isApproved ? 'linear-gradient(135deg,#f0fdf4,#f9fafb)' : 'linear-gradient(135deg,#fffbeb,#fefce8)',
                      borderColor: isBatchClosed ? '#e5e7eb' : isApproved ? '#bbf7d0' : '#fde68a',
                    }}>
                      {/* Icon */}
                      <div className={`w-10 h-10 rounded-2xl flex items-center justify-center flex-shrink-0 ${isBatchClosed ? 'bg-gray-100' : isApproved ? 'bg-emerald-100' : 'bg-amber-100'}`}>
                        <i className={`text-lg ${isBatchClosed ? 'ri-lock-fill text-gray-400' : isApproved ? 'ri-checkbox-circle-fill text-emerald-500' : 'ri-time-fill text-amber-500'}`}></i>
                      </div>
                      {/* Text */}
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm font-semibold ${isBatchClosed ? 'text-gray-500' : isApproved ? 'text-emerald-800' : 'text-amber-800'}`}>
                          {isBatchClosed ? 'Period archived' : isApproved ? (settled ? 'Transfer complete' : 'Transfer approved — send payments') : 'Awaiting owner approval'}
                        </p>
                        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                          <span className="text-xs text-gray-500">{b.contractor_count} employee{b.contractor_count !== 1 ? 's' : ''}</span>
                          <span className="text-gray-300">·</span>
                          <span className="text-xs font-semibold text-gray-700">{fmt(b.total_amount, 'PHP')}</span>
                          {b.approved_at && <><span className="text-gray-300">·</span><span className="text-xs text-gray-400">Approved {new Date(b.approved_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span></>}
                          {isBatchClosed && b.closed_at && <><span className="text-gray-300">·</span><span className="text-xs text-gray-400">Closed {new Date(b.closed_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span></>}
                        </div>
                      </div>
                      {/* CTA */}
                      {isOwner && isPending && (
                        <button onClick={() => approveBatch(b)} disabled={workflowLoading}
                          className="flex-shrink-0 flex items-center gap-1.5 px-4 py-2 bg-[#111827] hover:bg-gray-800 text-white text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-40 transition-colors whitespace-nowrap">
                          <i className="ri-check-line text-sm"></i> Approve Transfer
                        </button>
                      )}
                    </div>

                    {/* Progress */}
                    {isApproved && !settled && b.contractor_count > 0 && (
                      <div className="flex items-center gap-3 px-1">
                        <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                          <div className="h-full bg-emerald-400 rounded-full transition-all" style={{ width: `${(counts.paid / b.contractor_count) * 100}%` }} />
                        </div>
                        <span className="text-xs text-gray-500 flex-shrink-0">{counts.paid} / {b.contractor_count} paid</span>
                      </div>
                    )}

                    {/* Cancel a transfer that hasn't paid anyone yet */}
                    {!isBatchClosed && counts.paid === 0 && (
                      <button onClick={() => cancelBatch(b)} disabled={workflowLoading}
                        className="text-[11px] text-gray-400 hover:text-rose-500 cursor-pointer disabled:opacity-40 px-1">
                        Cancel this transfer
                      </button>
                    )}
                  </div>
                );
              })}

              {/* Everything settled — close the whole period */}
              {canCloseSelectedPeriod && (
                <div className="flex items-center justify-between gap-3 bg-emerald-50 border border-emerald-100 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2">
                    <i className="ri-check-double-line text-emerald-500 text-sm"></i>
                    <p className="text-xs font-medium text-emerald-700">
                      {batches.length > 1 ? `All ${batches.length} transfers settled` : 'All employees paid'}
                    </p>
                  </div>
                  <button onClick={closePeriod} disabled={workflowLoading || openingNextPeriod}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-40 transition-colors flex-shrink-0 whitespace-nowrap">
                    <i className="ri-lock-line text-[11px]"></i> {nextPeriodToOpen ? `Close & open ${nextPeriodToOpen.label}` : 'Close Period'}
                  </button>
                </div>
              )}

              {/* Closed, but the next period was never opened — same spot, so it can't be missed */}
              {isSelectedPeriodClosed && nextPeriodToOpen && (
                <div className="flex items-center justify-between gap-3 bg-orange-50 border border-orange-100 rounded-xl px-4 py-3">
                  <p className="text-xs font-medium text-orange-700">Period closed. {nextPeriodToOpen.label} isn't open for employees yet.</p>
                  <button onClick={openNextPeriod} disabled={openingNextPeriod}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-[#FF6B35] hover:bg-[#e55a27] text-white text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-40 transition-colors flex-shrink-0 whitespace-nowrap">
                    {openingNextPeriod ? <i className="ri-loader-4-line animate-spin"></i> : <i className="ri-arrow-right-circle-line"></i>} Open {nextPeriodToOpen.label}
                  </button>
                </div>
              )}
            </div>
        )}
      </div>
      {/* Edit Row Modal — hours, pay override + additions/deductions */}
      {editRowId && (() => {
        const editRow = rows.find(r => r.contractor.id === editRowId);
        if (!editRow) return null;
        const c = editRow.contractor;
        const adjTotal = editAdjItems.reduce((s, i) => s + i.amount, 0);
        const basePay = parseFloat(editPay) || editRow.pay;
        const otHoursVal = parseFloat(editOTHours) || 0;
        const otRateVal = parseFloat(editOTRate) || 0;
        const otPay = otHoursVal * otRateVal;
        const grandTotal = basePay + otPay + adjTotal;
        return (
          <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-4" onClick={() => setEditRowId(null)}>
            <div className="bg-white rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[82vh] lg:max-h-[82vh] lg:max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
              <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between flex-shrink-0">
                <div>
                  <h3 className="text-sm font-semibold text-[#111827]">Edit Payroll</h3>
                  <p className="text-xs text-gray-400 mt-0.5">{c.full_name} · {selectedPeriod.label}</p>
                </div>
                <button onClick={() => setEditRowId(null)} className="text-gray-400 hover:text-gray-600 cursor-pointer"><i className="ri-close-line text-lg"></i></button>
              </div>

              <div className="overflow-y-auto flex-1 px-5 py-4 space-y-5">
                {/* Dispute banner */}
                {(() => {
                  const payout = payoutsMap[editRowId!];
                  const dispute = payout ? disputesMap[payout.id] : null;
                  if (!dispute) return null;
                  return renderDisputeBanner(dispute, payout);
                })()}
                {/* Hours + Base pay */}
                <div>
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">Base Pay</p>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-gray-600">Billed Hours</label>
                      <input type="number" value={editHours} onChange={e => {
                        const h = parseFloat(e.target.value) || 0;
                        setEditHours(e.target.value);
                        // Auto-compute pay when hours change
                        const c = editRow.contractor;
                        if (c.payment_type === 'hourly' && c.hourly_rate) {
                          const isUSD = c.currency === 'USD';
                          const rawPay = h * c.hourly_rate;
                          const phpPay = isUSD ? rawPay * usdRate : rawPay;
                          setEditPay(phpPay.toFixed(2));
                        }
                      }} step="0.5"
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35]" />
                      <p className="text-[10px] text-gray-400">Slack: {editRow.cappedHours.toFixed(2)}h</p>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-gray-600">Base Pay (₱)</label>
                      <input type="number" value={editPay} onChange={e => setEditPay(e.target.value)} step="0.01"
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35]" />
                      <p className="text-[10px] text-gray-400">Computed: {fmt(editRow.pay, 'PHP')}</p>
                    </div>
                  </div>
                </div>

                {/* Overtime */}
                <div>
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">Overtime</p>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-gray-600">OT Hours</label>
                      <input type="number" value={editOTHours} onChange={e => setEditOTHours(e.target.value)} step="0.5" min="0"
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35]" />
                      <p className="text-[10px] text-gray-400">Approved: {editRow.overtimeHours}h</p>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-gray-600">OT Rate (₱/hr)</label>
                      <input type="number" value={editOTRate} onChange={e => setEditOTRate(e.target.value)} step="0.01" min="0"
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35]" />
                      <p className="text-[10px] text-gray-400">Computed: {fmt(editRow.derivedHourlyRate, 'PHP')}/hr</p>
                    </div>
                    <div className="space-y-1.5 col-span-2">
                      <label className="text-xs font-medium text-gray-600">OT Date</label>
                      <input type="date" value={editOTDate} onChange={e => setEditOTDate(e.target.value)}
                        min={selectedPeriod.start}
                        max={selectedPeriod.end < localToday() ? selectedPeriod.end : localToday()}
                        className="w-full min-w-0 border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35]" />
                      <p className="text-[10px] text-gray-400">The day the overtime was worked. Cannot be a future date.</p>
                    </div>
                  </div>
                  {otPay > 0 && (
                    <p className="text-[10px] text-gray-400 mt-1.5">OT pay: {fmt(otPay, 'PHP')}</p>
                  )}
                </div>

                {/* Additions & Deductions */}
                <div>
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">Additions & Deductions</p>
                  {editAdjItems.length > 0 && (
                    <div className="space-y-1.5 mb-3">
                      {editAdjItems.map((item, idx) => (
                        <div key={idx} className="flex items-center gap-2 px-3 py-2 bg-gray-50 rounded-lg">
                          <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                            item.type === 'deduction' ? 'bg-rose-100 text-rose-600' : 'bg-emerald-100 text-emerald-700'
                          }`}>{ADJ_TYPES.find(t => t.value === item.type)?.label ?? item.type}</span>
                          <span className="text-xs text-gray-700 flex-1">{item.label}</span>
                          <span className={`text-xs font-semibold ${item.amount >= 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
                            {item.amount > 0 ? '+' : ''}{fmt(item.amount, 'PHP')}
                          </span>
                          <button onClick={() => setEditAdjItems(prev => prev.filter((_, i) => i !== idx))}
                            className="text-gray-300 hover:text-rose-400 cursor-pointer flex-shrink-0">
                            <i className="ri-delete-bin-line text-sm"></i>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Add line item */}
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2 min-w-0">
                      <select value={editAdjType} onChange={e => {
                        setEditAdjType(e.target.value);
                        setEditAdjSign(e.target.value === 'deduction' ? '-' : '+');
                      }}
                        className="border border-gray-200 rounded-lg px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35] bg-white cursor-pointer">
                        {ADJ_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                      </select>
                      <div className="flex gap-1 min-w-0">
                        <button
                          type="button"
                          onClick={() => setEditAdjSign(s => s === '+' ? '-' : '+')}
                          className={`w-9 flex-shrink-0 rounded-lg text-sm font-bold border transition-colors cursor-pointer ${
                            editAdjSign === '+'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-600 hover:bg-emerald-100'
                              : 'bg-rose-50 border-rose-200 text-rose-500 hover:bg-rose-100'
                          }`}
                        >
                          {editAdjSign}
                        </button>
                        <input type="number" placeholder="Amount (₱)" value={editAdjAmount} onChange={e => setEditAdjAmount(e.target.value)}
                          onKeyDown={e => e.key === 'Enter' && addEditAdjItem()}
                          className="flex-1 min-w-0 border border-gray-200 rounded-lg px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35]" />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <input type="text" placeholder="Description (e.g. May referral — John)" value={editAdjLabel}
                        onChange={e => setEditAdjLabel(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && addEditAdjItem()}
                        className="flex-1 min-w-0 border border-gray-200 rounded-lg px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35]" />
                      <button onClick={addEditAdjItem}
                        className="px-3 py-2 bg-[#111827] text-white text-xs rounded-lg hover:bg-gray-700 cursor-pointer whitespace-nowrap">
                        Add
                      </button>
                    </div>
                  </div>
                </div>

                {/* Total summary */}
                <div className="bg-gray-50 rounded-xl px-4 py-3 space-y-1.5">
                  <div className="flex justify-between text-xs text-gray-500">
                    <span>Base pay</span><span>{fmt(basePay, 'PHP')}</span>
                  </div>
                  {otPay > 0 && (
                    <div className="flex justify-between text-xs text-gray-500">
                      <span>Overtime ({otHoursVal}h × {fmt(otRateVal, 'PHP')})</span>
                      <span className="text-emerald-600">+{fmt(otPay, 'PHP')}</span>
                    </div>
                  )}
                  {adjTotal !== 0 && (
                    <div className="flex justify-between text-xs text-gray-500">
                      <span>Adjustments</span>
                      <span className={adjTotal >= 0 ? 'text-emerald-600' : 'text-rose-500'}>
                        {adjTotal > 0 ? '+' : ''}{fmt(adjTotal, 'PHP')}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-sm font-bold text-[#111827] pt-1 border-t border-gray-200">
                    <span>Total</span><span>{fmt(grandTotal, 'PHP')}</span>
                  </div>
                </div>
              </div>

              <div className="px-5 pb-4 pt-3 border-t border-gray-100 flex justify-between gap-2 flex-shrink-0">
                <button
                  onClick={() => { setRowOverrides(prev => { const n = { ...prev }; delete n[editRowId!]; return n; }); setEditAdjItems([]); setEditOTHours(''); setEditOTDate(''); setEditOTRate(''); setEditRowId(null); }}
                  className="px-3 py-2 text-xs text-rose-400 hover:text-rose-600 cursor-pointer"
                >
                  Reset all
                </button>
                <div className="flex gap-2">
                  <button onClick={() => setEditRowId(null)} className="px-4 py-2 text-xs text-gray-500 hover:text-gray-700 cursor-pointer">Cancel</button>
                  <button onClick={() => saveEditRow(editRowId!)} disabled={editSaving}
                    className="px-4 py-2 bg-[#FF6B35] text-white text-xs font-medium rounded-lg hover:bg-[#e55a27] cursor-pointer disabled:opacity-40">
                    {editSaving ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      {/* Notice to explain — attached to this period; it never holds the payout */}
      {noticeRow && (() => {
        const r = noticeRow;
        const firstName = r.contractor.full_name.split(' ')[0];
        const candidates = noticeCandidateDays(r);
        const checked = Object.keys(noticeDates).length;
        return (
          <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-4" onClick={() => setNoticeRow(null)}>
            <div className="bg-white rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[82vh] lg:max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
              <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between flex-shrink-0">
                <div>
                  <h3 className="text-sm font-semibold text-[#111827]">Notice to explain</h3>
                  <p className="text-xs text-gray-400 mt-0.5">{r.contractor.full_name} · {selectedPeriod.label}</p>
                </div>
                <button onClick={() => setNoticeRow(null)} className="text-gray-400 hover:text-gray-600 cursor-pointer"><i className="ri-close-line text-lg"></i></button>
              </div>

              <div className="overflow-y-auto flex-1 px-5 py-4 space-y-5">
                <div>
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Dates in question</p>
                  {candidates.length === 0 ? (
                    <p className="text-xs text-gray-400">No workdays in this period yet.</p>
                  ) : (
                    <div className="space-y-1">
                      {candidates.map(d => {
                        const on = d.date in noticeDates;
                        return (
                          <label key={d.date} className={`flex items-center gap-2.5 text-xs px-2.5 py-1.5 rounded-md cursor-pointer ${on ? 'bg-amber-50' : 'bg-gray-50 hover:bg-gray-100'}`}>
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => setNoticeDates(prev => {
                                const n = { ...prev };
                                if (on) delete n[d.date]; else n[d.date] = d.hours;
                                return n;
                              })}
                              className="accent-amber-600"
                            />
                            <span className="font-medium text-gray-600 flex-1">{formatDayLabel(d.date)}</span>
                            <span className={`tabular-nums ${d.hours > 0 ? 'text-gray-700' : 'text-gray-400'}`}>{d.hours > 0 ? `${formatHoursMinutes(d.hours)} logged` : 'No hours'}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide">What happened</label>
                  <textarea
                    rows={4}
                    value={noticeDetails}
                    onChange={e => setNoticeDetails(e.target.value)}
                    placeholder="e.g. Absent without notice for the full shift. Hours were logged on the attendance tracker for this shift, but no work, messages or deliverables were recorded."
                    className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-amber-200 focus:border-amber-300 placeholder-gray-300 resize-y"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Reply by</label>
                  <input
                    type="date"
                    value={noticeReplyBy}
                    onChange={e => setNoticeReplyBy(e.target.value)}
                    className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-amber-200 focus:border-amber-300"
                  />
                  <p className="text-[11px] text-gray-400">At least 5 calendar days from today. {firstName} replies in Sentro and can ask for a meeting.</p>
                </div>
              </div>

              <div className="px-5 py-4 border-t border-gray-100 flex-shrink-0 space-y-2">
                <p className="text-[11px] text-gray-400">{firstName} gets this by email, Slack and in Sentro. It doesn't hold pay: approve the hours actually worked as usual.</p>
                <div className="flex gap-2">
                  <button onClick={() => setNoticeRow(null)} className="flex-1 py-2.5 text-sm border border-gray-200 text-gray-600 rounded-lg hover:bg-gray-50 cursor-pointer">Cancel</button>
                  <button
                    onClick={sendNotice}
                    disabled={noticeSaving || checked === 0 || !noticeDetails.trim() || !noticeReplyBy}
                    className="flex-1 py-2.5 text-sm bg-[#111827] text-white rounded-lg hover:bg-gray-700 disabled:opacity-40 cursor-pointer"
                  >
                    {noticeSaving ? 'Sending...' : `Send notice${checked > 0 ? ` (${checked} ${checked === 1 ? 'day' : 'days'})` : ''}`}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Bank Details Modal — read-only lookup, independent of payout status */}
      {bankInfoContractor && (() => {
        const c = bankInfoContractor;
        const detailRows: { label: string; value: string }[] = [
          { label: 'Payment method', value: c.payment_method ?? '' },
          { label: 'Bank', value: c.bank_name ?? '' },
          { label: 'Account name', value: c.bank_account_name ?? '' },
          { label: 'Account number', value: c.bank_account_number ?? '' },
          { label: 'Account type', value: c.bank_account_type ?? '' },
        ].filter(r => r.value);
        const hasBankDetails = !!(c.bank_name || c.bank_account_number);
        return (
          <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-4" onClick={() => setBankInfoContractor(null)}>
            <div className="bg-white rounded-2xl shadow-2xl w-full sm:max-w-sm max-h-[82vh] lg:max-h-[82vh] lg:max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
              <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between flex-shrink-0">
                <div className="flex items-center gap-3">
                  <Avatar name={c.full_name} url={c.avatar_url} size={8} />
                  <div>
                    <h3 className="text-sm font-semibold text-[#111827]">{c.full_name}</h3>
                    <p className="text-xs text-gray-400 mt-0.5">Bank details</p>
                  </div>
                </div>
                <button onClick={() => setBankInfoContractor(null)} className="text-gray-400 hover:text-gray-600 cursor-pointer"><i className="ri-close-line text-lg"></i></button>
              </div>

              <div className="overflow-y-auto flex-1 px-5 py-4">
                {hasBankDetails ? (
                  <div className="space-y-3">
                    {detailRows.map(r => (
                      <div key={r.label} className="flex items-center justify-between gap-3">
                        <span className="text-xs text-gray-400 flex-shrink-0">{r.label}</span>
                        <span className="text-sm text-[#111827] font-medium text-right">{r.value}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-gray-400 text-center py-4">No bank details on file for this employee.</p>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </AdminLayout>
  );
}
