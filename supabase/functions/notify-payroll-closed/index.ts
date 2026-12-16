import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { requireAdmin, adminClient, authErrorResponse } from '../_shared/requireCaller.ts';
import { hasPush } from '../_shared/push.ts';
import { isMoneyRecipient } from '../_shared/staff.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN')!;

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

async function slackPost(path: string, body: unknown) {
  const res = await fetch(`https://slack.com/api/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const json = await res.json();
  if (!res.ok || !json.ok) {
    console.error(`Slack API failed: ${path}`, { status: res.status, body, response: json });
    throw new Error(`Slack API failed: ${path} - ${json.error ?? res.status}`);
  }

  return json;
}

async function slackDm(userId: string, text: string) {
  const opened = await slackPost('conversations.open', { users: userId });
  await slackPost('chat.postMessage', {
    channel: opened.channel.id,
    text,
    unfurl_links: false,
    unfurl_media: false,
  });
}

function formatCurrency(amount: number | null | undefined) {
  return new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(amount ?? 0));
}

// Totals cover every transfer in the period (an off-cycle leaver batch used to
// make the message report only the first batch). Goes to the owners and admins
// by lookup, minus whoever closed it.
async function sendNotification(periodStart: string | null, batchId: string | null, callerId: string) {
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  let start = periodStart;
  if (!start && batchId) {
    const { data: b } = await supabase.from('hub_payroll_batches').select('period_start').eq('id', batchId).maybeSingle();
    start = b?.period_start ?? null;
  }
  if (!start) throw new Error('Payroll period not found');

  const { data: batches } = await supabase.from('hub_payroll_batches')
    .select('id, period_label, total_amount, contractor_count').eq('period_start', start);
  const ids = (batches ?? []).map((b: any) => b.id);
  const { data: paid } = ids.length
    ? await supabase.from('hub_payouts').select('contractor_id, final_payout').in('batch_id', ids).eq('status', 'paid')
    : { data: [] as any[] };
  const totalAmount = (paid ?? []).length
    ? (paid ?? []).reduce((s: number, p: any) => s + Number(p.final_payout ?? 0), 0)
    : (batches ?? []).reduce((s: number, b: any) => s + Number(b.total_amount ?? 0), 0);
  const people = (paid ?? []).length
    ? new Set((paid ?? []).map((p: any) => p.contractor_id)).size
    : (batches ?? []).reduce((s: number, b: any) => s + Number(b.contractor_count ?? 0), 0);
  const label = batches?.[0]?.period_label ?? start;

  const { data: closer } = await supabase.from('hub_users').select('full_name').eq('id', callerId).maybeSingle();
  const message =
    `Payroll closed\n` +
    `Period: ${label}\n` +
    `Total: ${formatCurrency(totalAmount)}\n` +
    `Employees: ${people}\n` +
    `Closed by: ${closer?.full_name ?? 'Payroll Admin'}`;

  const { data: recipients } = await supabase.from('hub_users')
    .select('id, role, slack_id').in('role', ['owner', 'admin', 'hr']).eq('status', 'active').neq('id', callerId);

  // Money alert: only the owner and HR.
  await Promise.allSettled((recipients ?? []).filter(isMoneyRecipient).map(async (r: any) => {
    await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: r.id, title: 'Payroll closed', body: message, url: '/hub/admin/payroll' }),
    }).catch(() => {});
    if (r.slack_id && SLACK_BOT_TOKEN && !(await hasPush(r.id))) {
      try { await slackDm(r.slack_id, message); }
      catch (error) { console.error('notify-payroll-closed: failed to DM recipient', { id: r.id, error }); }
    }
  }));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  // Admin-only: called from hub admin pages with the signed-in admin's session.
  let caller;
  try { caller = await requireAdmin(req, adminClient()); }
  catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }

  try {
    const { period_start, batch_id } = await req.json();
    if (!period_start && !batch_id) {
      return new Response(JSON.stringify({ error: 'period_start required' }), { status: 400, headers: cors });
    }
    const callerId = caller.id;
    // @ts-ignore
    EdgeRuntime.waitUntil((async () => {
      try {
        await sendNotification(period_start ? String(period_start) : null, batch_id ? String(batch_id) : null, callerId);
      } catch (error) {
        console.error('notify-payroll-closed background task failed', { period_start, batch_id, error });
      }
    })());
    return new Response(JSON.stringify({ ok: true, queued: true }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
