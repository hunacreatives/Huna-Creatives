import { notifyStaff, slackBlocks } from '../_shared/staff.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SLACK_BOT_TOKEN = Deno.env.get('SLACK_BOT_TOKEN')!;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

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

async function dm(userId: string, client_name: string, service_type: string) {
  const opened = await slackPost('conversations.open', { users: userId });
  const channel = opened.ok ? opened.channel?.id : userId;

  const blocks = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `📋 *New questionnaire submitted!*\n*${client_name}* just filled out their *${service_type}* questionnaire.`,
      },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'View responses →', emoji: true },
          url: 'https://hunacreatives.com/hub/admin/questionnaires',
          style: 'primary',
        },
      ],
    },
  ];

  const result = await slackPost('chat.postMessage', { channel, blocks });
  console.log(`DM to ${userId}:`, JSON.stringify(result));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const { client_name, service_type } = await req.json();
    if (!client_name || !service_type) {
      return new Response(JSON.stringify({ error: 'Missing fields' }), { status: 400, headers: cors });
    }

    // Public caller (the client's questionnaire page): plain text only, capped.
    const clean = (v: unknown) => String(v ?? '').replace(/[<>&*_`|]/g, '').slice(0, 80);
    const who = clean(client_name), what = clean(service_type);
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    await notifyStaff(supabase, {
      roles: ['owner', 'admin'],
      title: 'New questionnaire submitted',
      body: `${who} filled out their ${what} questionnaire.`,
      url: '/hub/admin/questionnaires',
      slackText: `📋 ${who} filled out their ${what} questionnaire.`,
      slackBlocks: slackBlocks(`📋 *Questionnaire submitted*\n*${who}* filled out their *${what}* questionnaire.`, 'View responses →', 'https://www.hunacreatives.com/hub/admin/questionnaires'),
    });

    return new Response(JSON.stringify({ ok: true }), { headers: cors });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: cors });
  }
});
