import { requireServiceRole, authErrorResponse } from '../_shared/requireCaller.ts';
import { payslipReminderEmail } from './email.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const HUB_URL = 'https://www.hunacreatives.com/hub/admin/attendance';
const PAYOUTS_URL = 'https://www.hunacreatives.com/hub/contractor/payouts';
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN');
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

async function dbQuery<T = unknown>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/exec_sql`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sql, params }),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<T[]>;
}

async function dbSelect<T = Record<string, unknown>>(
  table: string,
  select: string,
  filters: Record<string, unknown> = {},
): Promise<T[]> {
  const params = new URLSearchParams({ select });
  for (const [k, v] of Object.entries(filters)) {
    params.set(k, `eq.${v}`);
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${params}`, {
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
    },
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<T[]>;
}

async function dbSelectWithFilter<T = Record<string, unknown>>(
  table: string,
  select: string,
  query: string,
): Promise<T[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=${select}&${query}`, {
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
    },
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<T[]>;
}

async function dbInsert(table: string, row: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) {
    const text = await res.text();
    console.error('dbInsert error', text);
  }
}

async function sendPush(user_id: string, title: string, body: string) {
  try {
    await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id, title, body, url: HUB_URL }),
    });
  } catch {}
}

// ── Payslip reminder on the last shift of a pay period ──────────────────────
// When a contractor logs off on the last working day of a pay period (the
// 15th, or the last working day of the month; a cutoff on a weekend moves to
// the Friday before, same rule as slack-payroll-reminder), DM them on Slack to
// submit their payslip, and email them too. Only role 'contractor' gets it: Angela and Abigail
// (admins) and the owner don't submit payslips. Skipped if they've already
// submitted for that period, or were already reminded.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad2 = (n: number) => String(n).padStart(2, '0');

function workingDayOnOrBefore(year: number, month1: number, day: number): number {
  const d = new Date(Date.UTC(year, month1 - 1, day));
  const dow = d.getUTCDay();
  if (dow === 6) d.setUTCDate(d.getUTCDate() - 1);
  if (dow === 0) d.setUTCDate(d.getUTCDate() - 2);
  return d.getUTCDate();
}

/** The pay period a shift date belongs to, and whether it's that period's last shift. */
function payPeriodForShift(shiftDate: string) {
  const [year, month1, day] = shiftDate.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month1, 0)).getUTCDate();
  const firstHalf = day <= 15;
  const calendarEnd = firstHalf ? 15 : lastDay;
  const lastShiftDay = workingDayOnOrBefore(year, month1, calendarEnd);
  // Matches the hub's payouts page (getPeriods): Submit opens on the 15th, or
  // on the last working day of the month.
  const submitOpensDay = firstHalf ? 15 : lastShiftDay;
  const ym = `${year}-${pad2(month1)}`;
  return {
    isLastShift: day === lastShiftDay,
    start: `${ym}-${firstHalf ? '01' : '16'}`,
    submitOpens: `${ym}-${pad2(submitOpensDay)}`,
    label: `${MONTHS[month1 - 1]} ${firstHalf ? '1–15' : `16–${lastDay}`}, ${year}`,
  };
}

async function slackDm(slackId: string, text: string, blocks: unknown[]) {
  if (!SLACK_BOT_TOKEN) throw new Error('SLACK_BOT_TOKEN not configured');
  const headers = { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' };
  const opened = await fetch('https://slack.com/api/conversations.open', {
    method: 'POST', headers, body: JSON.stringify({ users: slackId }),
  }).then((r) => r.json());
  const channel = opened?.ok ? opened.channel?.id : slackId;
  const sent = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST', headers,
    body: JSON.stringify({ channel, text, blocks, unfurl_links: false, unfurl_media: false }),
  }).then((r) => r.json());
  if (!sent?.ok) throw new Error(`Slack chat.postMessage failed: ${sent?.error ?? 'unknown'}`);
}

async function sendReminderEmail(to: string, firstName: string, periodLabel: string, opensOn?: string) {
  if (!RESEND_API_KEY) throw new Error('RESEND_API_KEY not configured');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'Huna Creatives Payroll <payroll@hunacreatives.com>',
      // Only contact@ is a real mailbox; replies to the sender address would bounce.
      reply_to: 'contact@hunacreatives.com',
      to: [to],
      subject: `Submit your payslip for ${periodLabel}`,
      html: payslipReminderEmail({ firstName, periodLabel, opensOn }),
    }),
  });
  if (!res.ok) throw new Error(`Resend failed: ${res.status} ${await res.text()}`);
}

async function maybeRemindPayslip(record: { user_id: string; date?: string }): Promise<string> {
  if (!record.date) return 'no shift date';
  const period = payPeriodForShift(record.date);
  if (!period.isLastShift) return 'not the last shift';

  const users = await dbSelect<{ full_name: string; role: string; status: string; slack_id: string | null; email: string | null }>(
    'hub_users', 'full_name,role,status,slack_id,email', { id: record.user_id },
  );
  const user = users[0];
  if (!user || user.role !== 'contractor' || user.status !== 'active') return 'not a contractor';
  if (!user.slack_id && !user.email) return 'no slack id or email';

  const payouts = await dbSelectWithFilter<{ status: string | null; submitted_at: string | null }>(
    'hub_payouts', 'status,submitted_at',
    `contractor_id=eq.${record.user_id}&cutoff_start=eq.${period.start}`,
  );
  const done = payouts.some((p) => p.submitted_at || ['submitted', 'hr_approved', 'approved', 'paid'].includes(p.status ?? ''));
  if (done) return 'already submitted';

  const title = `Submit your payslip for ${period.label}`;
  const already = await dbSelectWithFilter<{ id: string }>(
    'hub_notifications', 'id',
    `user_id=eq.${record.user_id}&type=eq.payslip_reminder&title=eq.${encodeURIComponent(title)}`,
  );
  if (already.length > 0) return 'already reminded';

  const firstName = (user.full_name || '').split(' ')[0] || 'there';
  const todayPH = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const opensOn = todayPH < period.submitOpens
    ? `${MONTHS[Number(period.submitOpens.slice(5, 7)) - 1]} ${Number(period.submitOpens.slice(8))}`
    : undefined;
  const opensLater = opensOn ? ` The Submit button opens on ${opensOn}.` : '';
  const text = `Hi ${firstName}, that was your last shift for the ${period.label} pay period. Please submit your payslip in Sentro so it goes into this payroll.${opensLater}`;

  // Record first so a retry can't DM twice; it also shows in their hub bell.
  await dbInsert('hub_notifications', {
    user_id: record.user_id,
    type: 'payslip_reminder',
    title,
    body: 'Your last shift for this pay period is done. Submit your payslip in Payouts.',
    link: '/hub/contractor/payouts',
    read: false,
  });
  // Slack and email go out independently, so one failing doesn't stop the other.
  const results = await Promise.allSettled([
    user.slack_id
      ? slackDm(user.slack_id, text, [
        { type: 'section', text: { type: 'mrkdwn', text } },
        { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Submit payslip', emoji: true }, url: PAYOUTS_URL, style: 'primary' }] },
      ])
      : Promise.resolve(),
    user.email ? sendReminderEmail(user.email, firstName, period.label, opensOn) : Promise.resolve(),
  ]);
  for (const r of results) if (r.status === 'rejected') console.error('payslip reminder send failed:', r.reason);
  return 'reminded';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  // Called only by the attendance-push database trigger (service-role key).
  // It now sends Slack DMs, so the public anon key must not reach it.
  try { requireServiceRole(req); }
  catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }

  try {
    const payload = await req.json();

    const record = payload.record;
    const oldRecord = payload.old_record;
    const eventType = payload.type; // INSERT or UPDATE

    if (!record?.user_id) return new Response('no user_id', { headers: cors });

    // Get contractor name
    const users = await dbSelect<{ full_name: string }>('hub_users', 'full_name', { id: record.user_id });
    const name = users[0]?.full_name ?? 'Someone';
    const firstName = name.split(' ')[0];

    let title: string;
    let body: string;
    // Use the actual punch timestamp from the record (not the time this function runs)
    const eventTime = record.created_at ?? record.last_on ?? new Date().toISOString();

    if (eventType === 'INSERT') {
      title = `${firstName} clocked in`;
      body = 'Now in the office';
    } else if (eventType === 'UPDATE' && record.last_off && !oldRecord?.last_off) {
      const hours = record.hours_raw ? parseFloat(record.hours_raw).toFixed(1) : '?';
      title = `${firstName} clocked out`;
      body = `Logged ${hours}h today`;
      try {
        console.log('payslip reminder:', await maybeRemindPayslip(record));
      } catch (err) {
        console.error('payslip reminder failed (non-fatal):', err);
      }
    } else {
      return new Response('no push needed', { headers: cors });
    }

    // Get all owners and admins (excluding the contractor who clocked in/out)
    const admins = await dbSelectWithFilter<{ id: string }>(
      'hub_users',
      'id',
      `status=eq.active&role=in.(owner,admin)&id=neq.${record.user_id}`,
    );

    // Send push + insert hub_notification for each admin (deduplicated: skip if same event already inserted within 5 min)
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    await Promise.all(
      (admins ?? []).map(async (a) => {
        const existing = await dbSelectWithFilter<{ id: string }>(
          'hub_notifications',
          'id',
          `user_id=eq.${a.id}&type=eq.attendance&created_at=gte.${encodeURIComponent(fiveMinAgo)}&title=like.${encodeURIComponent(`*${firstName}*`)}`,
        );
        if (existing.length > 0) return; // already notified for this event
        await sendPush(a.id, title, body);
        await dbInsert('hub_notifications', {
          user_id: a.id,
          type: 'attendance',
          title,
          body,
          link: HUB_URL,
          read: false,
          created_at: eventTime,
        });
      }),
    );

    return new Response(JSON.stringify({ sent: (admins ?? []).length }), { headers: cors });
  } catch (e) {
    console.error('notify-attendance error', e);
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: cors });
  }
});
