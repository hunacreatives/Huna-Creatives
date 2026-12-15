import { adminClient, getCaller, authErrorResponse } from '../_shared/requireCaller.ts';
const CORS = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function getAccessToken(): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: Deno.env.get('GOOGLE_CLIENT_ID')!,
      client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET')!,
      refresh_token: Deno.env.get('GOOGLE_REFRESH_TOKEN')!,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error('Failed to get access token: ' + JSON.stringify(data));
  return data.access_token;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const { fileId, comment_id } = await req.json();
    if (!fileId) {
      return new Response(JSON.stringify({ error: 'Missing fileId' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    // Only a task-comment attachment, deleted by its author or an admin.
    // (Before, anyone could delete any file in the Drive account by id.)
    const db = adminClient();
    let caller;
    try { caller = await getCaller(req, db); }
    catch (e) { const r = authErrorResponse(e, CORS); if (r) return r; throw e; }
    const { data: comment } = comment_id
      ? await db.from('hub_project_task_comments').select('user_id, attachment_url, attachments').eq('id', comment_id).maybeSingle()
      : { data: null };
    const urls: string[] = [
      ...(comment?.attachment_url ? [comment.attachment_url] : []),
      ...((comment?.attachments as { url?: string }[] | null) ?? []).map((a) => a?.url ?? ''),
    ];
    const isAdmin = ['owner', 'admin', 'hr'].includes(caller.role);
    if (!comment || (!isAdmin && comment.user_id !== caller.id) || !urls.some((u) => u.includes(String(fileId)))) {
      return new Response(JSON.stringify({ error: 'Not allowed' }), {
        status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    const accessToken = await getAccessToken();
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok && res.status !== 404) {
      const text = await res.text();
      return new Response(JSON.stringify({ error: text }), {
        status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: true }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    });
  }
});
