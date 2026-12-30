// Branded Lancer AI toast — used in place of the default react-hot-toast
// style for the assistant's own messages. Kept separate from LancerAI.jsx
// (a plain function next to a component export breaks Fast Refresh).
import toast from 'react-hot-toast';
import lancerAiLogo from '../../../assets/logos/lancer-ai.png';

export default function lancerToast(title, message, tone = 'neutral') {
  const accent = tone === 'error' ? '#f87171' : tone === 'success' ? '#34d399' : '#c7d2fe';
  toast.custom((t) => (
    <div
      className={`pointer-events-auto flex items-start gap-3 w-[340px] max-w-[90vw] rounded-2xl px-3.5 py-3 ${t.visible ? 'animate-[lancerToastIn_.28s_ease-out]' : 'opacity-0'}`}
      style={{
        background: 'linear-gradient(145deg, #1e293b 0%, #0f172a 100%)',
        border: '1px solid rgba(148,163,184,.18)',
        boxShadow: '0 12px 32px -8px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.06)',
      }}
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
