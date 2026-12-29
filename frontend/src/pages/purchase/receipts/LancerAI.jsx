// Lancer AI — floating "mistake finder" widget for the Receipt form.
// Compares the already Gemini-scanned bill against what's on the form
// (see billMatch.js) and surfaces it from a single branded logo button:
// click → scan animation → a popover lists each mismatch with one-click
// fixes. No extra AI calls here — this is plain comparison + UI.
import toast from 'react-hot-toast';
import lancerAiLogo from '../../../assets/logos/lancer-ai.png';

const CARD_BG = 'linear-gradient(145deg, #1e293b 0%, #0f172a 100%)';
const CARD_BORDER = '1px solid rgba(148,163,184,.18)';

export const KEYFRAMES = `
  @keyframes lancerSweep { 0% { top: 0 } 100% { top: 100% } }
  @keyframes lancerPulse { 0%,100% { box-shadow: 0 0 0 0 rgba(148,163,184,.4) } 50% { box-shadow: 0 0 0 10px rgba(148,163,184,0) } }
  @keyframes lancerSpin { to { transform: rotate(360deg) } }
  @keyframes lancerGlow { 0%,100% { opacity:.55 } 50% { opacity:1 } }
  @keyframes lancerToastIn { from { opacity:0; transform: translateY(-8px) scale(.97) } to { opacity:1; transform: translateY(0) scale(1) } }
  @keyframes lancerPop { from { opacity:0; transform: translateY(12px) scale(.9) } to { opacity:1; transform: translateY(0) scale(1) } }
`;

// Branded Lancer AI toast — used in place of the default react-hot-toast
// style for the assistant's own messages (never for bill-check results,
// which render inside the popover itself — see LancerAIWidget below).
export function lancerToast(title, message, tone = 'neutral') {
  const accent = tone === 'error' ? '#f87171' : tone === 'success' ? '#34d399' : '#c7d2fe';
  toast.custom((t) => (
    <div
      className={`pointer-events-auto flex items-start gap-3 w-[340px] max-w-[90vw] rounded-2xl px-3.5 py-3 ${t.visible ? 'animate-[lancerToastIn_.28s_ease-out]' : 'opacity-0'}`}
      style={{ background: CARD_BG, border: CARD_BORDER, boxShadow: '0 12px 32px -8px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.06)' }}
    >
      <img src={lancerAiLogo} alt="" className="w-9 h-9 rounded-xl object-cover ring-1 ring-white/10 shrink-0" />
      <div className="flex-1 min-w-0 pt-0.5">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold uppercase tracking-[0.15em]" style={{ color: accent }}>Lancer AI</span>
          <span className="h-1 w-1 rounded-full" style={{ background: accent }} />
        </div>
        <p className="text-[13px] font-semibold text-slate-100 leading-snug mt-0.5">{title}</p>
        {message && <p className="text-[11.5px] text-slate-400 leading-snug mt-0.5">{message}</p>}
      </div>
      <button onClick={() => toast.dismiss(t.id)} className="text-slate-500 hover:text-slate-200 text-sm leading-none shrink-0 -mr-0.5">×</button>
    </div>
  ), { duration: 4200 });
}

/**
 * All state (scanning/checked/popoverOpen/note) and the mismatch list itself
 * live in the parent (new.jsx) since they depend on form state; this
 * component is purely presentational + the two UI-only pieces below.
 */
