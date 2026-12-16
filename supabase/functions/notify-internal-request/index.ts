import { adminClient, getCaller, authErrorResponse } from '../_shared/requireCaller.ts';
import { notifyStaff, staffEmails, slackBlocks } from '../_shared/staff.ts';
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN')!;
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!;
const FROM_EMAIL = 'Sentro OS <noreply@hunacreatives.com>';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

async function slackPost(path: string, body: object) {
  const res = await fetch(`https://slack.com/api/${path}`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(path === 'chat.postMessage' ? { unfurl_links: false, unfurl_media: false, ...(body as Record<string, unknown>) } : body),
  });
  return res.json();
}

async function sendOvertimeSubmittedEmail(to: string[], contractor_name: string, detail: string, notes: string | null, url: string) {
  if (!to.length) return;
  if (!RESEND_API_KEY) return;
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM_EMAIL,
      // Only contact@ is a real mailbox; replies to the sender address would bounce.
      reply_to: 'contact@hunacreatives.com',
      to,
      subject: `Overtime Request: ${contractor_name}`,
      html: `<!DOCTYPE html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f9fafb;padding:32px;margin:0">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb">
  <div style="background:#111827;padding:20px 24px"><span style="color:#fff;font-weight:700;font-size:14px;letter-spacing:0.05em">SENTRO <span style="color:#FF6B35">OS</span></span></div>
  <div style="padding:24px">
    <h2 style="margin:0 0 12px;font-size:16px;color:#111827">⏰ New Overtime Request</h2>
    <p style="color:#4b5563;font-size:14px;margin:0 0 16px"><strong>${contractor_name}</strong> submitted an overtime request.</p>
    <div style="background:#f9fafb;border-radius:8px;padding:14px;margin-bottom:16px">
      <p style="margin:0;font-size:13px;color:#111827;font-weight:600">${detail}</p>
      ${notes ? `<p style="margin:8px 0 0;font-size:13px;color:#6b7280">${notes}</p>` : ''}
    </div>
    <a href="${url}" style="display:inline-block;background:#FF6B35;color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;text-decoration:none">Review Request →</a>
  </div>
</div></body></html>`,
    }),
  }).catch(() => {});
}


Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const body = await req.json();
    const { type } = body;

    // Employees report their own requests; payment_verified comes from the
    // owner's invoice log. The name is the signed-in account's, not the body's.
    const db = adminClient();
    let caller;
    try { caller = await getCaller(req, db); }
    catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }
    const EMPLOYEE_TYPES = ['doc_request', 'credential_request', 'contract_signed', 'overtime'];
    const ADMIN_TYPES = ['payment_verified'];
    const isAdmin = ['owner', 'admin', 'hr'].includes(caller.role);
    if (!EMPLOYEE_TYPES.includes(type) && !(ADMIN_TYPES.includes(type) && isAdmin)) {
      return new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403, headers: cors });
    }
    const esc = (v: unknown) => v == null ? v as null : String(v).slice(0, 500).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);
    const { data: me } = await db.from('hub_users').select('full_name').eq('id', caller.id).maybeSingle();
    const contractor_name = ADMIN_TYPES.includes(type) ? esc(body.contractor_name) : esc(me?.full_name ?? 'An employee');
    const detail = esc(body.detail);
    const notes = esc(body.notes);
    // type: 'doc_request' | 'credential_request'

    if (!type || !contractor_name) {
      return new Response(JSON.stringify({ error: 'Missing fields' }), { status: 200, headers: cors });
    }

    const typeMap: Record<string, { emoji: string; label: string; url: string; btnLabel: string }> = {
      doc_request:      { emoji: '📄', label: 'Document Request',         url: 'https://hunacreatives.com/hub/admin/docrequests',  btnLabel: 'View Doc Requests →' },
      credential_request: { emoji: '🔑', label: 'Credential Access Request', url: 'https://hunacreatives.com/hub/admin/credentials', btnLabel: 'View Credential Requests →' },
      contract_signed:  { emoji: '✍️',  label: 'Contract Signed',          url: 'https://hunacreatives.com/hub/admin/documents',        btnLabel: 'View Documents →' },
      overtime:         { emoji: '⏰', label: 'Overtime Request',          url: 'https://hunacreatives.com/hub/admin/requests?tab=overtime',         btnLabel: 'View Overtime →' },
      payment_verified: { emoji: '✅', label: 'Payment Verified',          url: 'https://hunacreatives.com/hub/admin/invoice-log',      btnLabel: 'View Invoice Log →' },
    };
    const { emoji, label, url, btnLabel } = typeMap[type] ?? { emoji: '📋', label: type, url: 'https://hunacreatives.com/hub/admin/dashboard', btnLabel: 'View Hub →' };

    const text = `${emoji} *${label}* from *${contractor_name}*${detail ? `\n> ${detail}` : ''}${notes ? `\n> _${notes}_` : ''}`;
    const pushTitle = `${label}`;
    const pushBody = detail
      ? `${contractor_name}: ${detail}`
      : `${contractor_name} sent a ${label.toLowerCase()}.`;

    // Contract signatures and client payments go to the owner (their pages are
    // owner-only); employee requests to owner + admins. Not to whoever sent it.
    const roles: ('owner' | 'admin')[] = type === 'contract_signed' || type === 'payment_verified' ? ['owner'] : ['owner', 'admin'];
    const pushUrl = url.replace(/^https:\/\/(www\.)?hunacreatives\.com/, '');
    await notifyStaff(db, {
      roles, excludeId: caller.id,
      // Overtime is pay: only the owner and HR hear about it.
      money: type === 'overtime',
      title: pushTitle, body: pushBody, url: pushUrl,
      slackText: `${label} from ${contractor_name}`,
      slackBlocks: slackBlocks(text, btnLabel, url),
    });

    if (type === 'overtime') {
      await sendOvertimeSubmittedEmail(await staffEmails(db, ['owner', 'admin'], caller.id, { money: true }), contractor_name, detail, notes, url);
    }

    return new Response(JSON.stringify({ ok: true }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 200, headers: cors });
  }
});
