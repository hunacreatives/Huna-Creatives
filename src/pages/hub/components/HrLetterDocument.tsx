import { useEffect } from 'react';
import { bodyToHtml } from '@/lib/emailBody';
import { fmtLetterDate, type HrLetter } from '@/lib/hrLetters';
import { LOGO_URL } from '../../../../supabase/functions/_shared/emailLayout.ts';

// The letter as a document: who it's from and to, who's copied, the body,
// then the employee's signature and reply. Shared by the admin and employee views.
const SIGNATURE_FONT = 'https://fonts.googleapis.com/css2?family=Dancing+Script:wght@600&display=swap';

export default function HrLetterDocument({ letter, recipientName, bcc }: { letter: HrLetter; recipientName: string; bcc?: string[] }) {
  // The typed signature renders in a script face, like signed contracts.
  useEffect(() => {
    if (document.querySelector(`link[href="${SIGNATURE_FONT}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = SIGNATURE_FONT;
    document.head.appendChild(link);
  }, []);

  return (
    <div className="bg-white">
      <div className="flex items-center justify-between pb-5 mb-5 border-b border-gray-100">
        <img src={LOGO_URL} alt="Huna Creatives" className="h-9 w-auto" />
        <span className="text-[11px] font-medium uppercase tracking-wider text-gray-400">Confidential</span>
      </div>
      <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-1 text-[13px] pb-5 mb-6 border-b border-gray-100">
        <dt className="text-gray-400">From</dt><dd className="text-gray-900">{letter.sender_name}, Huna Creatives</dd>
        <dt className="text-gray-400">To</dt><dd className="text-gray-900">{recipientName}</dd>
        {letter.cc.length > 0 && (<><dt className="text-gray-400">CC</dt><dd className="text-gray-700 break-words">{letter.cc.join(', ')}</dd></>)}
        {bcc && bcc.length > 0 && (<><dt className="text-gray-400">BCC</dt><dd className="text-gray-700 break-words">{bcc.join(', ')} <span className="text-xs text-gray-400">(not shown to {recipientName.split(' ')[0]})</span></dd></>)}
        <dt className="text-gray-400">Date</dt><dd className="text-gray-700">{fmtLetterDate(letter.created_at)}</dd>
        {letter.reply_by && (<><dt className="text-gray-400">Reply by</dt><dd className="text-gray-700">{fmtLetterDate(letter.reply_by)}</dd></>)}
      </dl>

      <h2 className="text-base font-bold text-gray-900 mb-4 leading-snug">{letter.subject}</h2>
      <div className="email-canvas email-read letter-canvas" dangerouslySetInnerHTML={{ __html: bodyToHtml(letter.body) }} />

      {letter.signature_required && (
        <div className="mt-8 pt-6 border-t border-gray-100">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Acknowledgment of receipt</p>
          {letter.signed_at ? (
            <div>
              <p style={{ fontFamily: "'Dancing Script', cursive" }} className="text-2xl text-gray-900 leading-none">{letter.signed_name}</p>
              <div className="w-64 max-w-full border-t border-gray-300 mt-2 pt-1.5 text-xs text-gray-500">
                {letter.signed_name} · {fmtLetterDate(letter.signed_at)}
              </div>
            </div>
          ) : (
            <p className="text-sm text-gray-400">Not signed yet.</p>
          )}
        </div>
      )}

      {letter.responded_at && (
        <div className="mt-8 pt-6 border-t border-gray-100">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">
            Reply from {recipientName.split(' ')[0]} · {fmtLetterDate(letter.responded_at)}
          </p>
          <div className="bg-gray-50 rounded-xl px-5 py-4">
            <div className="email-canvas email-read letter-canvas" dangerouslySetInnerHTML={{ __html: bodyToHtml(letter.response ?? '') }} />
          </div>
        </div>
      )}
    </div>
  );
}
