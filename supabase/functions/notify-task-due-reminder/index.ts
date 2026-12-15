import { requireServiceRole, authErrorResponse } from '../_shared/requireCaller.ts';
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

function getPHTDate(offsetDays = 0): string {
  const d = new Date(Date.now() + (8 * 60 * 60 * 1000) + (offsetDays * 86400000));
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  // Scheduled job only: pg_cron sends the service-role key from Vault.
  try { requireServiceRole(req); }
  catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }

  try {
    const url = new URL(req.url);
    const force = url.searchParams.get('force') === 'true';

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

    const today = getPHTDate(0);
    const tomorrow = getPHTDate(1);

    // Query tasks due today or tomorrow, not done, with an assignee
    const { data: tasks, error } = await supabase
      .from('hub_project_tasks')
      .select('id, title, due_date, assigned_to, assignee_ids, project_id, hub_projects(project_name)')
      .in('due_date', [today, tomorrow])
      .not('status', 'eq', 'done')
      .not('archived', 'is', true)
      .is('deleted_at', null)
      .or('assigned_to.not.is.null,assignee_ids.not.is.null');

    if (error) {
      return new Response(JSON.stringify({ error: String(error) }), { status: 500, headers: cors });
    }

    if (!tasks || tasks.length === 0) {
      return new Response(JSON.stringify({ ok: true, notified: 0 }), { headers: cors });
    }

    let notified = 0;

    for (const task of tasks) {
      const projectRow = Array.isArray(task.hub_projects) ? task.hub_projects[0] : task.hub_projects;
      const projectName = (projectRow as any)?.project_name ?? 'your project';
      const isToday = task.due_date === today;
      const whenLabel = isToday ? 'today' : 'tomorrow';

      const assigneeIds = [...new Set(
        [
          ...(Array.isArray((task as any).assignee_ids) ? (task as any).assignee_ids : []),
          task.assigned_to,
        ].filter(Boolean)
      )];

      if (assigneeIds.length === 0) continue;

      const { data: assignees } = await supabase
        .from('hub_users')
        .select('id, full_name, email, slack_id')
        .in('id', assigneeIds);

      const deepLink = `${HUB_URL}?workspace=${task.project_id}&task=${task.id}`;

      for (const assignee of assignees ?? []) {
        {
      const { error: notifErr } = await supabase.from('hub_notifications').insert({
          user_id: assignee.id,
          type: 'task_due_reminder',
          title: `Task due ${whenLabel}`,
          body: `"${task.title}" is due ${whenLabel} — ${projectName}`,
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
              text: `⏰ Task due ${whenLabel}: "${task.title}"`,
              unfurl_links: false,
              unfurl_media: false,
              blocks: [
                {
                  type: 'section',
                  text: {
                    type: 'mrkdwn',
                    text: `⏰ *Task due ${whenLabel}*\n*"${task.title}"* — ${projectName}`,
                  },
                },
                {
                  type: 'actions',
                  elements: [
                    {
                      type: 'button',
                      text: { type: 'plain_text', text: 'Open Task →' },
                      url: deepLink,
                      style: 'primary',
                    },
                  ],
                },
              ],
            }),
          }).catch(() => {});
        }

        await sendPush(assignee.id, `Task due ${whenLabel}`, `"${task.title}" is due ${whenLabel} — ${projectName}`, deepLink);
        notified++;
      }
    }

    return new Response(JSON.stringify({ ok: true, notified, today, tomorrow }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
