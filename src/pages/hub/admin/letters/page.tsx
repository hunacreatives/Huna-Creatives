import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import AdminLayout from '@/pages/hub/components/AdminLayout';
import HrLetterDocument from '@/pages/hub/components/HrLetterDocument';
import LetterResponse from '@/pages/hub/components/LetterResponse';
import { useAuth } from '@/contexts/AuthContext';
import { useDemo } from '@/contexts/DemoContext';
import { supabase } from '@/lib/supabase';
import { logAudit } from '@/lib/audit';
import { fmtLetterDate, LETTER_STATUS, letterStatus, replyOverdue, type HrLetter } from '@/lib/hrLetters';
import LetterComposer, { type LetterDraft, type Person } from './LetterComposer';

// Formal letters to one employee: performance reviews, warnings, memos.
// They read it in Sentro, sign to acknowledge, and reply once in writing.
export default function AdminLettersPage() {
  const { hubUser } = useAuth();
  const { isDemo } = useDemo();
  const [params, setParams] = useSearchParams();
  const [letters, setLetters] = useState<HrLetter[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [composing, setComposing] = useState(false);
  const [bcc, setBcc] = useState<string[]>([]);
  const [toast, setToast] = useState('');

  const openId = params.get('letter');
  const open = letters.find(l => l.id === openId) ?? null;

  const load = async () => {
    if (isDemo) { setLoading(false); return; }
    const [{ data: rows }, { data: team }] = await Promise.all([
      supabase.from('hub_hr_letters').select('*, hub_users!hub_hr_letters_contractor_id_fkey(full_name, email, avatar_url)').order('created_at', { ascending: false }),
      supabase.from('hub_users').select('id, full_name, email, role').eq('status', 'active').order('full_name'),
    ]);
    setLetters((rows as HrLetter[]) ?? []);
    setPeople((team as Person[]) ?? []);
    setLoading(false);
  };

  // Reload when a letter is opened, so a bell click shows the latest signature and reply.
  useEffect(() => { load(); }, [isDemo, openId]);

  useEffect(() => {
    setBcc([]);
    if (!openId || isDemo) return;
    let current = true; // ignore a slow answer for a letter that's no longer open
    supabase.from('hub_hr_letter_bcc').select('emails').eq('letter_id', openId).maybeSingle()
      .then(({ data }) => { if (current) setBcc(data?.emails ?? []); });
    return () => { current = false; };
  }, [openId, isDemo]);

  // Escape closes the open letter.
  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setParams({}); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId, setParams]);

  const flash = (msg: string) => { setToast(msg); setTimeout(() => setToast(''), 3500); };

  const send = async (d: LetterDraft): Promise<string | null> => {
    const { data, error } = await supabase.from('hub_hr_letters').insert({
      contractor_id: d.contractor_id,
      subject: d.subject.trim(),
      body: d.body,
      cc: d.cc,
      sender_name: d.sender_name.trim(),
      signature_required: d.signature_required,
      reply_by: d.reply_by || null,
      issued_by: hubUser?.id ?? null,
    }).select('id').single();
    if (error || !data) return error?.message ?? 'Could not save the letter.';

    if (d.bcc.length) {
      const { error: bccError } = await supabase.from('hub_hr_letter_bcc').insert({ letter_id: data.id, emails: d.bcc });
      if (bccError) {
        // Nothing has gone out yet: undo the letter rather than send it without its BCC.
        await supabase.from('hub_hr_letters').delete().eq('id', data.id);
        return `Couldn't save the BCC list, so nothing was sent. ${bccError.message}`;
      }
    }
    const { error: fnError } = await supabase.functions.invoke('notify-hr-letter', { body: { letter_id: data.id, event: 'sent' } });
    const name = people.find(p => p.id === d.contractor_id)?.full_name ?? 'employee';
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'send', entity_type: 'hr_letter', entity_id: data.id, description: `Sent letter "${d.subject.trim()}" to ${name}` });
    setComposing(false);
    await load();
    setParams({ letter: data.id });
    flash(fnError ? 'Letter saved in Sentro, but the email failed. Check the function logs.' : `Letter sent to ${name}.`);
    return null;
  };

  const recipientName = (l: HrLetter) => l.hub_users?.full_name ?? 'Employee';

  // Removes it from Sentro for everyone. The email already sent can't be recalled.
  const remove = async (l: HrLetter) => {
    if (!window.confirm(`Delete "${l.subject}"?\n\nIt's removed from Sentro for you and ${recipientName(l)}, including any signature and reply. The email they already received can't be unsent.`)) return;
    const { error } = await supabase.from('hub_hr_letters').delete().eq('id', l.id);
    if (error) { flash(`Couldn't delete: ${error.message}`); return; }
    logAudit({ actor_id: hubUser?.id, actor_name: hubUser?.full_name, action: 'delete', entity_type: 'hr_letter', entity_id: l.id, description: `Deleted letter "${l.subject}" to ${recipientName(l)}` });
    if (openId === l.id) setParams({});
    setLetters(prev => prev.filter(x => x.id !== l.id));
    flash('Letter deleted.');
  };

  return (
    <AdminLayout
      title="Letters"
      actions={
        <button onClick={() => setComposing(true)} className="flex items-center gap-2 bg-[#FF6B35] text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-[#e55a24] cursor-pointer whitespace-nowrap">
          <i className="ri-add-line" /> New letter
        </button>
      }
    >
      {toast && <div className="fixed top-5 right-5 z-[60] bg-gray-900 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg">{toast}</div>}

      <div className="p-6">
        <p className="text-sm text-gray-500 mb-5 max-w-2xl">
          Formal letters to one person, like a performance review or a written warning. They get it by email and in Sentro, sign to confirm they received it, and reply once in writing.
        </p>

        {loading ? (
          <div className="py-16 text-center text-sm text-gray-400">Loading…</div>
        ) : letters.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-100 py-14 text-center">
            <i className="ri-mail-send-line text-4xl text-gray-200 block mb-3" />
            <p className="text-gray-500 text-sm">No letters yet.</p>
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-gray-100 divide-y divide-gray-50">
            {letters.map(l => {
              const st = LETTER_STATUS[letterStatus(l)];
              const late = replyOverdue(l);
              return (
                <div key={l.id} role="button" tabIndex={0} onClick={() => setParams({ letter: l.id })}
                  onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setParams({ letter: l.id }); } }}
                  className="group w-full text-left flex items-center gap-4 px-4 py-3.5 hover:bg-gray-50 cursor-pointer">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 truncate">{l.subject}</p>
                    <p className="text-xs text-gray-400 mt-0.5 truncate">
                      To {recipientName(l)} · {fmtLetterDate(l.created_at)}{l.reply_by ? ` · reply by ${fmtLetterDate(l.reply_by)}` : ''}
                    </p>
                  </div>
                  {late && <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-red-50 text-red-600 whitespace-nowrap">Reply overdue</span>}
                  <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap ${st.cls}`}>{st.label}</span>
                  <button onClick={e => { e.stopPropagation(); remove(l); }} title="Delete letter" aria-label="Delete letter"
                    className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-300 hover:text-red-600 hover:bg-red-50 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition cursor-pointer flex-shrink-0">
                    <i className="ri-delete-bin-line" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-stretch sm:items-center justify-center sm:p-6" onClick={() => setParams({})}>
          <div className="bg-white w-full sm:max-w-3xl sm:rounded-2xl shadow-xl flex flex-col max-h-full sm:max-h-[92vh]" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-gray-100">
              <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${LETTER_STATUS[letterStatus(open)].cls}`}>{LETTER_STATUS[letterStatus(open)].label}</span>
              <div className="flex items-center gap-1">
                <button onClick={() => remove(open)} className="flex items-center gap-1.5 px-3 h-8 rounded-lg text-sm text-gray-500 hover:text-red-600 hover:bg-red-50 cursor-pointer">
                  <i className="ri-delete-bin-line" /> Delete
                </button>
                <button onClick={() => setParams({})} className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 cursor-pointer" aria-label="Close"><i className="ri-close-line text-lg" /></button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-6">
              <HrLetterDocument letter={open} recipientName={recipientName(open)} bcc={bcc} />
              {/* A letter addressed to an admin or HR person is signed and answered here. */}
              {open.contractor_id === hubUser?.id && (
                <LetterResponse letter={open} fullName={hubUser?.full_name ?? ''} onDone={async msg => { await load(); flash(msg); }} />
              )}
            </div>
          </div>
        </div>
      )}

      {composing && (
        <LetterComposer people={people} senderName={hubUser?.full_name ?? ''} onClose={() => setComposing(false)} onSend={send} />
      )}
    </AdminLayout>
  );
}
