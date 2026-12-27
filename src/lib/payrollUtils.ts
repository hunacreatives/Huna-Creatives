import { supabase } from '@/lib/supabase';
import { localToday } from '@/lib/formatUtils';

const DAY_MAP: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function normalizeWorkDay(day: string) {
  const trimmed = String(day || '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1, 3);
}

export function isAutoPayrollUser(user: { full_name?: string | null; role?: string | null }) {
  const name = (user.full_name || '').trim().toLowerCase();
  const role = (user.role || '').trim().toLowerCase();
  return name.includes('abigail') && (role === 'admin' || role === 'hr');
}

type DailyHoursRow = {
  date: string;
  hours_raw?: number | null;
  hours_capped?: number | null;
  overtime_hours?: number | null;
  user_id?: string | null;
};

type LiveAttendanceRow = {
  hub_user_id: string | null;
  hours_today?: number | null;
  overtime_today?: number | null;
  shift_date?: string | null;
  last_punch?: string | null;
  punches?: Array<{ status?: string | null; time?: string | null }> | null;
};

function toAsiaManilaDate(value?: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
}

function inferAttendanceDate(item: LiveAttendanceRow, targetDate: string) {
  if (item.shift_date) return item.shift_date;
  const firstOn = item.punches?.find((p) => p.status === 'on' && p.time)?.time;
  return toAsiaManilaDate(firstOn) || toAsiaManilaDate(item.last_punch) || targetDate;
}

export function consolidateDailyHoursByUserDate<T extends DailyHoursRow>(rows: T[]) {
  const merged = new Map<string, T>();

  for (const row of rows) {
    const key = `${row.user_id || ''}::${row.date}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...row });
      continue;
    }

    merged.set(key, {
      ...existing,
      ...row,
      user_id: row.user_id ?? existing.user_id,
      date: row.date || existing.date,
      hours_raw: Math.max(Number(existing.hours_raw || 0), Number(row.hours_raw || 0)),
      hours_capped: Math.max(Number(existing.hours_capped || 0), Number(row.hours_capped || 0)),
      overtime_hours: Math.max(Number(existing.overtime_hours || 0), Number(row.overtime_hours || 0)),
    });
  }

  return Array.from(merged.values());
}

export function mergeLiveAttendanceIntoDailyHours<T extends {
  date: string;
  hours_raw?: number | null;
  hours_capped?: number | null;
  overtime_hours?: number | null;
  user_id?: string;
  is_manual?: boolean | null;
}>(
  rows: T[],
  attendance: LiveAttendanceRow[] | null | undefined,
  userIds?: string[],
  targetDate = localToday(),
) {
  const allowed = userIds ? new Set(userIds) : null;
  const merged = new Map<string, T>();

  for (const row of consolidateDailyHoursByUserDate(rows)) {
    const key = `${row.user_id || ''}::${row.date}`;
    merged.set(key, { ...row });
  }

  // Accumulate live hours across multiple sessions for the same user+date
  const liveAccum = new Map<string, { userId: string; date: string; hours: number; ot: number }>();
  for (const item of attendance || []) {
    const userId = item.hub_user_id;
    if (!userId) continue;
    if (allowed && !allowed.has(userId)) continue;
    const liveHours = Number(item.hours_today || 0);
    const liveOt = Number(item.overtime_today || 0);
    if (liveHours <= 0 && liveOt <= 0) continue;

    const attendanceDate = inferAttendanceDate(item, targetDate);
    const key = `${userId}::${attendanceDate}`;
    const acc = liveAccum.get(key);
    if (acc) {
      acc.hours += liveHours;
      acc.ot += liveOt;
    } else {
      liveAccum.set(key, { userId, date: attendanceDate, hours: liveHours, ot: liveOt });
    }
  }

  for (const [key, live] of liveAccum) {
    const existing = merged.get(key);

    // Never overwrite a manually-edited record with live Slack data
    if (existing?.is_manual) continue;

    merged.set(key, {
      ...(existing || { user_id: live.userId, date: live.date }),
      user_id: live.userId,
      date: live.date,
      hours_raw: Math.max(Number(existing?.hours_raw || 0), live.hours),
      hours_capped: Math.max(Number(existing?.hours_capped || 0), live.hours),
      overtime_hours: Math.max(Number(existing?.overtime_hours || 0), live.ot),
    } as T);
  }

  return Array.from(merged.values());
}

// Fixed-rate accrual assumed an 8-hour day for every contractor, sourced from
// nowhere but the formula itself. A contractor scheduled for a shorter shift
// (shift_start/shift_end, already editable on their profile) would show up
// every one of their scheduled days and still only earn half credit, because
// clampDayUnits divided by 8 regardless of what a full day meant for them.
// Deriving the day length from their own shift keeps that arithmetic honest;
// unset shift times fall back to 8h so nothing changes for full-time staff.
export function deriveHoursPerDay(shiftStart?: string | null, shiftEnd?: string | null) {
  if (!shiftStart || !shiftEnd) return 8;
  const [sh, sm] = shiftStart.split(':').map(Number);
  const [eh, em] = shiftEnd.split(':').map(Number);
  if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) return 8;
  let minutes = (eh * 60 + em) - (sh * 60 + sm);
  if (minutes <= 0) minutes += 24 * 60; // overnight shift
  const hours = minutes / 60;
  return hours > 0 ? hours : 8;
}

export function standardMonthlyHours(hoursPerDay = 8) {
  return 22 * hoursPerDay;
}

export function countWorkingDays(startDate: string, endDate: string, workDays: string[] = []) {
  const scheduled = workDays.length > 0
    ? new Set(
        workDays
          .map(normalizeWorkDay)
          .map((d) => DAY_MAP[d])
          .filter((d): d is number => typeof d === 'number')
      )
    : new Set([1, 2, 3, 4, 5]);
  let count = 0;
  const end = new Date(`${endDate}T00:00:00`);
  const cur = new Date(`${startDate}T00:00:00`);
  while (cur <= end) {
    if (scheduled.has(cur.getDay())) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

// Whether a specific date falls on the contractor's scheduled workdays
// (same semantics as countWorkingDays: empty schedule = Mon-Fri).
export function isScheduledWorkday(date: string, workDays: string[] | null | undefined) {
  const days = workDays ?? [];
  const scheduled = days.length > 0
    ? new Set(days.map(normalizeWorkDay).map((d) => DAY_MAP[d]).filter((d): d is number => typeof d === 'number'))
    : new Set([1, 2, 3, 4, 5]);
  return scheduled.has(new Date(`${date}T00:00:00`).getDay());
}

export type LeaveRow = {
  contractor_id: string;
  start_date: string;
  end_date: string;
  half_day?: boolean | null;
};

// Approved leave that pays (every type except unpaid) touching the date range.
export async function fetchPaidLeave(start: string, end: string, userId?: string) {
  let query = supabase
    .from('hub_time_off')
    .select('contractor_id, start_date, end_date, half_day')
    .eq('status', 'approved')
    .neq('type', 'unpaid')
    .lte('start_date', end)
    .gte('end_date', start);
  if (userId) query = query.eq('contractor_id', userId);
  const { data, error } = await query;
  if (error) console.error('Failed to load approved leave:', error);
  return { leaves: (data ?? []) as LeaveRow[], error };
}

type LeaveUser = { id: string; work_days?: string[] | null; shift_start?: string | null; shift_end?: string | null };

// What a leave day is worth: the person's own shift, never more than 8h. A flat
// 8h would pay someone on a 4h shift two days for one.
function leaveDayHours(user: LeaveUser) {
  return Math.min(8, deriveHoursPerDay(user.shift_start, user.shift_end));
}

type LeaveCredit = { leave?: boolean; leave_hours?: number };

function localDateStr(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Hours each person is credited for paid leave: a full shift per scheduled
// workday, half of it for a half-day. Keyed `${userId}::${date}`.
export function paidLeaveHoursByUserDate(
  leaves: LeaveRow[],
  users: LeaveUser[],
  start: string,
  end: string,
) {
  const userById = new Map(users.map((u) => [u.id, u]));
  const credit = new Map<string, number>();
  for (const lv of leaves) {
    const user = userById.get(lv.contractor_id);
    if (!user) continue;
    const rangeEnd = lv.half_day ? lv.start_date : lv.end_date;
    const from = lv.start_date < start ? start : lv.start_date;
    const to = rangeEnd > end ? end : rangeEnd;
    const cur = new Date(`${from}T00:00:00`);
    const last = new Date(`${to}T00:00:00`);
    while (cur <= last) {
      const date = localDateStr(cur);
      cur.setDate(cur.getDate() + 1);
      const key = `${user.id}::${date}`;
      if (!isScheduledWorkday(date, user.work_days)) continue;
      const hours = leaveDayHours(user) * (lv.half_day ? 0.5 : 1);
      if (hours > (credit.get(key) ?? 0)) credit.set(key, hours);
    }
  }
  return credit;
}

// Adds paid leave to the hours rows, so leave days pay out without manual
// adjustments. A half-day is added to the hours worked that day, up to one full
// day; full-day leave adds nothing to a day that already has logged hours.
// `leave_hours` is the credited part, and `leave` marks days with leave only.
// Every screen that turns hours into pay must go through this, or it will
// disagree with the payroll page.
export function creditPaidLeave<T extends DailyHoursRow>(
  rows: T[],
  leaves: LeaveRow[],
  users: LeaveUser[],
  start: string,
  end: string,
): Array<T & LeaveCredit> {
  const result: Array<T & LeaveCredit> = [...rows];
  const fullDayById = new Map(users.map((u) => [u.id, leaveDayHours(u)]));
  const indexByKey = new Map(rows.map((r, i) => [`${r.user_id || ''}::${r.date}`, i]));
  for (const [key, hours] of paidLeaveHoursByUserDate(leaves, users, start, end)) {
    const i = indexByKey.get(key);
    const [user_id, date] = key.split('::');
    const fullDay = fullDayById.get(user_id) ?? 8;
    const worked = i != null ? Number(result[i].hours_capped || 0) : 0;
    if (i != null && worked > 0) {
      const extra = hours < fullDay ? Math.min(hours, Math.max(0, fullDay - worked)) : 0;
      if (extra > 0) result[i] = { ...result[i], hours_capped: worked + extra, leave_hours: extra };
      continue;
    }
    const credited = {
      overtime_hours: 0,
      first_on: null,
      last_off: null,
      ...(i != null ? result[i] : {}),
      user_id,
      date,
      hours_raw: hours,
      hours_capped: hours,
      leave: true,
      leave_hours: hours,
    } as unknown as T & LeaveCredit;
    if (i != null) result[i] = credited;
    else result.push(credited);
  }
  return result;
}

export function countScheduledHours(startDate: string, endDate: string, workDays: string[] | null | undefined) {
  if (!startDate || !endDate || endDate < startDate) return 0;
  return countWorkingDays(startDate, endDate, workDays || []) * 8;
}

export function dateBefore(dateStr: string, days = 1) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() - days);
  // Local date, not toISOString(): in Manila that lands one day too early.
  return localDateStr(d);
}

function clampDayUnits(hours: number, scheduledDays: number, hoursPerDay = 8) {
  if (scheduledDays <= 0) return 0;
  return Math.min(hours / hoursPerDay, scheduledDays);
}

export function computeFixedAccrual(params: {
  periodStart: string;
  periodEnd: string;
  monthlyRate: number;
  workDays: string[] | null | undefined;
  cappedHours: number;
  hoursPerDay?: number;
}) {
  const { periodStart, periodEnd, monthlyRate, workDays, cappedHours, hoursPerDay = 8 } = params;
  const totalScheduledDays = countWorkingDays(periodStart, periodEnd, workDays || []);
  const earnedDayUnits = clampDayUnits(cappedHours, totalScheduledDays, hoursPerDay);
  const fullPeriodPay = monthlyRate / 2;
  const accruedPay = totalScheduledDays > 0 ? fullPeriodPay * (earnedDayUnits / totalScheduledDays) : 0;
  return {
    totalScheduledDays,
    earnedDayUnits,
    fullPeriodPay,
    accruedPay,
  };
}

export function computeSplitFixedAccrual(params: {
  periodStart: string;
  periodEnd: string;
  changeDate: string;
  workDays: string[] | null | undefined;
  oldMonthlyRate: number;
  newMonthlyRate: number;
  oldCappedHours: number;
  newCappedHours: number;
  hoursPerDay?: number;
}) {
  const {
    periodStart,
    periodEnd,
    changeDate,
    workDays,
    oldMonthlyRate,
    newMonthlyRate,
    oldCappedHours,
    newCappedHours,
    hoursPerDay = 8,
  } = params;

  const totalScheduledDays = countWorkingDays(periodStart, periodEnd, workDays || []);
  const oldSegmentEnd = changeDate > periodStart ? dateBefore(changeDate) : '';
  const oldScheduledDays = oldSegmentEnd
    ? countWorkingDays(periodStart, oldSegmentEnd, workDays || [])
    : 0;
  const newScheduledDays = changeDate <= periodEnd
    ? countWorkingDays(changeDate, periodEnd, workDays || [])
    : 0;
  const oldEarnedDayUnits = clampDayUnits(oldCappedHours, oldScheduledDays, hoursPerDay);
  const newEarnedDayUnits = clampDayUnits(newCappedHours, newScheduledDays, hoursPerDay);

  const oldPortion = totalScheduledDays > 0 ? (oldMonthlyRate / 2) * (oldScheduledDays / totalScheduledDays) : 0;
  const newPortion = totalScheduledDays > 0 ? (newMonthlyRate / 2) * (newScheduledDays / totalScheduledDays) : 0;
  const oldAccruedPay = oldScheduledDays > 0 ? oldPortion * (oldEarnedDayUnits / oldScheduledDays) : 0;
  const newAccruedPay = newScheduledDays > 0 ? newPortion * (newEarnedDayUnits / newScheduledDays) : 0;

  return {
    totalScheduledDays,
    oldScheduledDays,
    newScheduledDays,
    oldEarnedDayUnits,
    newEarnedDayUnits,
    oldPortion,
    newPortion,
    accruedPay: oldAccruedPay + newAccruedPay,
  };
}

export async function fetchPayrollTotal(
  periodStart: string,
  periodEnd: string,
  usdRate = 56,
  liveAttendance?: LiveAttendanceRow[],
): Promise<number> {
  const today = localToday();
  const [contractorsRes, hoursRes, allPayoutsRes, { leaves }] = await Promise.all([
    supabase
      .from('hub_users')
      .select('id, full_name, role, currency, payment_type, hourly_rate, monthly_rate, start_date, work_days, shift_start, shift_end')
      .eq('status', 'active')
      .in('role', ['contractor', 'admin']),
    supabase
      .from('hub_daily_hours')
      .select('user_id, hours_capped, overtime_hours, date')
      .gte('date', periodStart)
      .lte('date', periodEnd),
    supabase
      .from('hub_payouts')
      .select('contractor_id, status, payment_date, overtime_pay, adjustments')
      .eq('cutoff_start', periodStart),
    fetchPaidLeave(periodStart, periodEnd),
  ]);

  const contractors = (contractorsRes.data || []).filter((c: any) =>
    c.payment_type !== 'project_based' &&
    (!c.start_date || c.start_date <= periodEnd)
  );

  const eligibleIds = contractors.map((c: any) => c.id);

  // Build payout map keyed by contractor_id
  const payoutMap: Record<string, any> = {};
  for (const p of allPayoutsRes.data || []) {
    payoutMap[p.contractor_id] = p;
  }

  // Skip hours on or before payment_date for already-paid contractors
  const paidPaymentDateMap: Record<string, string> = {};
  for (const p of allPayoutsRes.data || []) {
    if (p.status === 'paid' && p.payment_date) paidPaymentDateMap[p.contractor_id] = p.payment_date;
  }

  const rawHoursRows = (hoursRes.data || []).map((h: any) => ({ ...h })) as DailyHoursRow[];
  const loggedRows = liveAttendance
    ? mergeLiveAttendanceIntoDailyHours(rawHoursRows as any[], liveAttendance, eligibleIds, today) as DailyHoursRow[]
    : consolidateDailyHoursByUserDate(rawHoursRows);
  const mergedRows = creditPaidLeave(loggedRows, leaves, contractors as any[], periodStart, periodEnd);

  const hoursByDate: Record<string, Record<string, number>> = {};
  const overtimeByDate: Record<string, Record<string, number>> = {};
  const hoursMap: Record<string, { capped: number; overtime: number }> = {};
  for (const h of mergedRows) {
    if (h.date < periodStart || h.date > periodEnd) continue;
    const paymentDate = paidPaymentDateMap[h.user_id];
    if (paymentDate && h.date <= paymentDate) continue;
    if (!hoursMap[h.user_id]) hoursMap[h.user_id] = { capped: 0, overtime: 0 };
    hoursMap[h.user_id].capped += h.hours_capped || 0;
    hoursMap[h.user_id].overtime += h.overtime_hours || 0;
    if (!hoursByDate[h.user_id]) hoursByDate[h.user_id] = {};
    hoursByDate[h.user_id][h.date] = (hoursByDate[h.user_id][h.date] || 0) + (h.hours_capped || 0);
    if (h.overtime_hours) {
      if (!overtimeByDate[h.user_id]) overtimeByDate[h.user_id] = {};
      overtimeByDate[h.user_id][h.date] = (overtimeByDate[h.user_id][h.date] || 0) + h.overtime_hours;
    }
  }

  const ids = eligibleIds;
  const [{ data: rateHistoryAll }, { data: payoutsData }] = await Promise.all([
    ids.length > 0
      ? supabase
          .from('hub_rate_history')
          .select('contractor_id, effective_date, hourly_rate, monthly_rate')
          .in('contractor_id', ids)
          .lte('effective_date', periodEnd)
          .order('effective_date', { ascending: true })
      : Promise.resolve({ data: [] }),
    ids.length > 0
      ? supabase
          .from('hub_payouts')
          .select('contractor_id, adjustments')
          .in('contractor_id', ids)
          .eq('cutoff_start', periodStart)
      : Promise.resolve({ data: [] }),
  ]);

  const rateHistoryMap: Record<string, any[]> = {};
  for (const r of rateHistoryAll || []) {
    if (!rateHistoryMap[r.contractor_id]) rateHistoryMap[r.contractor_id] = [];
    rateHistoryMap[r.contractor_id].push(r);
  }

  const adjMap: Record<string, number> = {};
  for (const p of payoutsData || []) {
    const adjs: any[] = p.adjustments || [];
    adjMap[p.contractor_id] = adjs.reduce((s: number, a: any) => s + (a.amount || 0), 0);
  }

  let total = 0;

  for (const c of contractors) {
    const hrs = hoursMap[c.id] || { capped: 0, overtime: 0 };
    const payType = c.payment_type || 'hourly';
    const history = rateHistoryMap[c.id] || [];
    const hoursPerDay = deriveHoursPerDay(c.shift_start, c.shift_end);

    const changeInPeriod = history.find(r =>
      r.effective_date >= periodStart && r.effective_date <= periodEnd
    );
    const rateAtStart = [...history].filter(r => r.effective_date < periodStart).pop() || null;

    let pay = 0;

    if (changeInPeriod) {
      const beforeChange = [...history].filter(r => r.effective_date < changeInPeriod.effective_date).pop();
      const oldMonthly = beforeChange ? (beforeChange.monthly_rate || 0) : (c.monthly_rate || 0);
      const oldHourly  = beforeChange ? (beforeChange.hourly_rate  || 0) : (c.hourly_rate  || 0);
      const newMonthly = changeInPeriod.monthly_rate || 0;
      const newHourly  = changeInPeriod.hourly_rate  || 0;

      if (payType === 'fixed' || payType === 'fixed_flexible') {
        const autoPayroll = isAutoPayrollUser(c);
        const basePay = autoPayroll
          ? computeSplitFixedAccrual({
              periodStart,
              periodEnd,
              changeDate: changeInPeriod.effective_date,
              workDays: c.work_days,
              oldMonthlyRate: oldMonthly,
              newMonthlyRate: newMonthly,
              oldCappedHours: Number.MAX_SAFE_INTEGER,
              newCappedHours: Number.MAX_SAFE_INTEGER,
              hoursPerDay,
            }).accruedPay
          : (() => {
              const datesMap = hoursByDate[c.id] || {};
              let hrsAtOld = 0;
              let hrsAtNew = 0;
              for (const [date, h] of Object.entries(datesMap)) {
                if (date < changeInPeriod.effective_date) hrsAtOld += h as number;
                else hrsAtNew += h as number;
              }
              return computeSplitFixedAccrual({
                periodStart,
                periodEnd,
                changeDate: changeInPeriod.effective_date,
                workDays: c.work_days,
                oldMonthlyRate: oldMonthly,
                newMonthlyRate: newMonthly,
                oldCappedHours: hrsAtOld,
                newCappedHours: hrsAtNew,
                hoursPerDay,
              }).accruedPay;
            })();
        const oldOT = (beforeChange?.hourly_rate) || oldMonthly / standardMonthlyHours(hoursPerDay);
        const newOT = changeInPeriod.hourly_rate || newMonthly / standardMonthlyHours(hoursPerDay);
        const otDates = overtimeByDate[c.id] || {};
        let otAtOld = 0, otAtNew = 0;
        for (const [date, ot] of Object.entries(otDates)) {
          if (date < changeInPeriod.effective_date) otAtOld += ot as number;
          else otAtNew += ot as number;
        }
        pay = basePay + otAtOld * oldOT + otAtNew * newOT;
      } else {
        const datesMap = hoursByDate[c.id] || {};
        let hrsAtOld = 0, hrsAtNew = 0;
        for (const [date, h] of Object.entries(datesMap)) {
          if (date < changeInPeriod.effective_date) hrsAtOld += h as number;
          else hrsAtNew += h as number;
        }
        pay = hrsAtOld * oldHourly + hrsAtNew * newHourly + hrs.overtime * newHourly;
      }
    } else {
      const monthly = rateAtStart?.monthly_rate ?? c.monthly_rate ?? 0;
      const hourly  = rateAtStart?.hourly_rate  ?? c.hourly_rate  ?? 0;
      const otRate  = payType === 'fixed' || payType === 'fixed_flexible' ? (hourly || monthly / standardMonthlyHours(hoursPerDay)) : hourly;
      if (payType === 'fixed' || payType === 'fixed_flexible') {
        pay = computeFixedAccrual({
          periodStart,
          periodEnd,
          monthlyRate: monthly,
          workDays: c.work_days,
          cappedHours: isAutoPayrollUser(c) ? Number.MAX_SAFE_INTEGER : hrs.capped,
          hoursPerDay,
        }).accruedPay + hrs.overtime * otRate;
      } else {
        pay = hrs.capped * hourly + hrs.overtime * hourly;
      }
    }

    // Use persisted overtime_pay if admin has overridden it
    const payout = payoutMap[c.id];
    if (payout?.overtime_pay != null) {
      const computedOTRate = (() => {
        const monthly = (rateAtStart ?? changeInPeriod)?.monthly_rate ?? c.monthly_rate ?? 0;
        const hourly  = (rateAtStart ?? changeInPeriod)?.hourly_rate  ?? c.hourly_rate  ?? 0;
        const payType = c.payment_type || 'hourly';
        return payType === 'fixed' || payType === 'fixed_flexible' ? (hourly || monthly / standardMonthlyHours(hoursPerDay)) : hourly;
      })();
      const computedOTPay = hrs.overtime * computedOTRate;
      const persistedOTPay = Number(payout.overtime_pay);
      // Replace computed OT with persisted value; adjust total accordingly
      pay = pay - computedOTPay + persistedOTPay;
    }

    const inPHP = c.currency === 'USD' ? pay * usdRate : pay;
    total += inPHP + (adjMap[c.id] || 0);
  }

  return total;
}
