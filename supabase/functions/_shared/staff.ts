// Shared: who on the team gets an admin-side alert, and how.
//
// Replaces the hardcoded Slack IDs / gmail addresses that used to be copied
// into a dozen functions (a new admin got nothing; someone leaving kept getting
// client and payroll alerts). People are looked up by role from hub_users.
//
// Channel rule, same as employees: everyone gets the app push; the Slack DM
// only goes to people without the app installed (hasPush), so nobody gets the
// same alert twice. The person who triggered the alert is left out.
import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { hasPush } from './push.ts';

/** Alerts to the owner go to this inbox (not the hub login address). */
export const OWNER_ALERT_EMAIL = 'francisfielroble@gmail.com';

export type StaffRole = 'owner' | 'admin' | 'hr';

/**
 * Money alerts (payslips, payroll, overtime pay) go only to the owner and HR
 * (Francis, Dec 16 2026: "Abigail is the hr so anything money related only she
 * gets notified, also me"). Abigail's role in hub_users is admin, so HR is
 * named here by id; anyone with role 'hr' counts too. Other admins are left out.
 */
export const HR_USER_IDS = ['8c52285f-8a46-48ab-a882-7ce059366e9c']; // Abigail Duterte

export function isMoneyRecipient(u: { id: string; role: string }): boolean {
  return u.role === 'owner' || u.role === 'hr' || HR_USER_IDS.includes(u.id);
}

export interface StaffMember {
  id: string;
  full_name: string | null;
  role: string;
  slack_id: string | null;
  email: string | null;
}

export async function staffFor(db: SupabaseClient, roles: StaffRole[], excludeId?: string | null, opts: { money?: boolean } = {}): Promise<StaffMember[]> {
  const { data, error } = await db.from('hub_users')
    .select('id, full_name, role, slack_id, email')
    .in('role', roles)
    .eq('status', 'active');
  if (error) { console.error('staffFor failed', error); return []; }
  return (data ?? [])
    .filter((u: any) => u.id !== excludeId)
    .filter((u: any) => !opts.money || isMoneyRecipient(u))
    .map((u: any) => ({ ...u, email: u.role === 'owner' ? OWNER_ALERT_EMAIL : u.email }));
}

export async function staffEmails(db: SupabaseClient, roles: StaffRole[], excludeId?: string | null, opts: { money?: boolean } = {}): Promise<string[]> {
  return [...new Set((await staffFor(db, roles, excludeId, opts)).map((u) => u.email).filter(Boolean) as string[])];
}

async function slackDm(slackId: string, text: string, blocks?: unknown[]) {
  const token = Deno.env.get('SLACK_BOT_TOKEN');
  if (!token) return;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const opened = await fetch('https://slack.com/api/conversations.open', { method: 'POST', headers, body: JSON.stringify({ users: slackId }) }).then((r) => r.json()).catch(() => null);
  const channel = opened?.ok ? opened.channel?.id : slackId;
  await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST', headers,
    body: JSON.stringify({ channel, text, unfurl_links: false, unfurl_media: false, ...(blocks ? { blocks } : {}) }),
  }).catch(() => {});
}

/** Slack button block helper for the DM fallback. */
export function slackBlocks(text: string, buttonLabel?: string, url?: string) {
  return [
    { type: 'section', text: { type: 'mrkdwn', text } },
    ...(buttonLabel && url ? [{ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: buttonLabel, emoji: true }, url, style: 'primary' }] }] : []),
  ];
}

/**
 * Push every matching staff member; Slack DM the ones without the app.
 * `slackText` defaults to "title — body".
 */
export async function notifyStaff(db: SupabaseClient, opts: {
  roles: StaffRole[];
  excludeId?: string | null;
  title: string;
  body: string;
  url?: string;
  slackText?: string;
  slackBlocks?: unknown[];
  /** Money alert: only the owner and HR (see isMoneyRecipient). */
  money?: boolean;
}) {
  const people = await staffFor(db, opts.roles, opts.excludeId, { money: opts.money });
  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  await Promise.allSettled(people.map(async (p) => {
    await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: p.id, title: opts.title, body: opts.body, url: opts.url }),
    }).catch(() => {});
    if (p.slack_id && !(await hasPush(p.id))) {
      await slackDm(p.slack_id, opts.slackText ?? `${opts.title} — ${opts.body}`, opts.slackBlocks);
    }
  }));
  return people;
}
