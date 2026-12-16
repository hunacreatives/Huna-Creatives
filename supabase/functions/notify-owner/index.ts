import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { requireAdmin, adminClient, authErrorResponse } from '../_shared/requireCaller.ts';
import { staffEmails } from '../_shared/staff.ts';
import { hasPush } from '../_shared/push.ts';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN')!;
const FROM_EMAIL = 'payroll@hunacreatives.com';
const PAYROLL_URL = 'https://www.hunacreatives.com/hub/admin/payroll';

async function sendPush(user_id: string, title: string, body: string, url?: string) {
  try {
    await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id, title, body, url }),
    });
  } catch (err) {
    console.error('sendPush failed:', err);
  }
}

async function slackDm(userId: string, text: string) {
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
    body: JSON.stringify({ channel, text , unfurl_links: false, unfurl_media: false }),
  });
}

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

async function sendNotification(batch_id: string, type: 'fund_request' | 'fund_approved', callerId: string) {
  console.log('sendNotification started for batch:', batch_id, 'type:', type);
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  const { data: batch, error } = await supabase
    .from('hub_payroll_batches')
    .select('*')
    .eq('id', batch_id)
    .single();

  if (error || !batch) { console.error('batch not found:', error); return; }

  const total = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(batch.total_amount);
  const payrollUrl = PAYROLL_URL;

  let to: string[];
  let subject: string;
  let heading: string;
  let subheading: string;
  let bodyText: string;
  let ctaLabel: string;

  if (type === 'fund_request') {
    let requestedBy = 'HR Admin';
    if (batch.requested_by) {
      const { data: u } = await supabase.from('hub_users').select('full_name').eq('id', batch.requested_by).single();
      if (u?.full_name) requestedBy = u.full_name;
    }
    to = await staffEmails(supabase, ['owner'], callerId);
    subject = `Action Required: Fund Transfer ${batch.period_label} — ${total}`;
    heading = 'Fund Transfer Request';
    subheading = 'Your approval is needed';
    bodyText = `<strong>${requestedBy}</strong> has submitted a fund transfer request for payroll period <strong>${batch.period_label}</strong> and is awaiting your approval.`;
    ctaLabel = 'Review &amp; Approve →';
  } else {
    let approvedBy = 'Owner';
    if (batch.approved_by) {
      const { data: u } = await supabase.from('hub_users').select('full_name').eq('id', batch.approved_by).single();
      if (u?.full_name) approvedBy = u.full_name;
    }
    to = await staffEmails(supabase, ['admin'], callerId, { money: true }); // HR only
    subject = `Funds Approved — ${batch.period_label} | ${total}`;
    heading = 'Fund Transfer Approved';
    subheading = 'Proceed with employee payments';
    bodyText = `<strong>${approvedBy}</strong> has approved the fund transfer for payroll period <strong>${batch.period_label}</strong>. You can now proceed to mark contractors as paid.`;
    ctaLabel = 'Go to Payroll →';
  }

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:520px;margin:32px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">

    <div style="background:#111827;padding:24px 32px;">
      <p style="color:#FF6B35;font-size:10px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;margin:0 0 6px;">Huna Creatives</p>
      <h1 style="color:#fff;font-size:22px;font-weight:800;margin:0;">${heading}</h1>
      <p style="color:#6b7280;font-size:13px;margin:6px 0 0;">${subheading}</p>
    </div>

    <div style="padding:28px 32px;">
      <p style="font-size:14px;color:#374151;margin:0 0 20px;">${bodyText}</p>

      <table style="width:100%;border-collapse:collapse;background:#f9fafb;border-radius:10px;overflow:hidden;">
        <tr>
          <td style="padding:14px 16px;border-bottom:1px solid #f3f4f6;">
            <p style="margin:0;font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em;">Pay Period</p>
            <p style="margin:4px 0 0;font-size:14px;font-weight:600;color:#111827;">${batch.period_label}</p>
          </td>
        </tr>
        <tr>
          <td style="padding:14px 16px;border-bottom:1px solid #f3f4f6;">
            <p style="margin:0;font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em;">Contractors</p>
            <p style="margin:4px 0 0;font-size:14px;font-weight:600;color:#111827;">${batch.contractor_count} contractor${batch.contractor_count !== 1 ? 's' : ''}</p>
          </td>
        </tr>
        <tr>
          <td style="padding:14px 16px;">
            <p style="margin:0;font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.06em;">Total Amount</p>
            <p style="margin:4px 0 0;font-size:22px;font-weight:800;color:#FF6B35;">${total}</p>
          </td>
        </tr>
      </table>

      <div style="margin-top:24px;text-align:center;">
        <a href="${payrollUrl}" style="display:inline-block;background:#111827;color:#fff;font-size:14px;font-weight:600;padding:12px 28px;border-radius:10px;text-decoration:none;">${ctaLabel}</a>
      </div>
    </div>

    <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #f3f4f6;">
      <p style="font-size:11px;color:#d1d5db;margin:0;text-align:center;">© ${new Date().getFullYear()} Huna Creatives · payroll@hunacreatives.com</p>
    </div>

  </div>
</body>
</html>`;

  if (to.length) {
    console.log('Sending', type, 'notification to:', to);
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `Huna Creatives Payroll <${FROM_EMAIL}>`, reply_to: 'contact@hunacreatives.com', to, subject, html }),
    });
    const result = await res.json();
    if (!res.ok) console.error('Resend error:', JSON.stringify(result));
    else console.log('Notification sent:', result.id);
  }

  // Slack DM to owner for fund_request
  if (type === 'fund_request' && SLACK_BOT_TOKEN) {
    try {
      const { data: owners } = await supabase.from('hub_users').select('id, slack_id').eq('role', 'owner').eq('status', 'active');
      for (const owner of owners ?? []) {
      if (owner.id === callerId) continue;
      if (owner?.slack_id && !(await hasPush(owner.id))) {
        const totalFmt = '₱' + (batch.total_amount as number).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const contractorCount = batch.contractor_count;
        await slackDm(
          owner.slack_id,
          `💰 *Fund transfer needed*\nHR has approved payroll for *${contractorCount} employee${contractorCount !== 1 ? 's' : ''} · ${totalFmt}* (${batch.period_label}).\nReview and confirm the transfer when ready.\n<${PAYROLL_URL}|Open Payroll →>`,
        );
      }
      await sendPush(owner.id, 'Fund Transfer Needed', `HR has approved payroll for ${batch.period_label} (${total}). Review and confirm the transfer.`, PAYROLL_URL);
      }
    } catch (_) { /* non-fatal */ }
  }

  if (type === 'fund_approved') {
    try {
      const { data: admins } = await supabase.from('hub_users').select('id').in('role', ['admin', 'hr']).eq('status', 'active');
      for (const admin of admins ?? []) {
        if (admin.id === callerId) continue;
        await sendPush(admin.id, 'Funds Approved', `The fund transfer for ${batch.period_label} (${total}) has been approved. Proceed with employee payments.`, PAYROLL_URL);
      }
    } catch (_) { /* non-fatal */ }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  // Admin-only: called from hub admin pages with the signed-in admin's session.
  let caller;
  try { caller = await requireAdmin(req, adminClient()); }
  catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }

  try {
    const body = await req.json();
    const { batch_id, type } = body;

    // A transfer was cancelled (the batch row is already gone, so the details
    // come with the request). Tell the other side: owners if HR cancelled,
    // admins if the owner cancelled an approved one.
    if (type === 'fund_cancelled') {
      const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
      const { data: me } = await supabase.from('hub_users').select('full_name').eq('id', caller.id).maybeSingle();
      const total = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(body.total_amount) || 0);
      const reason = String(body.reason ?? '').slice(0, 200);
      const msg = `${me?.full_name ?? 'Someone'} cancelled the ${total} transfer for ${String(body.period_label ?? '').slice(0, 60)}${reason ? `: ${reason}` : '.'}`;
      const roles = caller.role === 'owner' ? ['admin', 'hr'] : ['owner'];
      const { data: people } = await supabase.from('hub_users').select('id').in('role', roles).eq('status', 'active');
      await Promise.all((people ?? []).filter((p: any) => p.id !== caller.id)
        .map((p: any) => sendPush(p.id, 'Fund transfer cancelled', msg, PAYROLL_URL)));
      return new Response(JSON.stringify({ ok: true }), { headers: cors });
    }

    if (!batch_id) return new Response(JSON.stringify({ error: 'batch_id required' }), { status: 400, headers: cors });

    const notifType = type === 'fund_approved' ? 'fund_approved' : 'fund_request';
    // The owner requesting a transfer themselves doesn't need to be asked to approve it.
    if (notifType === 'fund_request' && caller.role === 'owner') {
      return new Response(JSON.stringify({ ok: true, skipped: 'requested by owner' }), { headers: cors });
    }
    const callerId = caller.id;
    // @ts-ignore
    EdgeRuntime.waitUntil((async () => {
      try {
        await sendNotification(String(batch_id), notifType, callerId);
      } catch (error) {
        console.error('notify-owner background task failed', { batch_id, type: notifType, error });
      }
    })());

    return new Response(JSON.stringify({ ok: true, queued: true }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
