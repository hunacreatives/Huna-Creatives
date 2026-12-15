import { adminClient, requireAdminOrService, getCaller, authErrorResponse } from '../_shared/requireCaller.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN')!;
const CHANNELS = ['C0830PCGQK1'];

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

const priorityEmoji: Record<string, string> = {
  urgent: '🚨',
  important: '⚠️',
  normal: '📢',
};

const categoryEmoji: Record<string, string> = {
  payroll: '💰',
  meeting: '📅',
  holiday: '🎉',
  policy: '📋',
  general: '📌',
};

async function postToSlack(channel: string, title: string, body: string, priority: string, category: string, posterName?: string) {
  const pEmoji = priorityEmoji[priority] ?? '📢';
  const cEmoji = categoryEmoji[category] ?? '📌';
  const postedBy = posterName ? `Posted by *${posterName}*` : 'Posted via Huna Hub';

  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `${pEmoji} ${title}`, emoji: true },
    },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: body },
    },
    {
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `${cEmoji} *${category.charAt(0).toUpperCase() + category.slice(1)}* · ${postedBy}` },
      ],
    },
  ];

  await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${SLACK_BOT_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ channel, blocks, text: `${pEmoji} ${title}`, unfurl_links: false, unfurl_media: false }),
  });
}

// Where employees read announcements (the old /hub/contractor/announcements page was merged into the dashboard).
const EMPLOYEE_LINK = '/hub/contractor/dashboard';

async function pushTo(user_id: string, title: string, body: string, url: string) {
  await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id, title, body, url }),
  }).catch(() => {});
}

// One fan-out for every way an announcement goes live (posted now, draft
// published later, scheduled publish): Slack channel + bell row + push to
// every active employee.
// Body: { announcement_id, slack?: boolean }  (slack:false when the caller already posted to Slack)
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const db = adminClient();
  const payload = await req.json().catch(() => ({}));

  // Employee commented on an announcement: push the person who posted it.
  // Any signed-in user may call this, but only for their own fresh comment.
  if (payload.comment_id) {
    try {
      const caller = await getCaller(req, db);
      const { data: c } = await db
        .from('hub_announcement_comments')
        .select('id, user_id, created_at, hub_users(full_name), hub_announcements(id, title, posted_by)')
        .eq('id', payload.comment_id)
        .maybeSingle();
      const ann = (c as any)?.hub_announcements;
      const fresh = c && Date.now() - new Date(c.created_at).getTime() < 5 * 60 * 1000;
      if (!c || c.user_id !== caller.id || !fresh || !ann?.posted_by || ann.posted_by === caller.id) {
        return new Response(JSON.stringify({ ok: true, skipped: true }), { headers: cors });
      }
      const name = (c as any).hub_users?.full_name ?? 'An employee';
      await pushTo(ann.posted_by, 'New comment on your announcement', `${name} commented on "${ann.title}"`, '/hub/admin/announcements');
      return new Response(JSON.stringify({ ok: true }), { headers: cors });
    } catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }
  }

  try { await requireAdminOrService(req, db); }
  catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }

  try {
    const { announcement_id, slack = true } = payload;
    if (!announcement_id) {
      return new Response(JSON.stringify({ error: 'announcement_id required' }), { status: 400, headers: cors });
    }

    const { data: a, error } = await db
      .from('hub_announcements')
      .select('id, title, body, priority, category, published, hub_users(full_name)')
      .eq('id', announcement_id)
      .maybeSingle();
    if (error || !a) {
      return new Response(JSON.stringify({ error: error?.message ?? 'not found' }), { status: 404, headers: cors });
    }
    if (!a.published) {
      return new Response(JSON.stringify({ ok: true, skipped: 'not published' }), { headers: cors });
    }

    const priority = a.priority ?? 'normal';
    const category = a.category ?? 'general';
    const posterName = (a.hub_users as any)?.full_name;

    if (slack) {
      await Promise.all(CHANNELS.map(ch => postToSlack(ch, a.title, a.body, priority, category, posterName)));
    }

    // Bell + push for every active employee. Skip anyone who already has a bell
    // row for this announcement, so a retry never notifies twice.
    const { data: people } = await db
      .from('hub_users')
      .select('id')
      .eq('status', 'active')
      .in('role', ['contractor', 'employee']);
    const link = `${EMPLOYEE_LINK}?announcement=${a.id}`;
    const { data: already } = await db
      .from('hub_notifications')
      .select('user_id')
      .eq('type', 'announcement')
      .eq('link', link);
    const done = new Set((already ?? []).map((r: any) => r.user_id));
    const targets = (people ?? []).map((p: any) => p.id as string).filter((id) => !done.has(id));

    const title = priority === 'urgent' ? `🚨 ${a.title}` : a.title;
    const body = String(a.body).slice(0, 100);
    if (targets.length) {
      const { error: insErr } = await db.from('hub_notifications').insert(
        targets.map((user_id) => ({ user_id, type: 'announcement', title, body, link, read: false })),
      );
      if (insErr) console.error('hub_notifications insert failed', insErr);
      await Promise.all(targets.map((id) => pushTo(id, title, body, link)));
    }

    return new Response(JSON.stringify({ ok: true, notified: targets.length }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
