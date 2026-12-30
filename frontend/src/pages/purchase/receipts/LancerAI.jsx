// Lancer AI — floating chat widget for the Receipt form.
// Click the logo to open a chat thread. Type "check receipt" to re-read the
// actual attached invoice (via Groq) and compare it against the form; other
// commands ("fix all", "why", "duplicate?") answer instantly from the free
// comparison already computed in new.jsx (billMatch.js) — no extra AI call
// unless the operator explicitly asks for the deep check.
import { useEffect, useRef, useState } from 'react';
import lancerAiLogo from '../../../assets/logos/lancer-ai.png';

const CARD_BG = 'linear-gradient(145deg, #1e293b 0%, #0f172a 100%)';
const CARD_BORDER = '1px solid rgba(148,163,184,.18)';

const KEYFRAMES = `
  @keyframes lancerSweep { 0% { top: 0 } 100% { top: 100% } }
  @keyframes lancerPulse { 0%,100% { box-shadow: 0 0 0 0 rgba(148,163,184,.4) } 50% { box-shadow: 0 0 0 10px rgba(148,163,184,0) } }
  @keyframes lancerGlow { 0%,100% { opacity:.55 } 50% { opacity:1 } }
  @keyframes lancerPop { from { opacity:0; transform: translateY(12px) scale(.9) } to { opacity:1; transform: translateY(0) scale(1) } }
  @keyframes lancerDot { 0%,80%,100% { opacity:.25 } 40% { opacity:1 } }
`;

function MismatchActions({ m, canApply, onApplyOne, onAddLine, onReplaceLine, onGoToField, onIgnore }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
      <button type="button" onClick={() => onGoToField(m)} className="text-[11px] font-semibold text-slate-300 hover:text-white underline-offset-2 hover:underline">
        Go to field
      </button>
      {canApply(m) && (
        <button type="button" onClick={() => onApplyOne(m)} className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300">
          Use bill value
        </button>
      )}
      {m.rawItem && m.replaceCandidate && (
        <button type="button" onClick={() => onReplaceLine(m)} className="text-[11px] font-semibold text-amber-400 hover:text-amber-300">
          Replace this line
        </button>
      )}
      {m.rawItem && (
        <button type="button" onClick={() => onAddLine(m)} className="text-[11px] font-semibold text-indigo-400 hover:text-indigo-300">
          Add this line
        </button>
      )}
      {onIgnore && (
        <button type="button" onClick={() => onIgnore(m)} className="text-[11px] font-semibold text-slate-500 hover:text-slate-300">
          Ignore
        </button>
      )}
    </div>
  );
}

function ChatBubble({ msg, canApply, onApplyOne, onAddLine, onReplaceLine, onGoToField, onIgnore }) {
  const isUser = msg.role === 'user';
  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3 py-2 text-[12px] leading-snug whitespace-pre-line ${isUser ? 'bg-indigo-600 text-white rounded-br-sm' : 'bg-white/8 text-slate-100 rounded-bl-sm'}`}
      >
        {msg.pending ? (
          <span className="inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-slate-300" style={{ animation: 'lancerDot 1.2s infinite' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-slate-300" style={{ animation: 'lancerDot 1.2s infinite .15s' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-slate-300" style={{ animation: 'lancerDot 1.2s infinite .3s' }} />
            <span className="ml-1 text-slate-300">{msg.text}</span>
          </span>
        ) : (
          <>
            {msg.text}
            {(msg.mismatches || []).map((m) => (
              <div key={m.key} className="mt-2 pt-2 border-t border-white/10 first:mt-2 first:pt-2">
                <p className="text-[11.5px] font-semibold text-slate-100">{m.label}</p>
                <MismatchActions m={m} canApply={canApply} onApplyOne={onApplyOne} onAddLine={onAddLine} onReplaceLine={onReplaceLine} onGoToField={onGoToField} onIgnore={onIgnore} />
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Chat state (messages) and the "brain" (command parsing, Deep Verify call)
 * live in the parent (new.jsx) since they need form state + API access;
 * this component is the chat UI shell plus the floating logo button.
 */
export default function LancerAIWidget({
  scanning, checked, popoverOpen, setPopoverOpen, messages, onSend, deepVerifying, onRun,
  mismatches, onApplyOne, onAddLine, onReplaceLine, canApply, onGoToField, onIgnore,
}) {
  const hasIssues = mismatches.length > 0;
  const [input, setInput] = useState('');
  const scrollRef = useRef(null);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages.length, messages[messages.length - 1]?.pending]);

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
            className="mb-3 w-[340px] max-w-[90vw] rounded-2xl overflow-hidden origin-bottom-right flex flex-col"
            style={{ animation: 'lancerPop .22s cubic-bezier(.16,1,.3,1)', background: 'linear-gradient(160deg, #1e293b 0%, #0f172a 100%)', border: CARD_BORDER, boxShadow: '0 20px 48px -12px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.05)', maxHeight: '70vh' }}
          >
            <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-white/10 shrink-0">
              <img src={lancerAiLogo} alt="" className="w-7 h-7 rounded-lg ring-1 ring-white/10" />
              <div className="flex-1 min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-indigo-300">Lancer AI</p>
                <p className="text-[12.5px] font-semibold text-slate-100 leading-tight">
                  {hasIssues ? `${mismatches.length} item${mismatches.length === 1 ? '' : 's'} need attention` : 'Everything matches'}
                </p>
              </div>
              <button type="button" onClick={() => setPopoverOpen(false)} className="text-slate-500 hover:text-slate-200 text-base leading-none">×</button>
            </div>

            <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-3 space-y-2 min-h-[120px]">
              {messages.map((m) => (
                <ChatBubble key={m.id} msg={m} canApply={canApply} onApplyOne={onApplyOne} onAddLine={onAddLine} onReplaceLine={onReplaceLine} onGoToField={onGoToField} onIgnore={onIgnore} />
              ))}
            </div>

            <form
              onSubmit={(e) => { e.preventDefault(); if (!input.trim() || deepVerifying) return; onSend(input); setInput(''); }}
              className="flex items-center gap-1.5 px-3 py-2.5 border-t border-white/10 shrink-0"
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={deepVerifying}
                placeholder='Type "check receipt" or ask something…'
                className="flex-1 min-w-0 bg-white/5 border border-white/10 rounded-lg px-2.5 py-1.5 text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-400 disabled:opacity-60"
              />
              <button type="submit" disabled={deepVerifying} className="text-[11px] font-bold text-white rounded-lg px-3 py-1.5 bg-gradient-to-br from-indigo-500 to-violet-600 hover:from-indigo-600 hover:to-violet-700 disabled:opacity-60 shrink-0">
                Send
              </button>
            </form>
          </div>
        )}

        <div className="relative">
          {!popoverOpen && (
            <div className="pointer-events-none absolute right-full top-1/2 -translate-y-1/2 mr-3 opacity-0 translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-200 whitespace-nowrap">
              <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: CARD_BG, border: CARD_BORDER, boxShadow: '0 10px 28px -8px rgba(0,0,0,.55)' }}>
                <span className="text-[10px] font-bold uppercase tracking-[0.15em] text-indigo-300">Lancer AI</span>
                <span className="text-[11.5px] text-slate-300">Chat — check this receipt against the bill</span>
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
