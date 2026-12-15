import { adminClient, getCaller, authErrorResponse } from '../_shared/requireCaller.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { hasPush } from '../_shared/push.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN');
const HUB_URL = Deno.env.get('HUB_URL') ?? 'https://www.hunacreatives.com/hub/contractor/projects';

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

async function sendPush(supabase: any, user_id: string, title: string, body: string, url?: string) {
  try {
    await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id, title, body, url }),
    });
  } catch {}
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const auth = req.headers.get('Authorization');
  if (!auth) return new Response(JSON.stringify({ error: 'Missing Authorization header' }), { status: 401, headers: cors });

  try {
    const {
      task_id,
      project_id,
      task_title,
      project_name,
      updated_by_id: _claimedUpdaterId,
      updated_by_name: _claimedUpdaterName,
      change_description,
      notification_type,
      skip_user_ids,
    } = await req.json();

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

    // The updater is whoever is signed in, not what the body claims.
    let caller;
    try { caller = await getCaller(req, adminClient()); }
    catch (e) { const r = authErrorResponse(e, cors); if (r) return r; throw e; }
    const updated_by_id = caller.id;
    const { data: me } = await supabase.from('hub_users').select('full_name').eq('id', caller.id).maybeSingle();
    const updated_by_name = me?.full_name ?? 'Someone';
    void _claimedUpdaterId; void _claimedUpdaterName;

    // Fetch task assignees
    const { data: task } = await supabase
      .from('hub_project_tasks')
      .select('assigned_to, assignee_ids')
      .eq('id', task_id)
      .single();

    const assigneeIds: string[] = [
      ...(task?.assigned_to ? [task.assigned_to] : []),
      ...((task?.assignee_ids as string[]) ?? []),
    ];

    // Watchers: assignees, commenters and anyone who changed its status. Admins
    // hear about a task by watching it, not about every task in every project.
    const { data: watchers } = await supabase
      .from('hub_project_task_watchers')
      .select('user_id')
      .eq('task_id', task_id);

    const watcherIds: string[] = (watchers ?? []).map((w: any) => w.user_id);

    // Deduplicate: assignees + watchers, exclude updater
    // Exclude the updater and anyone the caller already notified about this
    // same action (new assignees, people @mentioned in the comment).
    const skip = new Set<string>([updated_by_id, ...(Array.isArray(skip_user_ids) ? skip_user_ids : [])]);
    const toNotifyIds = [...new Set([...assigneeIds, ...watcherIds])].filter(
      (id) => !skip.has(id)
    );

    if (toNotifyIds.length === 0) {
      return new Response(JSON.stringify({ ok: true, skipped: 'no one to notify' }), { headers: cors });
    }

    // Fetch full user details for those we're notifying
    const { data: users } = await supabase
      .from('hub_users')
      .select('id, slack_id')
      .in('id', toNotifyIds);

    const deepLink = `${HUB_URL}?workspace=${project_id}&task=${task_id}`;
    const notifTitle = 'Task updated';
    const notifBody = change_description ?? `${updated_by_name} updated "${task_title}"`;

    const notifType = notification_type ?? 'task_updated';

    // Insert hub_notifications
    await supabase.from('hub_notifications').insert(
      toNotifyIds.map((uid) => ({
        user_id: uid,
        type: notifType,
        title: notifTitle,
        body: notifBody,
        link: deepLink,
        read: false,
      }))
    );

    // Slack DMs
    if (SLACK_BOT_TOKEN) {
      for (const user of users ?? []) {
        if (!user.slack_id) continue;
        if (await hasPush(user.id)) continue; // app push covers it — skip the Slack DM
        await fetch('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            channel: user.slack_id,
            text: notifBody,
            unfurl_links: false,
            unfurl_media: false,
            blocks: [
              {
                type: 'section',
                text: {
                  type: 'mrkdwn',
                  text: `✏️ ${notifBody}${project_name ? `\n*Project:* ${project_name}` : ''}`,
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
    }

    // Push to everyone notified (the Slack loop above only covers people without the app).
    await Promise.all(toNotifyIds.map((uid) => sendPush(supabase, uid, notifTitle, notifBody, deepLink)));

    return new Response(JSON.stringify({ ok: true, notified: toNotifyIds.length }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