export default function LancerAIWidget({
  scanning, checked, popoverOpen, setPopoverOpen, mismatches, note,
  onRun, onApplyAll, onApplyOne, canApply, onGoToField,
}) {
  const hasIssues = mismatches.length > 0;
  return (
    <>
      <style>{KEYFRAMES}</style>

      {scanning && (
        <div className="fixed inset-0 z-[60] pointer-events-none">
          <div className="absolute inset-0 bg-slate-900/5" />
          <div className="absolute left-0 right-0 h-24" style={{
            animation: 'lancerSweep 1.6s ease-in-out',
            background: 'linear-gradient(180deg, rgba(203,213,225,0) 0%, rgba(203,213,225,.28) 50%, rgba(148,163,184,0) 100%)',
            borderTop: '2px solid rgba(148,163,184,.75)',
          }} />
          <div className="absolute bottom-24 right-6 flex items-center gap-2 rounded-full bg-slate-900 text-slate-100 pl-2 pr-4 py-2 shadow-lg ring-1 ring-white/10">
            <img src={lancerAiLogo} alt="" className="w-6 h-6 rounded-md object-cover" style={{ animation: 'lancerGlow 1.1s ease-in-out infinite' }} />
            <span className="text-xs font-semibold">Lancer AI is checking the bill…</span>
          </div>
        </div>
      )}

      <div className="group fixed bottom-6 right-6 z-50 flex flex-col items-end">
        {popoverOpen && checked && (
          <div
            className="mb-3 w-[330px] max-w-[88vw] rounded-2xl overflow-hidden origin-bottom-right"
            style={{ animation: 'lancerPop .22s cubic-bezier(.16,1,.3,1)', background: 'linear-gradient(160deg, #1e293b 0%, #0f172a 100%)', border: CARD_BORDER, boxShadow: '0 20px 48px -12px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.05)' }}
          >
            <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-white/10">
              <img src={lancerAiLogo} alt="" className="w-7 h-7 rounded-lg ring-1 ring-white/10" />
              <div className="flex-1 min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-indigo-300">Lancer AI</p>
                <p className="text-[12.5px] font-semibold text-slate-100 leading-tight">
                  {hasIssues ? `${mismatches.length} item${mismatches.length === 1 ? '' : 's'} need attention` : 'Everything matches the bill'}
                </p>
              </div>
              <button type="button" onClick={() => setPopoverOpen(false)} className="text-slate-500 hover:text-slate-200 text-base leading-none">×</button>
            </div>

            {hasIssues ? (
              <>
                <ul className="max-h-[46vh] overflow-auto divide-y divide-white/5">
                  {mismatches.map((m) => (
                    <li key={m.key} className="px-3.5 py-2.5">
                      <div className="flex items-start gap-2">
                        <span className="mt-[3px] w-1.5 h-1.5 rounded-full bg-red-400 shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-[12px] font-semibold text-slate-100">{m.label}</p>
                          <p className="text-[11px] text-slate-400 leading-snug mt-0.5">{m.suggestion}</p>
                          <div className="flex items-center gap-2 mt-1.5">
                            <button type="button" onClick={() => onGoToField(m)} className="text-[11px] font-semibold text-slate-300 hover:text-white underline-offset-2 hover:underline">
                              Go to field
                            </button>
                            {canApply(m) && (
                              <button type="button" onClick={() => onApplyOne(m)} className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300">
                                Use bill value
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
                {note && (
                  <div className={`px-3.5 py-2 text-[11.5px] leading-snug border-t border-white/10 ${note.tone === 'success' ? 'text-emerald-300' : 'text-amber-300'}`}>
                    {note.text}
                  </div>
                )}
                <div className="flex items-center gap-2 px-3.5 py-2.5 border-t border-white/10">
                  <button type="button" onClick={onApplyAll} className="flex-1 text-[12px] font-bold text-white rounded-lg py-1.5 bg-gradient-to-br from-indigo-500 to-violet-600 hover:from-indigo-600 hover:to-violet-700">
                    Auto-correct from bill
                  </button>
                </div>
              </>
            ) : (
              <div className="px-3.5 py-4 text-center">
                <p className="text-[12.5px] text-emerald-300 font-semibold">All details match the scanned bill.</p>
                <p className="text-[11px] text-slate-400 mt-0.5">You’re good to save.</p>
              </div>
            )}
          </div>
        )}

        <div className="relative">
          {!popoverOpen && (
            <div className="pointer-events-none absolute right-full top-1/2 -translate-y-1/2 mr-3 opacity-0 translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-200 whitespace-nowrap">
              <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: CARD_BG, border: CARD_BORDER, boxShadow: '0 10px 28px -8px rgba(0,0,0,.55)' }}>
                <span className="text-[10px] font-bold uppercase tracking-[0.15em] text-indigo-300">Lancer AI</span>
                <span className="text-[11.5px] text-slate-300">Check entries against the scanned bill</span>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => (checked && !scanning ? setPopoverOpen(o => !o) : onRun())}
            disabled={scanning}
            className="relative w-14 h-14 rounded-full overflow-hidden shadow-xl ring-1 ring-black/10 hover:scale-105 transition-transform disabled:opacity-70"
            style={{ animation: scanning || (checked && hasIssues) ? 'none' : 'lancerPulse 2.6s infinite' }}
          >
            <img src={lancerAiLogo} alt="Lancer AI" className="w-full h-full object-cover" style={scanning ? { animation: 'lancerGlow 1.1s ease-in-out infinite' } : undefined} />
            {checked && hasIssues && !popoverOpen && (
              <span className="absolute -top-0.5 -right-0.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold ring-2 ring-white">{mismatches.length}</span>
            )}
          </button>
        </div>
      </div>
    </>
  );
}
