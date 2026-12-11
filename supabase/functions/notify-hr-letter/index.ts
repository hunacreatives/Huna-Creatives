import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { ADMIN_LETTER_URL, fmtDay, LETTER_URL, type Letter, letterCopyEmail, letterEmail, letterUpdateEmail } from './email.ts';
import { hasPush } from '../_shared/push.ts';

// sent   → the employee gets the letter by email (with CC/BCC) + bell + Slack/push
// signed → the CC list (or the sender, if nobody was copied) hears it was signed,
//          plus Slack to Abigail and a bell for HR/admins
// reply  → same people get the employee's written reply

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!;
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN')!;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const FROM_EMAIL = 'hr@hunacreatives.com';
const ABIGAIL_SLACK_ID = 'U091BL9PQ77';

type LetterEvent = 'sent' | 'signed' | 'reply';

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Slack mrkdwn: escape the three control characters in user-written text.
const slackText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const cleanEmails = (list: unknown): string[] =>
  Array.isArray(list) ? [...new Set(list.map((e) => String(e).trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))] : [];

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

async function slackDm(slackId: string, text: string) {
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`https://slack.com/api/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(`Slack API failed: ${path} - ${json.error ?? res.status}`);
    return json;
  };
  const dm = await post('conversations.open', { users: slackId });
  await post('chat.postMessage', { channel: dm.channel.id, text, unfurl_links: false, unfurl_media: false });
}

async function sendEmail(payload: Record<string, unknown>) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) console.error('Resend failed:', res.status, await res.text());
}

async function sendNotification(letter_id: string, event: LetterEvent) {
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  const { data: letter } = await supabase.from('hub_hr_letters').select('*').eq('id', letter_id).single();
  if (!letter) return;
  const l = letter as Letter & { contractor_id: string; issued_by: string | null };

  const { data: employee } = await supabase
    .from('hub_users')
    .select('full_name, email, slack_id')
    .eq('id', l.contractor_id)
    .single();
  if (!employee) return;

  const own = String(employee.email ?? '').trim().toLowerCase();
  const cc = cleanEmails(l.cc).filter((e) => e !== own);
  const fromName = `"${l.sender_name.replace(/["<>]/g, '')}" <${FROM_EMAIL}>`;

  if (event === 'sent') {
    const { data: bccRow } = await supabase.from('hub_hr_letter_bcc').select('emails').eq('letter_id', l.id).maybeSingle();
    const bcc = cleanEmails(bccRow?.emails).filter((e) => !cc.includes(e) && e !== own);

    // The employee gets the notice on its own; it only links to Sentro.
    if (own) {
      await sendEmail({
        from: fromName,
        // hr@ isn't a mailbox. Replies belong in Sentro; a direct email reply lands in contact@.
        reply_to: 'contact@hunacreatives.com',
        to: own,
        subject: l.subject,
        html: letterEmail(l, employee.full_name.split(' ')[0]),
      });
    }

    // CC and BCC get their own copy with the full letter, which the notice doesn't carry.
    // CC'd people see each other; BCC addresses stay hidden from everyone.
    if (cc.length || bcc.length) {
      await sendEmail({
        from: fromName,
        reply_to: 'contact@hunacreatives.com',
        to: cc.length ? cc : 'contact@hunacreatives.com',
        ...(bcc.length ? { bcc } : {}),
        subject: `Copy: ${l.subject}`,
        html: letterCopyEmail(l, employee.full_name),
      });
    }

    const due = l.reply_by ? ` Reply by ${fmtDay(l.reply_by)}.` : '';
    const bellBody = `${l.signature_required ? 'Please read and sign it.' : 'Please read it.'}${due}`;
    const { error: bellError } = await supabase.from('hub_notifications').insert({
      user_id: l.contractor_id, type: 'hr_letter',
      title: `Letter: ${l.subject}`, body: bellBody,
      link: `/hub/contractor/documents?letter=${l.id}`, read: false,
    });
    if (bellError) console.error('Bell notification failed:', bellError);

    if (SLACK_BOT_TOKEN && employee.slack_id && !(await hasPush(l.contractor_id))) {
      try {
        await slackDm(employee.slack_id, `*You have a letter from ${slackText(l.sender_name)}*: ${slackText(l.subject)}. Read and ${l.signature_required ? 'sign it' : 'reply to it'} in Sentro under Documents.${due ? ` Please reply by *${fmtDay(l.reply_by!)}*.` : ''}`);
      } catch (err) {
        console.error('Slack DM failed (letter sent):', err);
      }
    }
    await sendPush(l.contractor_id, `Letter: ${l.subject}`, bellBody, LETTER_URL(l.id));
    return;
  }

  // signed / reply: only once it really happened, and only once per letter.
  // The employee can call this function directly, so don't trust the event alone.
  if (event === 'signed' && !l.signed_at) return;
  if (event === 'reply' && !(l as Letter & { responded_at: string | null }).responded_at) return;
  const title = event === 'signed' ? 'Letter signed' : 'Letter reply received';
  const adminLink = `/hub/admin/letters?letter=${l.id}`;
  const { data: already } = await supabase.from('hub_notifications').select('id')
    .eq('type', 'hr_letter').eq('link', adminLink).eq('title', title).limit(1);
  if (already?.length) return;

  // → the people copied on the letter, or the sender if nobody was.
  let notify = cc;
  if (!notify.length && l.issued_by) {
    const { data: issuer } = await supabase.from('hub_users').select('email').eq('id', l.issued_by).single();
    notify = cleanEmails([issuer?.email]);
  }
  if (notify.length) {
    await sendEmail({
      from: `Sentro <${FROM_EMAIL}>`,
      reply_to: 'contact@hunacreatives.com',
      to: notify,
      subject: `${employee.full_name} ${event === 'signed' ? 'signed' : 'replied to'}: ${l.subject}`,
      html: letterUpdateEmail(l, employee.full_name, event),
    });
  }

  const verb = event === 'signed' ? 'signed' : 'replied to';
  try {
    await slackDm(ABIGAIL_SLACK_ID, `✍️ *${slackText(employee.full_name)}* ${verb} the letter *${slackText(l.subject)}*. ${ADMIN_LETTER_URL(l.id)}`);
  } catch (err) {
    console.error('Slack DM failed (letter update):', err);
  }

  // HR and admins, not the owner: the owner hears through the CC email if copied.
  const { data: staff } = await supabase.from('hub_users').select('id').in('role', ['admin', 'hr']).eq('status', 'active');
  const body = `${employee.full_name} ${verb} "${l.subject}".`;
  if (staff?.length) {
    const { error } = await supabase.from('hub_notifications').insert(staff.map((s: { id: string }) => ({
      user_id: s.id, type: 'hr_letter', title, body, link: adminLink, read: false,
    })));
    if (error) console.error('Bell notification failed:', error);
    await Promise.all(staff.map((s: { id: string }) => sendPush(s.id, title, body, ADMIN_LETTER_URL(l.id))));
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const { letter_id, event } = await req.json();
    if (!letter_id || !['sent', 'signed', 'reply'].includes(event)) {
      return new Response(JSON.stringify({ error: 'letter_id and event (sent | signed | reply) required' }), { status: 400, headers: cors });
    }

    // Only HR can send; only the employee can report their own signature or reply.
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return new Response(JSON.stringify({ error: 'Not signed in' }), { status: 401, headers: cors });
    const [{ data: caller }, { data: letter }] = await Promise.all([
      supabase.from('hub_users').select('role').eq('id', user.id).single(),
      supabase.from('hub_hr_letters').select('contractor_id').eq('id', letter_id).single(),
    ]);
    const allowed = event === 'sent'
      ? ['admin', 'owner', 'hr'].includes(caller?.role ?? '')
      : letter?.contractor_id === user.id;
    if (!allowed) return new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403, headers: cors });

    // @ts-ignore
    EdgeRuntime.waitUntil((async () => {
      try {
        await sendNotification(String(letter_id), event as LetterEvent);
      } catch (error) {
        console.error('notify-hr-letter background task failed', { letter_id, event, error });
      }
    })());

    return new Response(JSON.stringify({ ok: true, queued: true }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
