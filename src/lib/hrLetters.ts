// HR letters (hub_hr_letters): a formal letter to one employee that they read
// in Sentro, sign to acknowledge, and reply to once. See hr-letters.sql.

export interface HrLetter {
  id: string;
  contractor_id: string;
  subject: string;
  body: string;
  cc: string[];
  sender_name: string;
  signature_required: boolean;
  reply_by: string | null;
  signed_name: string | null;
  signed_at: string | null;
  response: string | null;
  responded_at: string | null;
  issued_by: string | null;
  created_at: string;
  hub_users?: { full_name: string; email: string; avatar_url?: string | null } | null;
}

export type LetterStatus = 'awaiting_signature' | 'awaiting_reply' | 'replied' | 'signed' | 'sent';

export function letterStatus(l: HrLetter): LetterStatus {
  if (l.responded_at) return 'replied';
  if (l.signature_required && !l.signed_at) return 'awaiting_signature';
  if (l.reply_by) return 'awaiting_reply';
  return l.signature_required ? 'signed' : 'sent';
}

export const LETTER_STATUS: Record<LetterStatus, { label: string; cls: string }> = {
  awaiting_signature: { label: 'Awaiting signature', cls: 'bg-amber-50 text-amber-700' },
  awaiting_reply: { label: 'Awaiting reply', cls: 'bg-sky-50 text-sky-700' },
  replied: { label: 'Replied', cls: 'bg-emerald-50 text-emerald-700' },
  signed: { label: 'Signed', cls: 'bg-emerald-50 text-emerald-700' },
  sent: { label: 'Sent', cls: 'bg-gray-100 text-gray-600' },
};

/** "2026-12-15" or an ISO timestamp → "Tue, Dec 15, 2026" */
export function fmtLetterDate(value: string): string {
  const d = value.length === 10 ? new Date(`${value}T12:00:00`) : new Date(value);
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

/** True once the reply-by date has passed (end of that day, local time). */
export function replyOverdue(l: HrLetter): boolean {
  if (!l.reply_by || l.responded_at) return false;
  return new Date(`${l.reply_by}T23:59:59`) < new Date();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (s: string) => EMAIL_RE.test(s.trim());
