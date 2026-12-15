// Adds a contact to one site's newsletter list. Called by the sites we built:
// their database triggers (RSVP Studio, Asana, FS Architects) and their website
// forms (Hulma, Obra). Each site sends its own key, which only lets it add
// contacts to its own list. Deployed without JWT verification (config.toml).
//
// POST { site, key, email, name?, phone?, source?, seen_at? }
// POST { site, key, contacts: [{ email, name?, phone?, source?, seen_at? }, ...] }  (imports, max 500)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });

const SOURCE_RE = /^[a-z_]{1,32}$/;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : null);

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    const body = await req.json().catch(() => null);
    const site = str(body?.site, 40);
    const key = str(body?.key, 80);
    if (!site || !key) return json({ error: 'site and key are required' }, 400);

    const { data: s } = await supabase.from('newsletter_sites').select('intake_key').eq('slug', site).maybeSingle();
    if (!s || !timingSafeEqual(String(s.intake_key), key)) return json({ error: 'unknown site or key' }, 403);

    const rows = Array.isArray(body?.contacts) ? body.contacts.slice(0, 500) : [body];
    let added = 0;
    for (const r of rows) {
      const email = str(r?.email, 254);
      if (!email) continue;
      const source = str(r?.source, 32);
      const seen = str(r?.seen_at, 40);
      const { error } = await supabase.rpc('newsletter_upsert', {
        p_site: site,
        p_email: email,
        p_name: str(r?.name, 120),
        p_phone: str(r?.phone, 40),
        p_source: source && SOURCE_RE.test(source) ? source : 'form',
        p_seen: seen && !Number.isNaN(Date.parse(seen)) ? new Date(seen).toISOString() : null,
      });
      if (!error) added++;
    }
    return json({ ok: true, received: rows.length, saved: added });
  } catch (err) {
    console.error('newsletter-intake', err);
    return json({ error: 'server error' }, 500);
  }
});
