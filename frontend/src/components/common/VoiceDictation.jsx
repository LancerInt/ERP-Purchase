import { useRef, useState } from 'react';
import { Mic, MicOff, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import CustomSelect from '@/components/ui/CustomSelect';
import apiClient from '../../utils/api.js';

export const LANGUAGES = [
  { code: 'en-IN', label: 'English', name: 'English' },
  { code: 'hi-IN', label: 'हिन्दी', name: 'Hindi' },
  { code: 'te-IN', label: 'తెలుగు', name: 'Telugu' },
  { code: 'ta-IN', label: 'தமிழ்', name: 'Tamil' },
  { code: 'kn-IN', label: 'ಕನ್ನಡ', name: 'Kannada' },
  { code: 'ml-IN', label: 'മലയാളം', name: 'Malayalam' },
  { code: 'mr-IN', label: 'मराठी', name: 'Marathi' },
  { code: 'gu-IN', label: 'ગુજરાતી', name: 'Gujarati' },
  { code: 'bn-IN', label: 'বাংলা', name: 'Bengali' },
  { code: 'pa-IN', label: 'ਪੰਜਾਬੀ', name: 'Punjabi' },
];

// Stock screens (factory floor): English and Tamil only.
export const STOCK_LANGUAGES = LANGUAGES.filter((l) => l.code === 'en-IN' || l.code === 'ta-IN');

// Voice typing: the browser transcribes in the chosen language, the server
// (/api/purchase/speech/translate/) turns it into English, `onText` gets it.
//
// `lang` (optional): a page that sets one language for all its mics passes it
//   here; the built-in picker is then hidden. Without it, each mic has its own.
// `single`: stop by itself after one phrase (item name, quantity, batch) —
//   tap once, speak, done. Without it, tap again to stop (long notes).
// The last words are never lost: stopping waits for the browser to deliver the
// final phrase, and an unfinished phrase is used if nothing final arrived.
export default function VoiceDictation({ onText, onAudio, disabled = false, compact = false, hideLangPicker = false,
  lang: langProp = '', title = '', large = false, single = false }) {
  const [langState, setLang] = useState('en-IN');
  const lang = langProp || langState;
  if (langProp) hideLangPicker = true;
  const [state, setState] = useState('idle');           // idle | recording | processing
  const stateRef = useRef('idle');
  const recognitionRef = useRef(null);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const transcriptRef = useRef('');
  const interimRef = useRef('');
  const finishedRef = useRef(false);
  const errorShownRef = useRef(false);

  const go = (s) => { stateRef.current = s; setState(s); };

  const speechSupported =
    typeof window !== 'undefined' &&
    (window.SpeechRecognition || window.webkitSpeechRecognition);

  const stopMedia = () => {
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop();
    } catch { /* ignore */ }
    try { streamRef.current?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    streamRef.current = null;
  };

  const finish = async () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    recognitionRef.current = null;
    stopMedia();
    const raw = `${transcriptRef.current} ${interimRef.current}`.replace(/\s+/g, ' ').trim();
    if (!raw) {
      if (!errorShownRef.current) toast("Didn't catch that. Tap the mic and speak again, a little closer.");
      go('idle');
      return;
    }
    const selected = LANGUAGES.find((l) => l.code === lang);
    go('processing');
    try {
      const { data } = await apiClient.post('/api/purchase/speech/translate/', {
        text: raw,
        source_language: selected?.name || '',
      });
      onText?.((data?.translated_text || raw).trim());
      if (data?.status !== 'success' && lang !== 'en-IN') {
        toast('Added your words as spoken (translation to English is not available right now).', { icon: 'ℹ️' });
      }
    } catch {
      onText?.(raw);
      if (lang !== 'en-IN') toast('Added your words as spoken (translation to English is not available right now).', { icon: 'ℹ️' });
    } finally {
      go('idle');
    }
  };

  const start = async () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      toast.error('Voice typing needs Chrome or Edge.');
      return;
    }
    transcriptRef.current = '';
    interimRef.current = '';
    chunksRef.current = [];
    finishedRef.current = false;
    errorShownRef.current = false;

    const recognition = new SpeechRecognition();
    recognition.continuous = !single;
    recognition.interimResults = true;
    recognition.lang = lang;
    recognitionRef.current = recognition;
    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) transcriptRef.current += `${piece} `;
        else interim += piece;
      }
      interimRef.current = interim;
    };
    recognition.onerror = (event) => {
      const msg = {
        'not-allowed': 'Microphone is blocked. Click the lock icon next to the address bar → Microphone → Allow, then try again.',
        'service-not-allowed': 'Microphone is blocked for this site. Allow it in the browser settings.',
        'audio-capture': 'No microphone found on this device.',
        network: 'Voice typing needs internet. Type it for now.',
        'no-speech': "Didn't hear anything. Tap the mic and speak again.",
      }[event.error];
      if (msg) { errorShownRef.current = true; toast.error(msg, { duration: 6000 }); }
    };
    // The browser ends the session itself (single phrase done, silence, error)
    // or after stop(): either way, use what was heard.
    recognition.onend = () => { if (stateRef.current !== 'idle') finish(); };
    try {
      recognition.start();
      go('recording');
    } catch {
      toast.error('Could not start the microphone.');
      stopMedia();
      go('idle');
      return;
    }

    if (onAudio) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = stream;
        const rec = new MediaRecorder(stream);
        recorderRef.current = rec;
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunksRef.current.push(e.data); };
        rec.onstop = () => {
          if (chunksRef.current.length) {
            const type = rec.mimeType || 'audio/webm';
            const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
            const blob = new Blob(chunksRef.current, { type });
            const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
            onAudio(new File([blob], `voice-note-${stamp}.${ext}`, { type: blob.type }));
          }
        };
        rec.start();
      } catch {
        // Recording unavailable/denied — keep going with transcription only.
      }
    }
  };

  const stop = () => {
    go('processing');
    const r = recognitionRef.current;
    try { r?.stop(); } catch { /* ignore */ }
    // onend normally fires within a moment with the last phrase; never hang.
    setTimeout(() => { if (!finishedRef.current) finish(); }, 2500);
  };

  const toggle = () => {
    if (state === 'recording') stop();
    else if (state === 'idle') start();
  };

  if (!speechSupported) return null;

  const icon = large ? 20 : compact ? 11 : 16;
  return (
    <div className={`inline-flex items-center ${compact ? 'gap-0.5' : 'gap-1'}`}>
      {!hideLangPicker && (
      <CustomSelect
        value={lang}
        onChange={(e) => setLang(e.target.value)}
        disabled={disabled || state !== 'idle'}
        className={compact
          ? "text-[9px] border border-slate-200 rounded py-0 px-1 bg-white text-slate-500"
          : "text-xs border border-slate-200 rounded-md py-1 px-1.5 bg-white text-slate-600"}
        title="Dictation language"
      >
        {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
      </CustomSelect>
      )}
      <button
        type="button"
        onClick={toggle}
        disabled={disabled || state === 'processing'}
        title={state === 'recording' ? 'Listening… tap to stop' : (title || 'Dictate (any language → English)')}
        aria-label={state === 'recording' ? 'Stop voice typing' : (title || 'Voice typing')}
        className={`${large ? 'p-2.5 rounded-lg' : compact ? 'p-0.5 rounded' : 'p-1.5 rounded-lg'} transition-all disabled:opacity-50 ${
          state === 'recording'
            ? 'bg-red-100 text-red-600 animate-pulse'
            : 'bg-slate-100 text-slate-500 hover:bg-primary-100 hover:text-primary-600'
        }`}
      >
        {state === 'processing'
          ? <Loader2 size={icon} className="animate-spin" />
          : state === 'recording' ? <MicOff size={icon} /> : <Mic size={icon} />}
      </button>
    </div>
  );
}
