// Daily (pg_cron, service role): find unpaid invoices past their due date and
// alert the owner through notify-admin `invoice_overdue` (email + push, owner only).
//
// Same rules as the owner dashboard's Outstanding Invoices card: newest row per
// invoice + project wins, unsettled with a balance, due date from the newest
// payment link. Payment-reminder rows (REMIND-*) are copies, so they're skipped.
//
// To avoid a daily nag, an invoice is only included on days 3, 7, 14 and 30
// past due, then every 30 days after that.
import { adminClient, requireServiceRole, authErrorResponse } from '../_shared/requireCaller.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

const MILESTONES = new Set([3, 7, 14, 30]);
const isMilestone = (days: number) => MILESTONES.has(days) || (days > 30 && days % 30 === 0);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try { requireServiceRole(req); }
  catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }

  try {
    const db = adminClient();
    const [{ data: invoices, error: invErr }, { data: links, error: linkErr }] = await Promise.all([
      db.from('hub_invoice_log')
        .select('id, invoice_number, client_name, project_name, project_id, balance, settled, source')
        .order('id', { ascending: false }),
      db.from('hub_invoice_payment_links')
        .select('invoice_number, project_id, due_date')
        .order('created_at', { ascending: false }),
    ]);
    if (invErr || linkErr) throw new Error(invErr?.message ?? linkErr?.message);

    const dueByKey: Record<string, string | null> = {};
    for (const l of links ?? []) {
      const key = `${l.invoice_number}__${l.project_id}`;
      if (!(key in dueByKey)) dueByKey[key] = l.due_date ?? null;
    }

    // Today in Manila, as a UTC-midnight timestamp for whole-day math.
    const phToday = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
    const todayMs = Date.UTC(phToday.getFullYear(), phToday.getMonth(), phToday.getDate());

    const seen = new Set<string>();
    const overdue: { invoice_number: string; client_name: string; project_name: string; days_overdue: number; balance: number }[] = [];
    for (const inv of invoices ?? []) {
      const key = `${inv.invoice_number}__${inv.project_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (inv.source === 'payment_reminder' || String(inv.invoice_number).startsWith('REMIND-')) continue;
      if (inv.settled || !(Number(inv.balance) > 0)) continue;
      const due = dueByKey[key];
      if (!due) continue;
      const [y, m, d] = due.split('-').map(Number);
      const days = Math.floor((todayMs - Date.UTC(y, m - 1, d)) / 86400000);
      if (days > 0 && isMilestone(days)) {
        overdue.push({
          invoice_number: String(inv.invoice_number),
          client_name: inv.client_name ?? '',
          project_name: inv.project_name ?? '',
          days_overdue: days,
          balance: Number(inv.balance),
        });
      }
    }

    if (overdue.length) {
      await fetch(`${SUPABASE_URL}/functions/v1/notify-admin`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'invoice_overdue', data: { invoices: overdue } }),
      });
    }

    return new Response(JSON.stringify({ ok: true, alerted: overdue.length }), { headers: cors });
  } catch (err) {
    console.error('check-overdue-invoices', err);
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
