// HR letter emails: the letter itself (to the employee, with CC/BCC), and the
// heads-up to HR when the employee signs or replies.
import { details, esc, hunaEmail, label, p, PANEL, renderLetter } from '../_shared/emailLayout.ts';

export const LETTER_URL = (id: string) => `https://www.hunacreatives.com/hub/contractor/documents?letter=${id}`;
export const ADMIN_LETTER_URL = (id: string) => `https://www.hunacreatives.com/hub/admin/letters?letter=${id}`;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-15" → "Tue, Dec 15" */
export function fmtDay(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export interface Letter {
  id: string;
  subject: string;
  body: string;
  cc: string[];
  sender_name: string;
  signature_required: boolean;
  reply_by: string | null;
  signed_name: string | null;
  signed_at: string | null;
  response: string | null;
}

// Letters run long, so they're set a size down from the usual email body (15px / 17px).
const smaller = (html: string) => html.replace(/font-size:15px/g, 'font-size:14px').replace(/font-size:17px/g, 'font-size:15px');

/**
 * The notice, not the letter: like a contract waiting for a signature, the
 * email says who it's from and links to Sentro, where the letter is read in
 * full, signed and answered. Keeps the content in one place.
 */
export function letterEmail(l: Letter, firstName: string): string {
  const action = l.signature_required ? 'read it, sign it to confirm you received it, and send your reply' : 'read it and send your reply';
  return hunaEmail({
    title: l.subject,
    preheader: `${l.sender_name} sent you a letter${l.signature_required ? ' to sign' : ''}.`,
    heading: l.signature_required ? 'You have a letter to sign' : 'You have a letter',
    body: [
      p(`Hi ${esc(firstName)}, ${esc(l.sender_name)} sent you a letter. Open it in Sentro to ${action}.`),
      details([
        ['Subject', `<strong>${esc(l.subject)}</strong>`],
        ['From', `${esc(l.sender_name)}, Huna Creatives`],
        ['Reply by', l.reply_by ? `<strong>${esc(fmtDay(l.reply_by))}</strong>` : false],
      ]),
      l.signature_required
        ? p('Signing confirms you received and read it. It doesn&rsquo;t mean you agree with everything in it.', { small: true, muted: true })
        : '',
    ].join(''),
    buttons: [{ label: l.signature_required ? 'Read and sign the letter →' : 'Read the letter →', url: LETTER_URL(l.id) }],
    note: 'The letter is saved in Sentro under Documents.',
  });
}

/** CC and BCC: the full letter, since the employee's notice only links to Sentro. */
export function letterCopyEmail(l: Letter, employeeName: string): string {
  return hunaEmail({
    title: `Copy: ${l.subject}`,
    preheader: `${l.sender_name} sent this letter to ${employeeName}.`,
    align: 'left',
    body: [
      p(`${esc(l.sender_name)} sent this letter to <strong>${esc(employeeName)}</strong>. You're copied for your records.`, { small: true, muted: true }),
      details([
        ['To', esc(employeeName)],
        ['Signature', l.signature_required ? 'Requested in Sentro' : 'Not requested'],
        ['Reply by', l.reply_by ? esc(fmtDay(l.reply_by)) : false],
      ]),
      `<p style="margin:8px 0 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;color:#140f0b">${esc(l.subject)}</p>`,
      smaller(renderLetter(l.body)),
    ].join(''),
    buttons: [{ label: 'View in Sentro →', url: ADMIN_LETTER_URL(l.id) }],
    note: 'The letter is saved in Sentro under Letters.',
  });
}

/** To the people CC'd (or whoever sent it): the employee signed or replied. */
export function letterUpdateEmail(l: Letter, employeeName: string, event: 'signed' | 'reply'): string {
  const signed = event === 'signed';
  return hunaEmail({
    title: `${employeeName} ${signed ? 'signed' : 'replied to'}: ${l.subject}`,
    heading: signed ? 'Letter signed' : 'Reply received',
    align: 'left',
    body: [
      p(signed
        ? `${esc(employeeName)} signed the letter <strong>${esc(l.subject)}</strong> to acknowledge receipt.`
        : `${esc(employeeName)} replied to the letter <strong>${esc(l.subject)}</strong>.`),
      details([
        ['Signed', l.signed_at ? `${esc(l.signed_name)}, ${esc(fmtDay(l.signed_at.slice(0, 10)))}` : 'Not yet'],
        ['Reply due', l.reply_by ? esc(fmtDay(l.reply_by)) : false],
      ]),
      !signed && l.response ? label('Their reply') + `<div style="margin:0 0 20px;padding:18px 22px;background:${PANEL};border-radius:10px">${smaller(renderLetter(l.response))}</div>` : '',
    ].join(''),
    buttons: [{ label: signed ? 'View the signed letter →' : 'Read the full reply →', url: ADMIN_LETTER_URL(l.id) }],
    note: `You're getting this because you were copied on this letter or sent it.`,
  });
}
