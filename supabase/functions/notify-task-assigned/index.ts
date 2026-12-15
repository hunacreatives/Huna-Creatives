import { adminClient, getCaller, authErrorResponse } from '../_shared/requireCaller.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { hasPush } from '../_shared/push.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN')!;
const HUB_URL = 'https://www.hunacreatives.com/hub/contractor/projects';

async function sendPush(user_id: string, title: string, body: string, url?: string) {
  try {
    await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id, title, body, url }),
    });
  } catch {}
}

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const { task_id, task_title, project_id, project_name, assigned_to_id, assigned_to_ids } = await req.json();
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

    // The assigner is whoever is signed in. Only people actually on the task
    // are notified, and never the assigner themselves.
    let caller;
    try { caller = await getCaller(req, adminClient()); }
    catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }
    const { data: me } = await supabase.from('hub_users').select('full_name').eq('id', caller.id).maybeSingle();
    const assigned_by_name = me?.full_name ?? 'Someone';
    const { data: taskRow } = await supabase.from('hub_project_tasks').select('assigned_to, assignee_ids').eq('id', task_id).maybeSingle();
    const onTask = new Set<string>([...(taskRow?.assignee_ids ?? []), ...(taskRow?.assigned_to ? [taskRow.assigned_to] : [])]);
    const normalizedAssigneeIds = [...new Set(
      [
        ...(Array.isArray(assigned_to_ids) ? assigned_to_ids : []),
        assigned_to_id,
      ].filter(Boolean)
    )].filter((id) => onTask.has(id) && id !== caller.id);

    if (normalizedAssigneeIds.length === 0) {
      return new Response(JSON.stringify({ ok: true, skipped: 'no assignees' }), { headers: cors });
    }

    // Fetch assignee details
    const { data: assignees } = await supabase
      .from('hub_users')
      .select('id, full_name, email, slack_id')
      .in('id', normalizedAssigneeIds);

    if (!assignees || assignees.length === 0) {
      return new Response(JSON.stringify({ ok: true, skipped: 'assignee not found' }), { headers: cors });
    }

    const deepLink = `${HUB_URL}?workspace=${project_id}&task=${task_id}`;

    for (const assignee of assignees) {
      {
      const { error: notifErr } = await supabase.from('hub_notifications').insert({
        user_id: assignee.id,
        type: 'task_assigned',
        title: 'New task assigned',
        body: `${assigned_by_name} assigned you "${task_title}" on ${project_name}`,
        link: deepLink,
        read: false,
      });
      if (notifErr) console.error('hub_notifications insert failed', notifErr);
    }

      if (assignee.slack_id && SLACK_BOT_TOKEN && !(await hasPush(assignee.id))) {
        await fetch('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channel: assignee.slack_id,
            text: `🎯 You've been assigned "${task_title}"`,
            unfurl_links: false,
            unfurl_media: false,
            blocks: [
              {
                type: 'section',
                text: {
                  type: 'mrkdwn',
                  text: `🎯 *You've been assigned a task*\n*Task:* ${task_title}\n*Project:* ${project_name}\n*Assigned by:* ${assigned_by_name}`,
                },
              },
              {
                type: 'actions',
                elements: [
                  {
                    type: 'button',
                    text: { type: 'plain_text', text: 'Open in Sentro Hub →' },
                    url: deepLink,
                    style: 'primary',
                  },
                ],
              },
            ],
          }),
        }).catch(() => {});
      }

      await sendPush(assignee.id, 'New task assigned', `${assigned_by_name} assigned you "${task_title}" on ${project_name}`, deepLink);
    }

    return new Response(JSON.stringify({ ok: true, task_id, notified: assignees.length, project_id }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
