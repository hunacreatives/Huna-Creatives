import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getCaller, requireServiceRole, authErrorResponse } from '../_shared/requireCaller.ts';
import { notifyStaff, staffEmails } from '../_shared/staff.ts';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!;
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN')!;
const FROM = 'Sentro OS <noreply@hunacreatives.com>';
const CORS = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function slackDm(userId: string, text: string, blocks?: object[]) {
  if (!SLACK_BOT_TOKEN) return;
  const opened = await fetch('https://slack.com/api/conversations.open', {
    method: 'POST',
    headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ users: userId }),
  });
  const openedJson = await opened.json();
  const channel = openedJson.ok ? openedJson.channel?.id : userId;
  await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, text, unfurl_links: false, unfurl_media: false, ...(blocks ? { blocks } : {}) }),
  });
}

function actionBlocks(text: string, buttonLabel: string, buttonUrl: string): object[] {
  return [
    { type: 'section', text: { type: 'mrkdwn', text } },
    { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: buttonLabel, emoji: true }, url: buttonUrl, style: 'primary' }] },
  ];
}


const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);




async function sendEmail(to: string[], subject: string, html: string) {
  if (to.length === 0) return;
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, reply_to: 'contact@hunacreatives.com', to, subject, html }),
  });
}

function baseTemplate(title: string, body: string) {
  return `<!DOCTYPE html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f9fafb;padding:32px;margin:0">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb">
  <div style="background:#111827;padding:20px 24px;display:flex;align-items:center;gap:12px">
    <div style="width:28px;height:28px;background:#FF6B35;border-radius:6px;display:flex;align-items:center;justify-content:center">
      <span style="color:#fff;font-weight:900;font-size:12px">S</span>
    </div>
    <span style="color:#fff;font-weight:700;font-size:14px;letter-spacing:0.05em">SENTRO <span style="color:#FF6B35">OS</span></span>
  </div>
  <div style="padding:24px">
    <h2 style="margin:0 0 12px;font-size:16px;color:#111827">${title}</h2>
    ${body}
  </div>
  <div style="padding:16px 24px;border-top:1px solid #f3f4f6;font-size:11px;color:#9ca3af">
    Sentro OS · Huna Creatives · <a href="https://hunacreatives.com/hub" style="color:#FF6B35;text-decoration:none">Open Hub</a>
  </div>
</div></body></html>`;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const { type, data: rawData } = await req.json();
    const json = (body: unknown, status: number) =>
      new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

    // Who may send what. Employees file leave/requests; HR forwards leave;
    // daily jobs (service role) send overdue invoices and contract expiry.
    // Names come from the signed-in account, never from the request body.
    const EMPLOYEE_TYPES = ['time_off_submitted', 'request_submitted'];
    const ADMIN_TYPES = ['time_off_forwarded'];
    const SERVICE_TYPES = ['invoice_overdue', 'contract_expiring'];
    let isService = false;
    try { requireServiceRole(req); isService = true; } catch { /* a person */ }
    const data: Record<string, any> = { ...(rawData ?? {}) };
    let actorId: string | null = null;  // left out of the alert (no notifying yourself)
    if (!isService) {
      let caller;
      try { caller = await getCaller(req, supabase); }
      catch (e) { const r = authErrorResponse(e, CORS); if (r) return r; throw e; }
      actorId = caller.id;
      const isAdmin = ['owner', 'admin', 'hr'].includes(caller.role);
      if (SERVICE_TYPES.includes(type) || (ADMIN_TYPES.includes(type) && !isAdmin) || ![...EMPLOYEE_TYPES, ...ADMIN_TYPES].includes(type)) {
        return json({ error: 'Not allowed' }, 403);
      }
      const { data: me } = await supabase.from('hub_users').select('full_name').eq('id', caller.id).maybeSingle();
      if (EMPLOYEE_TYPES.includes(type)) data.contractor_name = me?.full_name ?? 'An employee';
      if (type === 'time_off_forwarded') data.forwarded_by = me?.full_name ?? 'HR';
    }
    // Everything below goes into email HTML / Slack / push: escape text fields.
    for (const k of Object.keys(data)) {
      if (typeof data[k] === 'string') data[k] = data[k].replace(/[&<>"]/g, (c: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);
    }
    const admins = await staffEmails(supabase, ['owner', 'admin'], actorId);

    if (type === 'time_off_submitted') {
      const { contractor_name, leave_type, start_date, end_date, days, reason } = data;
      await sendEmail(
        admins,
        `Leave Request: ${contractor_name}`,
        baseTemplate(
          'New Leave Request',
          `<p style="color:#4b5563;font-size:14px;margin:0 0 16px"><strong>${contractor_name}</strong> submitted a ${leave_type} leave request.</p>
          <div style="background:#f9fafb;border-radius:8px;padding:14px;margin-bottom:16px">
            <div style="display:flex;justify-content:space-between;margin-bottom:8px"><span style="color:#6b7280;font-size:13px">Dates</span><span style="font-size:13px;font-weight:600;color:#111827">${start_date}${start_date !== end_date ? ` – ${end_date}` : ''}</span></div>
            <div style="display:flex;justify-content:space-between"><span style="color:#6b7280;font-size:13px">Duration</span><span style="font-size:13px;font-weight:600;color:#111827">${days} day${days !== 1 ? 's' : ''}</span></div>
            ${reason ? `<p style="margin:10px 0 0;font-size:13px;color:#6b7280">${reason}</p>` : ''}
          </div>
          <a href="https://hunacreatives.com/hub/admin/timeoff" style="display:inline-block;background:#FF6B35;color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;text-decoration:none">Review Request →</a>`
        )
      );
      const daysText = days ? ` (${days} day${days !== 1 ? 's' : ''})` : '';
      await notifyStaff(supabase, { roles: ['owner', 'admin'], excludeId: actorId, title: 'Leave request', body: `${contractor_name} is requesting ${leave_type} from ${start_date} to ${end_date}.`, url: '/hub/admin/requests?tab=timeoff', slackText: `📅 Leave request — ${contractor_name}`, slackBlocks: actionBlocks(`📅 *Leave request*\n*${contractor_name}* is requesting ${leave_type} from ${start_date} to ${end_date}${daysText}.${reason ? `\n> _${reason}_` : ''}`, 'Review request →', 'https://www.hunacreatives.com/hub/admin/requests?tab=timeoff') });
    }

    if (type === 'time_off_forwarded') {
      // HR forwarded a leave request for the owner's decision. Owner only; the
      // owner's bell also lists forwarded requests.
      const { contractor_name, leave_type, start_date, end_date, forwarded_by } = data;
      const range = start_date === end_date ? start_date : `${start_date} to ${end_date}`;
      await notifyStaff(supabase, {
        roles: ['owner'], excludeId: actorId,
        title: 'Leave needs your decision',
        body: `${forwarded_by ?? 'HR'} forwarded ${contractor_name}'s ${leave_type} request (${range}).`,
        url: '/hub/admin/requests?tab=timeoff',
      });
    }

    if (type === 'request_submitted') {
      const { contractor_name, request_type, title } = data;
      await sendEmail(
        admins,
        `New Request: ${title}`,
        baseTemplate(
          'New Request Submitted',
          `<p style="color:#4b5563;font-size:14px;margin:0 0 16px"><strong>${contractor_name}</strong> submitted a new <strong>${request_type}</strong> request.</p>
          <div style="background:#f9fafb;border-radius:8px;padding:14px;margin-bottom:16px">
            <p style="margin:0;font-size:13px;color:#111827;font-weight:600">${title}</p>
          </div>
          <a href="https://hunacreatives.com/hub/admin/requests" style="display:inline-block;background:#FF6B35;color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;text-decoration:none">Review Request →</a>`
        )
      );
      await notifyStaff(supabase, { roles: ['owner', 'admin'], excludeId: actorId, title: 'New request submitted', body: `${contractor_name} submitted a new ${request_type} request: ${title}`, url: '/hub/admin/requests' });
    }

    if (type === 'invoice_overdue') {
      const { invoices } = data as { invoices: { invoice_number: string; client_name: string; project_name: string; days_overdue: number; balance: number }[] };
      if (invoices.length === 0) return new Response(JSON.stringify({ skipped: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } });
      const rows = invoices.map(inv =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;font-size:13px">#${inv.invoice_number}</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;font-size:13px">${inv.client_name}</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;font-size:13px;color:#ef4444;font-weight:600">${inv.days_overdue}d overdue</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;font-size:13px;font-weight:600">₱${inv.balance.toLocaleString()}</td></tr>`
      ).join('');
      // Client money is owner-only (invoice log is an owner page): email + push the owner, one digest.
      await sendEmail(
        await staffEmails(supabase, ['owner']),
        `${invoices.length} overdue invoice${invoices.length > 1 ? 's' : ''}`,
        baseTemplate(
          `${invoices.length} Overdue Invoice${invoices.length > 1 ? 's' : ''}`,
          `<table style="width:100%;border-collapse:collapse;margin-bottom:16px"><thead><tr style="background:#f9fafb"><th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600">Invoice</th><th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600">Client</th><th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600">Overdue</th><th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600">Balance</th></tr></thead><tbody>${rows}</tbody></table>
          <a href="https://hunacreatives.com/hub/admin/invoice-log" style="display:inline-block;background:#FF6B35;color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;text-decoration:none">View Invoice Log →</a>`
        )
      );
      await notifyStaff(supabase, { roles: ['owner'], title: 'Overdue invoices', body: invoices.length === 1 ? `#${invoices[0].invoice_number} · ${invoices[0].client_name} is ${invoices[0].days_overdue} days past due.` : `${invoices.length} invoices are past due. Review needed.`, url: '/hub/admin/invoice-log' });
    }

    if (type === 'contract_expiring') {
      const { contractors } = data as { contractors: { full_name: string; contract_expiry_date: string; days_until: number }[] };
      if (contractors.length === 0) return new Response(JSON.stringify({ skipped: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } });
      const rows = contractors.map(c =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;font-size:13px">${c.full_name}</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;font-size:13px">${c.contract_expiry_date}</td><td style="padding:8px 12px;border-bottom:1px solid #f3f4f6;font-size:13px;color:${c.days_until <= 7 ? '#ef4444' : '#f59e0b'};font-weight:600">${c.days_until === 0 ? 'Today' : `In ${c.days_until} day${c.days_until !== 1 ? 's' : ''}`}</td></tr>`
      ).join('');
      await sendEmail(
        admins,
        `${contractors.length} contract${contractors.length > 1 ? 's' : ''} expiring soon`,
        baseTemplate(
          'Contracts Expiring Soon',
          `<table style="width:100%;border-collapse:collapse;margin-bottom:16px"><thead><tr style="background:#f9fafb"><th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600">Contractor</th><th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600">Expiry</th><th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600">Status</th></tr></thead><tbody>${rows}</tbody></table>
          <a href="https://hunacreatives.com/hub/admin/contractors" style="display:inline-block;background:#FF6B35;color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;text-decoration:none">View Contractors →</a>`
        )
      );
      // One digest (it used to send one Slack DM per expiring contract).
      await notifyStaff(supabase, {
        roles: ['owner', 'admin'],
        title: 'Contracts expiring soon',
        body: contractors.map(c => `${c.full_name} (${c.days_until === 0 ? 'today' : `${c.days_until}d`})`).join(', '),
        url: '/hub/admin/contractors',
        slackText: `📋 Contracts expiring soon: ${contractors.map(c => `${c.full_name} in ${c.days_until} days`).join('; ')}`,
      });
    }

    return new Response(JSON.stringify({ sent: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
});
