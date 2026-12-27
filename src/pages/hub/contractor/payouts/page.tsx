import { useState, useEffect, useMemo } from 'react';
import ContractorLayout from '@/pages/hub/components/ContractorLayout';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { useDemo } from '@/contexts/DemoContext';
import { getPeriods, fmtTime, fmtDate, fmtPHP, localToday } from '@/lib/formatUtils';
import { computeFixedAccrual, computeSplitFixedAccrual, creditPaidLeave, deriveHoursPerDay, fetchPaidLeave, mergeLiveAttendanceIntoDailyHours, standardMonthlyHours } from '@/lib/payrollUtils';
import { FRANCIS_SIG } from '@/pages/hub/admin/documents/contractAssets';
import { getSetting } from '@/lib/settings';
import { NOTICE_DECISIONS } from '@/lib/noticeToExplain';

interface DayRow {
  date: string;
  hours_raw: number;
  hours_capped: number;
  overtime_hours: number;
  first_on: string | null;
  last_off: string | null;
  leave?: boolean; // paid leave only, nothing worked
  leave_hours?: number; // part of hours_capped credited from paid leave
}

interface RateEntry {
  effective_date: string;
  payment_type: string;
  hourly_rate: number | null;
  monthly_rate: number | null;
}

function generatePayslipHTML(opts: {
  name: string;
  department: string | null;
  period: { label: string; start: string; end: string };
  days: DayRow[];
  paymentType: 'hourly' | 'fixed' | 'fixed_flexible';
  hourlyRate: number;
  monthlyRate: number;
  totalDaysWorked: number;
  leaveDays: number;
  totalHoursRaw: number;
  totalHoursBillable: number;
  totalOvertime: number;
  basePay: number;
  overtimePay: number;
  adjustments: number;
  totalPay: number;
  generatedDate: string;
  logoUrl: string;
}) {
  // All amounts arrive already converted to PHP — no currency conversion here.
  const { name, department, period, days, paymentType, hourlyRate, monthlyRate,
    totalDaysWorked, leaveDays, totalHoursRaw, totalHoursBillable, totalOvertime,
    basePay, overtimePay, adjustments, totalPay, generatedDate, logoUrl } = opts;

  const fmt = (val: number) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(val);

  const rateDisplay = paymentType === 'fixed'
    ? `${fmt(monthlyRate)} / month (bi-monthly disbursement of ${fmt(monthlyRate / 2)})`
    : `₱${hourlyRate.toFixed(2)} per hour`;

  const dayRows = days.map(d => `
    <tr>
      <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:#374151;">${fmtDate(d.date)}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:#374151;text-align:center;"${d.leave ? ' colspan="2"' : ''}>${d.leave ? 'Paid leave' : fmtTime(d.first_on)}</td>
      ${d.leave ? '' : `<td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:#374151;text-align:center;">${fmtTime(d.last_off)}</td>`}
      <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:#6b7280;text-align:center;">${d.leave ? '—' : d.hours_raw.toFixed(2)}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;font-weight:600;color:#111827;text-align:center;">${d.hours_capped.toFixed(2)}${!d.leave && d.leave_hours ? `<div style="font-size:10px;font-weight:400;color:#6b7280;">incl. ${d.leave_hours.toFixed(2)} paid leave</div>` : ''}</td>
      ${d.overtime_hours > 0
        ? `<td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:#7c3aed;font-weight:600;text-align:center;">+${d.overtime_hours}</td>`
        : `<td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:#d1d5db;text-align:center;">—</td>`}
    </tr>
  `).join('');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Payslip – ${name} – ${period.label}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; color: #111827; background: #fff; padding: 48px; font-size: 13px; line-height: 1.5; }
    @media print {
      body { padding: 24px; }
      .no-print { display: none !important; }
      @page { margin: 1cm; }
    }
  </style>
</head>
<body>

  <!-- Letterhead -->
  <div style="display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:20px;border-bottom:1px solid #e5e7eb;margin-bottom:28px;">
    <div style="display:flex;align-items:center;gap:14px;">
      <img src="${logoUrl}" alt="Huna Creatives" style="height:44px;width:auto;object-fit:contain;" />
      <div style="font-size:11px;color:#9ca3af;">Cebu, Philippines · hunacreatives.com</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:22px;font-weight:800;color:#FF6B35;letter-spacing:3px;">PAYSLIP</div>
      <div style="font-size:11px;color:#9ca3af;margin-top:4px;">Document No. HC-${Date.now().toString().slice(-8)}</div>
      <div style="font-size:11px;color:#9ca3af;">Issued: ${generatedDate}</div>
    </div>
  </div>

  <!-- Certification statement -->
  <div style="background:#f9fafb;padding:14px 16px;border-radius:8px;margin-bottom:28px;">
    <p style="font-size:12px;color:#374151;line-height:1.7;">
      <strong>To Whom It May Concern:</strong><br>
      This is to certify that <strong>${name}</strong>${department ? `, assigned to the <strong>${department}</strong> department,` : ''} is an active independent contractor of <strong>Huna Creatives</strong>, a creative agency based in Cebu, Philippines. This document serves as an official record of compensation rendered for the pay period indicated below, and may be used for financial, banking, or institutional purposes.
    </p>
  </div>

  <!-- Employee + Period info -->
  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px;margin-bottom:28px;">
    <div>
      <div style="font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;font-weight:600;">Employee</div>
      <div style="font-size:15px;font-weight:700;color:#111827;">${name}</div>
      ${department ? `<div style="font-size:12px;color:#6b7280;margin-top:2px;">${department}</div>` : ''}
      <div style="font-size:11px;color:#9ca3af;margin-top:2px;">Independent Contractor</div>
    </div>
    <div>
      <div style="font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;font-weight:600;">Pay Period</div>
      <div style="font-size:14px;font-weight:700;color:#111827;">${period.label}</div>
      <div style="font-size:11px;color:#6b7280;margin-top:2px;">${period.start} to ${period.end}</div>
    </div>
    <div>
      <div style="font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;font-weight:600;">Compensation Basis</div>
      <div style="font-size:13px;font-weight:600;color:#111827;">${paymentType === 'fixed' ? 'Fixed Monthly Rate' : 'Hourly Rate'}</div>
      <div style="font-size:11px;color:#6b7280;margin-top:2px;">${rateDisplay}</div>
    </div>
  </div>

  <!-- Summary stats -->
  <div style="display:grid;grid-template-columns:repeat(${totalOvertime > 0 ? 4 : 3},1fr);gap:10px;margin-bottom:28px;">
    <div style="background:#f3f4f6;border-radius:10px;padding:14px;text-align:center;">
      <div style="font-size:24px;font-weight:800;color:#111827;">${totalDaysWorked}</div>
      <div style="font-size:10px;color:#6b7280;margin-top:3px;text-transform:uppercase;letter-spacing:0.5px;">Days Worked${leaveDays > 0 ? ` + ${leaveDays} Paid Leave` : ''}</div>
    </div>
    <div style="background:#f3f4f6;border-radius:10px;padding:14px;text-align:center;">
      <div style="font-size:24px;font-weight:800;color:#111827;">${totalHoursRaw.toFixed(1)}</div>
      <div style="font-size:10px;color:#6b7280;margin-top:3px;text-transform:uppercase;letter-spacing:0.5px;">Total Hours Logged</div>
    </div>
    <div style="background:#e0f2fe;border-radius:10px;padding:14px;text-align:center;">
      <div style="font-size:24px;font-weight:800;color:#0369a1;">${totalHoursBillable.toFixed(1)}</div>
      <div style="font-size:10px;color:#6b7280;margin-top:3px;text-transform:uppercase;letter-spacing:0.5px;">Billable Hours</div>
    </div>
    ${totalOvertime > 0 ? `
    <div style="background:#ede9fe;border-radius:10px;padding:14px;text-align:center;">
      <div style="font-size:24px;font-weight:800;color:#7c3aed;">+${totalOvertime}</div>
      <div style="font-size:10px;color:#6b7280;margin-top:3px;text-transform:uppercase;letter-spacing:0.5px;">Overtime Hours</div>
    </div>` : ''}
  </div>

  <!-- Attendance table -->
  <div style="margin-bottom:28px;">
    <div style="font-size:10px;font-weight:700;color:#6b7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:10px;">Attendance Record</div>
    <table style="width:100%;border-collapse:collapse;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
      <thead>
        <tr style="background:#f9fafb;">
          <th style="padding:9px 10px;text-align:left;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e5e7eb;">Date</th>
          <th style="padding:9px 10px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e5e7eb;">Time In</th>
          <th style="padding:9px 10px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e5e7eb;">Time Out</th>
          <th style="padding:9px 10px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e5e7eb;">Raw Hrs</th>
          <th style="padding:9px 10px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e5e7eb;">Billable Hrs</th>
          <th style="padding:9px 10px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e5e7eb;">Overtime</th>
        </tr>
      </thead>
      <tbody>
        ${days.length > 0 ? dayRows : `<tr><td colspan="6" style="padding:20px;text-align:center;color:#9ca3af;font-style:italic;">No attendance records for this period.</td></tr>`}
      </tbody>
    </table>
  </div>

  <!-- Earnings breakdown -->
  <div style="border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;margin-bottom:28px;">
    <div style="background:#f9fafb;padding:11px 16px;font-size:10px;font-weight:700;color:#6b7280;text-transform:uppercase;letter-spacing:0.8px;border-bottom:1px solid #e5e7eb;">Compensation Breakdown</div>
    <table style="width:100%;border-collapse:collapse;">
      <tbody>
        ${paymentType === 'fixed' ? `
        <tr>
          <td style="padding:11px 16px;color:#374151;border-bottom:1px solid #f3f4f6;">Fixed Service Fee &nbsp;<span style="color:#9ca3af;font-size:11px;">(${fmt(monthlyRate)}/mo ÷ 2 periods)</span></td>
          <td style="padding:11px 16px;text-align:right;font-weight:600;color:#111827;border-bottom:1px solid #f3f4f6;">${fmt(basePay)}</td>
        </tr>` : `
        <tr>
          <td style="padding:11px 16px;color:#374151;border-bottom:1px solid #f3f4f6;">Base Pay &nbsp;<span style="color:#9ca3af;font-size:11px;">(${totalHoursBillable.toFixed(2)} billable hrs × ₱${hourlyRate}/hr)</span></td>
          <td style="padding:11px 16px;text-align:right;font-weight:600;color:#111827;border-bottom:1px solid #f3f4f6;">${fmt(basePay)}</td>
        </tr>`}
        ${totalOvertime > 0 ? `
        <tr>
          <td style="padding:11px 16px;color:#7c3aed;border-bottom:1px solid #f3f4f6;">Overtime Compensation &nbsp;<span style="color:#9ca3af;font-size:11px;">(${totalOvertime} hrs × ₱${hourlyRate}/hr)</span></td>
          <td style="padding:11px 16px;text-align:right;font-weight:600;color:#7c3aed;border-bottom:1px solid #f3f4f6;">+ ${fmt(overtimePay)}</td>
        </tr>` : ''}
        ${adjustments !== 0 ? `
        <tr>
          <td style="padding:11px 16px;color:${adjustments > 0 ? '#047857' : '#e11d48'};border-bottom:1px solid #f3f4f6;">HR Adjustments</td>
          <td style="padding:11px 16px;text-align:right;font-weight:600;color:${adjustments > 0 ? '#047857' : '#e11d48'};border-bottom:1px solid #f3f4f6;">${adjustments > 0 ? '+ ' : ''}${fmt(adjustments)}</td>
        </tr>` : ''}
        <tr style="background:#fff7f4;">
          <td style="padding:16px;font-weight:800;font-size:15px;color:#111827;">
            TOTAL COMPENSATION
            <div style="font-size:11px;font-weight:400;color:#9ca3af;margin-top:2px;">For the period ${period.label}</div>
          </td>
          <td style="padding:16px;text-align:right;font-weight:900;font-size:22px;color:#FF6B35;">${fmt(totalPay)}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <!-- Signature block -->
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:48px;margin-bottom:32px;margin-top:16px;">
    <div>
      <img src="${FRANCIS_SIG}" alt="Signature" style="height:64px;width:auto;max-width:240px;object-fit:contain;display:block;margin-bottom:4px;" />
      <div style="border-top:1.5px solid #374151;padding-top:8px;">
        <div style="font-size:12px;font-weight:700;color:#111827;">Francis Fiel Roble</div>
        <div style="font-size:11px;color:#6b7280;">Owner, Huna Creatives</div>
        <div style="font-size:11px;color:#6b7280;">Date: ${generatedDate}</div>
      </div>
    </div>
    <div>
      <div style="border-top:1.5px solid #d1d5db;padding-top:8px;margin-top:68px;">
        <div style="font-size:12px;font-weight:700;color:#111827;">${name}</div>
        <div style="font-size:11px;color:#6b7280;">Independent Contractor</div>
        <div style="font-size:11px;color:#6b7280;">Date: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</div>
      </div>
    </div>
  </div>

  <!-- Footer -->
  <div style="border-top:1px solid #f0f0f0;padding-top:16px;display:flex;justify-content:space-between;align-items:flex-start;">
    <div style="font-size:10px;color:#9ca3af;max-width:420px;line-height:1.7;">
      This document is an officially issued payslip by Huna Creatives. Attendance and hours are recorded via the company's internal time-tracking system. This payslip may be presented to banks, government agencies, or other institutions as proof of income.
      <br>For verification, contact us at <strong>hunacreatives.com</strong>.
    </div>
    <div style="text-align:right;">
      <img src="${logoUrl}" alt="Huna Creatives" style="height:28px;width:auto;opacity:0.3;" />
    </div>
  </div>

</body>
</html>`;
}

export default function ContractorPayoutsPage() {
  const { hubUser } = useAuth();
  const { isDemo } = useDemo();
  const startDate = (hubUser as any)?.start_date ?? null;
  const periods = useMemo(() => {
    const all = getPeriods();
    return startDate ? all.filter((p: any) => p.end >= startDate) : all;
  }, [startDate]);

  const [selectedPeriod, setSelectedPeriod] = useState<(typeof periods)[number] | null>(null);
  const [days, setDays] = useState<DayRow[]>([]);

  // Wait for hubUser to load, then pick the admin-controlled active period
  // from the correctly-filtered periods list. Re-runs if start_date changes.
  useEffect(() => {
    if (!hubUser && !isDemo) return;
    if (!periods.length) {
      setSelectedPeriod(null);
      setDays([]);
      setLoading(false);
      return;
    }
    if (isDemo) {
      setSelectedPeriod((prev) => prev ?? periods[periods.length - 1]);
      return;
    }
    getSetting('active_payroll_period', '').then(v => {
      const found = v ? periods.find((p: any) => p.start === v) : null;
      setSelectedPeriod((prev) => prev ?? (found ?? periods[periods.length - 1]));
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hubUser?.id, periods, isDemo]);

  // Button unlocks on the cutoff day itself (compare date only, not time)
  const todayPHT = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const [closedPeriods, setClosedPeriods] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (isDemo) return;
    // hub_payroll_batches is staff-only: it carries total_amount, the
    // company-wide payroll spend. hub_payroll_periods is the same rows with
    // only the period fields, which is all this needs.
    supabase.from('hub_payroll_periods').select('period_start').eq('status', 'closed')
      .then(({ data }) => setClosedPeriods(new Set((data ?? []).map((r: any) => r.period_start))));
  }, [isDemo]);
  const isSelectedPeriodClosed = !!selectedPeriod && closedPeriods.has(selectedPeriod.start);
  const canSubmitPeriod = selectedPeriod ? todayPHT >= selectedPeriod.end && !isSelectedPeriodClosed : false;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [existingPayout, setExistingPayout] = useState<any>(null);
  const [rateHistory, setRateHistory] = useState<RateEntry[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [disputeModal, setDisputeModal] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeSaving, setDisputeSaving] = useState(false);
  const [existingDispute, setExistingDispute] = useState<any>(null);
  // Notices to explain for this period, plus any still waiting on a reply
  const [notices, setNotices] = useState<any[]>([]);
  const [noticeReplies, setNoticeReplies] = useState<Record<string, string>>({});
  const [noticeSending, setNoticeSending] = useState<string | null>(null);

  const fetchDays = async () => {
    if (isDemo) {
      if (!selectedPeriod) return;
      setLoadError('');
      // Build the days worked this period (weekdays, ~8h, Friday OT).
      const rows: DayRow[] = [];
      const cur = new Date(selectedPeriod.start + 'T12:00:00');
      const end = new Date(selectedPeriod.end + 'T12:00:00');
      const today = new Date();
      while (cur <= end && cur <= today) {
        const dow = cur.getDay();
        if (dow !== 0 && dow !== 6) {
          const date = cur.toISOString().slice(0, 10);
          const ot = dow === 5 ? 1.5 : 0;
          rows.push({
            date,
            hours_raw: Number((8 + ot).toFixed(1)),
            hours_capped: 8,
            overtime_hours: ot,
            first_on: `${date}T09:00:00`,
            last_off: `${date}T1${ot ? 9 : 8}:00:00`,
          });
        }
        cur.setDate(cur.getDate() + 1);
      }
      setDays(rows);
      const rate = 320;
      setRateHistory([{ effective_date: '2026-01-01', payment_type: 'hourly', hourly_rate: rate, monthly_rate: null }]);

      // Only PAST periods have a submitted payout; amounts derive from that
      // period's own days, so each period differs. The current period shows
      // nothing submitted yet (estimate + submit button).
      const isPast = selectedPeriod.end < todayPHT;
      if (isPast) {
        const approvedHours = rows.reduce((s, d) => s + d.hours_capped, 0);
        const otHours = rows.reduce((s, d) => s + d.overtime_hours, 0);
        const basePay = approvedHours * rate;
        const overtimePay = Math.round(otHours * rate * 1.25);
        // Most-recent finished period is still "incoming"; older ones are paid.
        const daysSinceEnd = Math.floor((Date.parse(todayPHT) - Date.parse(selectedPeriod.end)) / 86400000);
        const status = daysSinceEnd <= 16 ? 'hr_approved' : 'paid';
        setExistingPayout({
          id: Number(selectedPeriod.start.replace(/-/g, '')),
          status,
          approved_hours: approvedHours,
          hourly_rate: rate,
          base_pay: basePay,
          overtime_pay: overtimePay,
          bonus: 0, incentives: 0, reimbursements: 0, deductions: 0, advances: 0, penalties: 0, adjustments: 0,
          final_payout: basePay + overtimePay,
          payment_date: status === 'paid' ? selectedPeriod.end : null,
        });
      } else {
        setExistingPayout(null);
      }
      setExistingDispute(null);
      setNotices([]);
      setLoading(false);
      return;
    }
    if (!hubUser || !selectedPeriod) return;

    setLoadError('');
    setLoading(true);
    try {
      const isCurrentPeriod = todayPHT >= selectedPeriod.start && todayPHT <= selectedPeriod.end;
      const [slackRes, daysRes, payoutRes, rateRes, leaveRes] = await Promise.all([
        isCurrentPeriod ? supabase.functions.invoke('slack-attendance') : Promise.resolve({ data: null } as any),
        supabase
          .from('hub_daily_hours')
          .select('date, hours_raw, hours_capped, overtime_hours, first_on, last_off')
          .eq('user_id', hubUser.id)
          .gte('date', selectedPeriod.start)
          .lte('date', selectedPeriod.end)
          .order('date', { ascending: true }),
        supabase
          .from('hub_payouts')
          .select('id, status, final_payout, payment_date, approved_hours, hourly_rate, base_pay, overtime_pay, bonus, incentives, reimbursements, deductions, advances, penalties, adjustments, hr_note')
          .eq('contractor_id', hubUser.id)
          .eq('cutoff_start', selectedPeriod.start)
          .maybeSingle(),
        supabase
          .from('hub_rate_history')
          .select('effective_date, payment_type, hourly_rate, monthly_rate')
          .eq('contractor_id', hubUser.id)
          .lte('effective_date', selectedPeriod.end)
          .order('effective_date', { ascending: true }),
        fetchPaidLeave(selectedPeriod.start, selectedPeriod.end, hubUser.id),
      ]);
      // Submitting saves the pay shown here, so never show it short of leave.
      if (leaveRes.error) throw leaveRes.error;
      const payout = payoutRes.data ?? null;
      const loggedDays = mergeLiveAttendanceIntoDailyHours(
        (((daysRes.data as DayRow[]) ?? []) as any[]).map((d: any) => ({ ...d, user_id: hubUser.id })),
        (slackRes as any)?.data?.attendance || [],
        [hubUser.id],
        todayPHT,
      );
      const mergedDays = creditPaidLeave(loggedDays, leaveRes.leaves, [hubUser as any], selectedPeriod.start, selectedPeriod.end)
        .map(({ user_id: _userId, ...rest }) => rest as DayRow)
        .filter(d => d.date >= selectedPeriod.start && d.date <= selectedPeriod.end)
        .sort((a, b) => a.date.localeCompare(b.date));
      setDays(mergedDays);
      setRateHistory((rateRes.data as RateEntry[]) ?? []);
      setExistingPayout(payout);

      if (payout?.id) {
        const { data: dispute } = await supabase
          .from('hub_payslip_disputes')
          .select('id, reason, status, admin_notes, created_at')
          .eq('payout_id', payout.id)
          .maybeSingle();
        setExistingDispute(dispute ?? null);
      } else {
        setExistingDispute(null);
      }

      const { data: noticeRows } = await supabase
        .from('hub_notices_to_explain')
        .select('id, period_start, period_end, incidents, details, reply_by, status, response, responded_at, decision, decision_note, decided_at')
        .eq('contractor_id', hubUser.id)
        .or(`period_start.eq.${selectedPeriod.start},status.eq.open`)
        .order('created_at', { ascending: true });
      setNotices(noticeRows ?? []);
    } catch (error) {
      console.error('Employee payouts load failed:', error);
      setLoadError('Unable to load payout details right now.');
      setDays([]);
      setRateHistory([]);
      setExistingPayout(null);
      setExistingDispute(null);
      setNotices([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if ((hubUser?.id || isDemo) && selectedPeriod) fetchDays();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hubUser?.id, selectedPeriod?.start, isDemo]);

  const paymentType = (hubUser as any)?.payment_type || 'hourly';
  const currentHourlyRate = Number((hubUser as any)?.hourly_rate || 0);
  const currentMonthlyRate = Number((hubUser as any)?.monthly_rate || 0);
  const workDays = ((hubUser as any)?.work_days as string[] | null | undefined) || [];
  const hoursPerDay = deriveHoursPerDay((hubUser as any)?.shift_start, (hubUser as any)?.shift_end);
  const currency = (hubUser as any)?.currency || 'PHP';
  const isUSD = currency === 'USD';
  const [usdRate, setUsdRate] = useState(56);
  useEffect(() => {
    if (isUSD) getSetting('usd_rate', '56').then(v => setUsdRate(parseFloat(v || '56')));
  }, [isUSD]);
  const toPhp = (val: number) => isUSD ? val * usdRate : val;
  const fmt = (val: number) => fmtPHP(toPhp(val));

  // Leave days are paid (billable) but not worked.
  const workedDays = days.filter(d => !d.leave);
  const totalDaysWorked = workedDays.length;
  const leaveDays = days.reduce((s, d) => s + (d.leave_hours || 0), 0) / Math.min(8, hoursPerDay);
  const totalHoursRaw = workedDays.reduce((s, d) => s + d.hours_raw, 0);
  const totalHoursBillable = days.reduce((s, d) => s + d.hours_capped, 0);
  const totalOvertime = days.reduce((s, d) => s + (d.overtime_hours || 0), 0);

  // Prorated pay calculation using rate history (same logic as admin payroll page)
  const activePeriod = selectedPeriod ?? periods[periods.length - 1] ?? null;
  const changeInPeriod = activePeriod ? rateHistory.find(r =>
    r.effective_date >= activePeriod.start && r.effective_date <= activePeriod.end
  ) : undefined;
  const rateAtStart = activePeriod ? [...rateHistory].filter(r => r.effective_date < activePeriod.start).pop() || null : null;

  let basePay: number;
  let overtimePay: number;
  let otRate: number;
  let isProrated = false;
  let displayMonthlyRate: number;
  let displayHourlyRate: number;
  let proratedLabel = '';

  if (changeInPeriod) {
    isProrated = true;
    const beforeChange = [...rateHistory].filter(r => r.effective_date < changeInPeriod.effective_date).pop();
    const oldMonthly = beforeChange?.monthly_rate ?? currentMonthlyRate;
    const oldHourly  = beforeChange?.hourly_rate  ?? currentHourlyRate;
    const newMonthly = changeInPeriod.monthly_rate || 0;
    const newHourly  = changeInPeriod.hourly_rate  || 0;
    displayMonthlyRate = newMonthly;
    displayHourlyRate  = newHourly;
    if (paymentType === 'fixed' || paymentType === 'fixed_flexible') {
      const today = localToday();
      const isCurrentPeriod = !!activePeriod && today >= activePeriod.start && today <= activePeriod.end;
      let hrsAtOld = 0;
      let hrsAtNew = 0;
      for (const d of days) {
        if (d.date < changeInPeriod.effective_date) hrsAtOld += d.hours_capped;
        else hrsAtNew += d.hours_capped;
      }
      const splitAccrual = computeSplitFixedAccrual({
        periodStart: activePeriod!.start,
        periodEnd: activePeriod!.end,
        changeDate: changeInPeriod.effective_date,
        workDays,
        oldMonthlyRate: oldMonthly,
        newMonthlyRate: newMonthly,
        oldCappedHours: hrsAtOld,
        newCappedHours: hrsAtNew,
        hoursPerDay,
      });
      const isStillAccruing = isCurrentPeriod
        && (splitAccrual.oldEarnedDayUnits + splitAccrual.newEarnedDayUnits) > 0
        && (splitAccrual.oldEarnedDayUnits + splitAccrual.newEarnedDayUnits) < splitAccrual.totalScheduledDays;
      basePay = splitAccrual.accruedPay;
      const oldOT = oldHourly || oldMonthly / standardMonthlyHours(hoursPerDay);
      const newOT = newHourly || newMonthly / standardMonthlyHours(hoursPerDay);
      let otAtOld = 0, otAtNew = 0;
      for (const d of days) {
        if (d.date < changeInPeriod.effective_date) otAtOld += d.overtime_hours || 0;
        else otAtNew += d.overtime_hours || 0;
      }
      overtimePay = otAtOld * oldOT + otAtNew * newOT;
      otRate = newOT;
      proratedLabel = `${splitAccrual.oldEarnedDayUnits.toFixed(2)}/${splitAccrual.oldScheduledDays} earned days @ ₱${oldMonthly.toLocaleString()}/mo · ${splitAccrual.newEarnedDayUnits.toFixed(2)}/${splitAccrual.newScheduledDays} earned days @ ₱${newMonthly.toLocaleString()}/mo${isStillAccruing ? ' · accruing' : ''}`;
    } else {
      let hrsAtOld = 0, hrsAtNew = 0;
      for (const d of days) {
        if (d.date < changeInPeriod.effective_date) hrsAtOld += d.hours_capped;
        else hrsAtNew += d.hours_capped;
      }
      basePay = hrsAtOld * oldHourly + hrsAtNew * newHourly;
      otRate = newHourly;
      overtimePay = totalOvertime * newHourly;
    }
  } else {
    const eff = rateAtStart;
    const monthly = eff?.monthly_rate ?? currentMonthlyRate;
    const hourly  = eff?.hourly_rate  ?? currentHourlyRate;
    displayMonthlyRate = monthly;
    displayHourlyRate  = hourly;
    if (paymentType === 'fixed' || paymentType === 'fixed_flexible') {
      const today = localToday();
      const isCurrentPeriod = !!activePeriod && today >= activePeriod.start && today <= activePeriod.end;
      const fixedAccrual = computeFixedAccrual({
        periodStart: activePeriod!.start,
        periodEnd: activePeriod!.end,
        monthlyRate: monthly,
        workDays,
        cappedHours: totalHoursBillable,
        hoursPerDay,
      });
      const isStillAccruing = isCurrentPeriod
        && fixedAccrual.earnedDayUnits > 0
        && fixedAccrual.earnedDayUnits < fixedAccrual.totalScheduledDays;
      basePay = fixedAccrual.accruedPay;
      isProrated = true;
      proratedLabel = `${fixedAccrual.earnedDayUnits.toFixed(2)}/${fixedAccrual.totalScheduledDays} earned days${isStillAccruing ? ' · accruing' : ''}`;
      otRate = hourly || monthly / standardMonthlyHours(hoursPerDay);
    } else {
      basePay = totalHoursBillable * hourly;
      otRate = hourly;
    }
    overtimePay = totalOvertime * otRate;
  }
  const totalPay = basePay + overtimePay;
  // Adjustments are entered by HR directly in PHP (admin payroll page), unlike
  // base_pay/overtime_pay which persist in the contractor's native currency — so
  // this must NOT be run through toPhp() again at display time.
  const payoutAdjustments = (() => {
    if (!existingPayout) return 0;
    const arrayTotal = Array.isArray(existingPayout.adjustments)
      ? existingPayout.adjustments.reduce((sum: number, item: any) => sum + Number(item?.amount || 0), 0)
      : 0;
    const legacyTotal =
      Number(existingPayout.bonus || 0)
      + Number(existingPayout.incentives || 0)
      + Number(existingPayout.reimbursements || 0)
      - Number(existingPayout.deductions || 0)
      - Number(existingPayout.advances || 0)
      - Number(existingPayout.penalties || 0);
    return arrayTotal || legacyTotal;
  })();
  const persistedBasePay = existingPayout?.base_pay != null && Number(existingPayout.base_pay) > 0 ? Number(existingPayout.base_pay) : null;
  const persistedOvertimePay = existingPayout?.overtime_pay != null ? Number(existingPayout.overtime_pay) : null;
  const displayBasePay = persistedBasePay ?? basePay;
  const displayOvertimePay = persistedOvertimePay ?? overtimePay;
  // If admin manually set overtime_pay but hub_daily_hours has no OT rows yet,
  // derive the display hours from the saved pay value so the payslip shows correctly.
  const displayOvertimeHours = totalOvertime > 0
    ? totalOvertime
    : (persistedOvertimePay != null && persistedOvertimePay > 0 && otRate > 0
      ? parseFloat((persistedOvertimePay / otRate).toFixed(2))
      : 0);
  // Single source of truth for the grand total, fully converted to PHP once.
  const displayTotalPay = toPhp(displayBasePay) + toPhp(displayOvertimePay) + payoutAdjustments;

  const handleSubmit = async () => {
    if (!hubUser || submitting) return;
    setSubmitting(true);
    const { data, error } = await supabase.from('hub_payouts').upsert({
      contractor_id: hubUser.id,
      cutoff_start: activePeriod!.start,
      cutoff_end: activePeriod!.end,
      approved_hours: totalHoursBillable,
      hourly_rate: paymentType === 'hourly' ? displayHourlyRate : displayMonthlyRate / standardMonthlyHours(hoursPerDay),
      base_pay: basePay,
      bonus: 0,
      incentives: 0,
      reimbursements: 0,
      deductions: 0,
      advances: 0,
      penalties: 0,
      final_payout: totalPay,
      status: 'submitted',
      submitted_at: new Date().toISOString(),
      locked: false,
    }, { onConflict: 'contractor_id,cutoff_start' }).select('id, status, final_payout, payment_date').single();
    if (!error && data) {
      setExistingPayout(data);
      await supabase.functions.invoke('notify-payslip-submitted', { body: { payout_id: data.id } });
    }
    setSubmitting(false);
  };

  const submitDispute = async () => {
    if (!hubUser || !existingPayout || !disputeReason.trim()) return;
    setDisputeSaving(true);
    const { error } = await supabase.from('hub_payslip_disputes').insert({
      payout_id: existingPayout.id,
      contractor_id: hubUser.id,
      reason: disputeReason.trim(),
    });
    if (error) {
      setDisputeSaving(false);
      window.alert(`Failed to submit dispute: ${error.message}`);
      return;
    }
    supabase.functions.invoke('notify-payslip-submitted', { body: { payout_id: existingPayout.id, type: 'dispute' } }).catch(console.error);
    setDisputeSaving(false);
    setDisputeModal(false);
    setDisputeReason('');
    await fetchDays();
  };

  const replyToNotice = async (noticeId: string) => {
    const text = noticeReplies[noticeId]?.trim();
    if (!text || isDemo) return;
    if (!window.confirm('Send your explanation to HR? You can only send it once.')) return;
    setNoticeSending(noticeId);
    const { error } = await supabase.rpc('reply_to_notice_to_explain', { p_notice_id: noticeId, p_response: text });
    setNoticeSending(null);
    if (error) {
      window.alert(`Failed to send your reply: ${error.message}`);
      return;
    }
    supabase.functions.invoke('notify-notice-to-explain', { body: { notice_id: noticeId, event: 'reply' } }).catch(console.error);
    setNoticeReplies(prev => { const n = { ...prev }; delete n[noticeId]; return n; });
    await fetchDays();
  };

  const handleDownload = () => {
    if (!activePeriod) return;
    const html = generatePayslipHTML({
      name: hubUser?.full_name || '',
      department: (hubUser as any)?.department || null,
      period: activePeriod,
      days,
      paymentType,
      hourlyRate: toPhp(displayHourlyRate),
      monthlyRate: toPhp(displayMonthlyRate),
      totalDaysWorked,
      leaveDays,
      totalHoursRaw,
      totalHoursBillable,
      totalOvertime: displayOvertimeHours,
      basePay: toPhp(displayBasePay),
      overtimePay: toPhp(displayOvertimePay),
      adjustments: payoutAdjustments,
      totalPay: displayTotalPay,
      generatedDate: new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
      logoUrl: `${window.location.origin}/images/547b59870e776a20eb28e4f20931787c.png`,
    });
    const win = window.open('', '_blank', 'width=900,height=1000');
    if (!win) return;
    win.document.write(html);
    win.document.close();
    setTimeout(() => win.print(), 400);
  };

  return (
    <ContractorLayout title="Payouts">
      <div className="max-w-2xl space-y-5">
        {!activePeriod ? (
          <div className="bg-white border border-gray-100 rounded-xl p-8 text-center">
            <i className="ri-calendar-event-line text-2xl text-gray-300 block mb-2"></i>
            <p className="text-sm font-medium text-gray-700">No payout periods available yet</p>
            <p className="text-sm text-gray-400 mt-1">This usually means the contractor start date is missing or set in the future.</p>
          </div>
        ) : (
          <>

        {/* Period selector */}
        <div className="bg-white border border-gray-100 rounded-xl p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-gray-800">Pay Period</p>
            <select
              value={activePeriod.start}
              onChange={(e) => setSelectedPeriod(periods.find(p => p.start === e.target.value) ?? activePeriod)}
              className="flex-1 max-w-[220px] border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35] bg-white cursor-pointer"
            >
              {periods.map((p) => (
                <option key={p.start} value={p.start}>{p.label}</option>
              ))}
            </select>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <i className="ri-loader-4-line animate-spin text-2xl text-gray-300"></i>
          </div>
        ) : loadError ? (
          <div className="bg-white border border-red-100 rounded-xl p-5">
            <div className="flex items-start gap-3">
              <i className="ri-error-warning-line text-red-500 text-lg mt-0.5"></i>
              <div>
                <p className="text-sm font-medium text-gray-900">Payout page couldn&apos;t load</p>
                <p className="text-sm text-gray-500 mt-1">{loadError}</p>
                <button
                  onClick={fetchDays}
                  className="mt-3 inline-flex items-center gap-2 rounded-lg bg-[#111827] px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 transition-colors cursor-pointer"
                >
                  Retry
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Notices to explain — open ones from any period stay on top until answered */}
            {notices.map(n => {
              const dates = (n.incidents ?? []).map((i: { date: string }) => fmtDate(i.date)).join(' · ');
              const fmtLong = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'long', day: 'numeric' });
              if (n.status === 'decided') {
                return (
                  <div key={n.id} className="rounded-xl px-4 py-3 border bg-gray-50 border-gray-100">
                    <div className="flex items-center gap-2 mb-1">
                      <i className="ri-file-text-line text-sm text-gray-400"></i>
                      <p className="text-xs font-semibold text-gray-700">Notice to explain · {NOTICE_DECISIONS[n.decision] ?? n.decision}</p>
                    </div>
                    <p className="text-xs text-gray-500 ml-5">{dates}</p>
                    {n.decision_note && <p className="text-xs text-gray-600 ml-5 mt-1 whitespace-pre-wrap"><strong>HR: </strong>{n.decision_note}</p>}
                  </div>
                );
              }
              return (
                <div key={n.id} className="rounded-xl px-4 py-3.5 border bg-amber-50 border-amber-100 space-y-2.5">
                  <div className="flex items-start gap-2">
                    <i className="ri-file-warning-line text-base text-amber-600 mt-px"></i>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-amber-900">Notice to explain</p>
                      <p className="text-xs text-amber-700 mt-0.5">{dates}</p>
                      <p className="text-xs text-gray-700 mt-1.5 whitespace-pre-wrap">{n.details}</p>
                    </div>
                  </div>
                  {n.status === 'answered' ? (
                    <div className="ml-6 px-3 py-2 bg-white border border-amber-100 rounded-lg">
                      <p className="text-[11px] font-semibold text-gray-500 mb-0.5">Your reply · sent to HR</p>
                      <p className="text-xs text-gray-700 whitespace-pre-wrap">{n.response}</p>
                    </div>
                  ) : (
                    <div className="ml-6 space-y-2">
                      <p className="text-xs text-amber-800">Please explain in writing by <strong>{fmtLong(n.reply_by)}</strong>. You can also ask HR for a meeting. This doesn't hold your pay.</p>
                      <textarea
                        rows={4}
                        value={noticeReplies[n.id] ?? ''}
                        onChange={e => setNoticeReplies(prev => ({ ...prev, [n.id]: e.target.value }))}
                        placeholder="Your explanation"
                        maxLength={3000}
                        className="w-full px-3 py-2 text-sm border border-amber-200 bg-white rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-200 resize-y"
                      />
                      <div className="flex justify-end">
                        <button
                          onClick={() => replyToNotice(n.id)}
                          disabled={noticeSending === n.id || !noticeReplies[n.id]?.trim()}
                          className="text-sm px-4 py-2 bg-[#111827] text-white rounded-lg hover:bg-gray-700 disabled:opacity-40 cursor-pointer"
                        >
                          {noticeSending === n.id ? 'Sending...' : 'Send explanation'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {/* Payslip preview card */}
            <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">

              {/* Payslip header */}
              <div className="bg-[#111827] px-6 py-5 flex items-start justify-between">
                <div>
                  <p className="text-white font-bold text-base">Huna Creatives</p>
                  <p className="text-white/40 text-xs mt-0.5">Employee Payment Summary</p>
                </div>
                <div className="text-right">
                  <p className="text-[#FF6B35] font-bold text-sm tracking-widest">PAYSLIP</p>
                  <p className="text-white/40 text-xs mt-1">{activePeriod.label}</p>
                </div>
              </div>

              {/* Employee info row */}
              <div className="px-6 py-4 border-b border-gray-50 grid grid-cols-2 sm:grid-cols-3 gap-4">
                <div>
                  <p className="text-xs text-gray-400 mb-0.5">Employee</p>
                  <p className="text-sm font-semibold text-gray-900">{hubUser?.full_name}</p>
                  {(hubUser as any)?.department && <p className="text-xs text-gray-400">{(hubUser as any).department}</p>}
                </div>
                <div>
                  <p className="text-xs text-gray-400 mb-0.5">Pay Period</p>
                  <p className="text-sm font-semibold text-gray-900">{activePeriod.label}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400 mb-0.5">Rate</p>
                  <p className="text-sm font-semibold text-gray-900">
                    {isProrated ? 'Prorated' : paymentType === 'hourly' ? `₱${toPhp(displayHourlyRate).toFixed(2)}/hr` : `₱${toPhp(displayMonthlyRate).toLocaleString()}/mo`}
                  </p>
                  <p className="text-xs text-gray-400">{isProrated ? proratedLabel : paymentType}</p>
                </div>
              </div>

              {/* Stats row */}
              <div className="px-6 py-4 border-b border-gray-50 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                {[
                  { label: leaveDays > 0 ? `Days Worked + ${leaveDays} Paid Leave` : 'Days Worked', value: totalDaysWorked, color: 'text-gray-900' },
                  { label: 'Hours Logged', value: `${totalHoursRaw.toFixed(1)}h`, color: 'text-gray-900' },
                  { label: 'Billable Hours', value: `${totalHoursBillable.toFixed(1)}h`, color: 'text-sky-700' },
                  { label: 'Overtime', value: displayOvertimeHours > 0 ? `+${displayOvertimeHours}h` : '—', color: displayOvertimeHours > 0 ? 'text-purple-700' : 'text-gray-400' },
                ].map(s => (
                  <div key={s.label} className="bg-gray-50 rounded-xl py-3">
                    <p className={`text-lg font-bold ${s.color}`}>{s.value}</p>
                    <p className="text-xs text-gray-400 mt-0.5">{s.label}</p>
                  </div>
                ))}
              </div>

              {/* Day log */}
              {days.length > 0 ? (
                <div className="px-6 py-4 border-b border-gray-50">
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Attendance Log</p>
                  <div className="space-y-1.5">
                    {days.map((d) => (
                      <div key={d.date} className="flex items-center gap-2 text-sm py-1.5 border-b border-gray-50 last:border-0">
                        <span className="text-gray-500 min-w-0 w-24 flex-shrink-0 text-xs">{fmtDate(d.date)}</span>
                        {d.leave
                          ? <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full flex-shrink-0">Paid leave</span>
                          : <span className="text-gray-400 text-xs flex-shrink-0 hidden sm:block">{fmtTime(d.first_on)}<i className="ri-arrow-right-line text-gray-300 mx-1"></i>{fmtTime(d.last_off)}</span>}
                        {!d.leave && !!d.leave_hours && (
                          <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full flex-shrink-0">incl. {d.leave_hours}h paid leave</span>
                        )}
                        <span className="flex-1 text-right">
                          <span className="font-medium text-gray-800 text-sm">{d.hours_capped.toFixed(2)}h</span>
                          {d.hours_raw > d.hours_capped && (
                            <span className="text-xs text-amber-500 ml-1" title="Capped at 8h">↑{d.hours_raw.toFixed(1)}h</span>
                          )}
                        </span>
                        {d.overtime_hours > 0 && (
                          <span className="text-xs px-1.5 py-0.5 bg-purple-100 text-purple-700 rounded font-medium flex-shrink-0">+{d.overtime_hours}h OT</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="px-6 py-8 text-center border-b border-gray-50">
                  <i className="ri-calendar-line text-2xl text-gray-200 block mb-2"></i>
                  <p className="text-sm text-gray-400">No attendance logged for this period</p>
                </div>
              )}

              {/* Earnings breakdown */}
              <div className="px-6 py-4">
                <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Earnings</p>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-gray-500">
                      {isProrated
                        ? `Prorated base (${proratedLabel})`
                        : paymentType !== 'hourly'
                          ? `Fixed base (${fmt(displayMonthlyRate)}/mo, earned from capped hours)`
                          : `Base pay (${totalHoursBillable.toFixed(2)}h × ₱${toPhp(displayHourlyRate).toFixed(2)})`}
                    </span>
                    <span className="text-sm font-medium text-gray-800">{fmt(displayBasePay)}</span>
                  </div>
                  {displayOvertimePay > 0 && (
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-purple-600">
                        Overtime ({displayOvertimeHours}h × ₱{toPhp(otRate).toFixed(2)}/hr)
                      </span>
                      <span className="text-sm font-medium text-purple-700">+{fmt(displayOvertimePay)}</span>
                    </div>
                  )}
                  {payoutAdjustments !== 0 && (
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-gray-500">HR adjustments</span>
                      <span className={`text-sm font-medium ${payoutAdjustments > 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                        {payoutAdjustments > 0 ? '+' : ''}{fmtPHP(payoutAdjustments)}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-3 mt-1 border-t border-gray-100">
                    <span className="font-semibold text-gray-900">Total Payout</span>
                    <span className="text-xl font-bold text-[#FF6B35]">{fmtPHP(displayTotalPay)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Status + actions */}
            {/* Admin can pre-create/edit a payout row (e.g. to add an adjustment) before
                the contractor submits — that leaves status='pending' with no submitted_at.
                Only treat it as "submitted" once the contractor has actually submitted. */}
            {existingPayout && existingPayout.status !== 'pending' ? (
              <div className="space-y-3">
                <div className={`rounded-xl px-4 py-3.5 flex items-center gap-3 ${
                  existingPayout.status === 'paid' ? 'bg-emerald-50 border border-emerald-100' :
                  existingPayout.status === 'hr_approved' ? 'bg-sky-50 border border-sky-100' :
                  'bg-amber-50 border border-amber-100'
                }`}>
                  <i className={`text-lg ${
                    existingPayout.status === 'paid' ? 'ri-checkbox-circle-fill text-emerald-500' :
                    existingPayout.status === 'hr_approved' ? 'ri-shield-check-fill text-sky-500' :
                    'ri-time-fill text-amber-500'
                  }`}></i>
                  <div className="flex-1">
                    <p className={`text-sm font-semibold ${
                      existingPayout.status === 'paid' ? 'text-emerald-800' :
                      existingPayout.status === 'hr_approved' ? 'text-sky-800' : 'text-amber-800'
                    }`}>
                      {existingPayout.status === 'paid' ? 'Payment sent' :
                       existingPayout.status === 'hr_approved' ? 'Approved — payment incoming' :
                       'Submitted — awaiting HR review'}
                    </p>
                    {existingPayout.status === 'paid' && existingPayout.payment_date && (
                      <p className="text-xs text-emerald-600 mt-0.5">Paid on {new Date(existingPayout.payment_date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}</p>
                    )}
                    {existingPayout.status === 'submitted' && (
                      <p className="text-xs text-amber-600 mt-0.5">Your payslip is under review.</p>
                    )}
                    {existingPayout.status === 'hr_approved' && (
                      <p className="text-xs text-sky-600 mt-0.5">Approved! Payment will be sent within 2 days.</p>
                    )}
                  </div>
                  <span className="text-sm font-bold text-gray-800">{fmtPHP(displayTotalPay)}</span>
                </div>
                <button
                  onClick={handleDownload}
                  className="w-full flex items-center justify-center gap-2 border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium py-2.5 rounded-xl transition-colors cursor-pointer text-sm"
                >
                  <i className="ri-download-2-line"></i>
                  Download Payslip
                </button>

                {/* Dispute/flag section */}
                {existingDispute ? (
                  <div className={`rounded-xl px-4 py-3 border ${
                    existingDispute.status === 'resolved'
                      ? 'bg-emerald-50 border-emerald-100'
                      : 'bg-rose-50 border-rose-100'
                  }`}>
                    <div className="flex items-center gap-2 mb-1">
                      <i className={`ri-flag-fill text-sm ${existingDispute.status === 'resolved' ? 'text-emerald-500' : 'text-rose-500'}`}></i>
                      <p className={`text-xs font-semibold ${existingDispute.status === 'resolved' ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {existingDispute.status === 'resolved' ? 'Dispute resolved' : 'Payslip flagged — HR will review'}
                      </p>
                    </div>
                    <p className="text-xs text-gray-500 ml-5">{existingDispute.reason}</p>
                    {existingDispute.admin_notes && (
                      <p className="text-xs text-emerald-700 ml-5 mt-1"><strong>HR: </strong>{existingDispute.admin_notes}</p>
                    )}
                  </div>
                ) : existingPayout && (
                  <button
                    onClick={() => { setDisputeReason(''); setDisputeModal(true); }}
                    className="w-full flex items-center justify-center gap-2 border border-rose-100 text-rose-400 hover:bg-rose-50 font-medium py-2 rounded-xl transition-colors cursor-pointer text-xs"
                  >
                    <i className="ri-flag-line"></i>
                    Flag an Issue with this Payslip
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {existingPayout?.status === 'pending' && existingPayout?.hr_note && (
                  <div className="flex items-start gap-2 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2.5">
                    <i className="ri-arrow-go-back-line text-amber-500 text-sm mt-0.5"></i>
                    <p className="text-xs text-amber-800"><strong>Sent back by HR:</strong> {existingPayout.hr_note}</p>
                  </div>
                )}
                <button
                  onClick={handleSubmit}
                  disabled={submitting || !canSubmitPeriod}
                  className="w-full flex items-center justify-center gap-2 bg-[#FF6B35] hover:bg-[#e55a27] disabled:opacity-40 text-white font-medium py-3 rounded-xl transition-colors cursor-pointer"
                >
                  {submitting ? <i className="ri-loader-4-line animate-spin"></i> : <i className="ri-send-plane-line"></i>}
                  {submitting ? 'Submitting...' : 'Submit for Payment'}
                </button>
                {!canSubmitPeriod && (
                  <p className="text-xs text-center text-gray-400">
                    {isSelectedPeriodClosed ? 'This payroll period has been closed.' : `Available on ${activePeriod.end} (cutoff day)`}
                  </p>
                )}
                {canSubmitPeriod && (
                  <p className="text-xs text-center text-gray-400">Make sure all your hours are logged before submitting.</p>
                )}
                <button
                  onClick={handleDownload}
                  className="w-full flex items-center justify-center gap-2 border border-gray-200 text-gray-600 hover:bg-gray-50 font-medium py-2.5 rounded-xl transition-colors cursor-pointer text-sm"
                >
                  <i className="ri-download-2-line"></i>
                  Download Payslip
                </button>
                <p className="text-xs text-center text-gray-400">
                  Submit by the 15th or last day of the month. Payment is sent the first business day after.
                </p>
              </div>
            )}
          </>
        )}
          </>
        )}
      </div>
      {/* Dispute modal */}
      {disputeModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-3 sm:p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-4">
          <div className="bg-white rounded-2xl w-full max-w-sm">
            <div className="flex items-center justify-between p-5 border-b border-gray-100">
              <div>
                <h2 className="font-semibold text-[#111827]">Flag a Payslip Issue</h2>
                <p className="text-xs text-gray-400 mt-0.5">{activePeriod.label}</p>
              </div>
              <button onClick={() => setDisputeModal(false)} className="text-gray-400 hover:text-gray-600 cursor-pointer w-7 h-7 flex items-center justify-center">
                <i className="ri-close-line text-lg"></i>
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-gray-500">Describe the issue — e.g. wrong hours, incorrect rate, missing overtime.</p>
              <textarea
                value={disputeReason}
                onChange={(e) => setDisputeReason(e.target.value)}
                rows={4}
                placeholder="e.g. My hours show 20h but I worked 32h this period..."
                maxLength={500}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF6B35]/30 focus:border-[#FF6B35] resize-none"
              />
              <div className="flex gap-2">
                <button onClick={() => setDisputeModal(false)}
                  className="flex-1 py-2.5 text-sm border border-gray-200 text-gray-600 rounded-lg hover:bg-gray-50 cursor-pointer">
                  Cancel
                </button>
                <button onClick={submitDispute} disabled={disputeSaving || !disputeReason.trim()}
                  className="flex-1 py-2.5 text-sm bg-rose-500 text-white rounded-lg hover:bg-rose-600 disabled:opacity-40 cursor-pointer transition-colors">
                  {disputeSaving ? 'Submitting...' : 'Submit Flag'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </ContractorLayout>
  );
}
