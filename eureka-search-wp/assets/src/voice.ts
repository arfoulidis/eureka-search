interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  0: { readonly transcript: string };
}

interface SpeechRecognitionEventLike {
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechCtor = new () => SpeechRecognitionInstance;

function speechCtor(): SpeechCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export function isVoiceSupported(): boolean {
  return typeof window !== 'undefined' && typeof speechCtor() === 'function';
}

export interface VoiceController {
  toggle(): void;
  stop(): void;
  readonly active: boolean;
}

export function createVoiceController(
  onTranscript: (text: string, isFinal: boolean) => void,
  onStateChange: (active: boolean) => void,
  lang = 'el-GR',
): VoiceController {
  let rec: SpeechRecognitionInstance | null = null;
  let listening = false;

  const setListening = (next: boolean) => {
    if (listening === next) return;
    listening = next;
    onStateChange(next);
  };

  const stop = () => {
    if (rec) {
      try {
        rec.stop();
      } catch {
        // already ended
      }
      rec = null;
    }
    setListening(false);
  };

  const start = () => {
    const Ctor = speechCtor();
    if (!Ctor) return;
    stop();
    const instance = new Ctor();
    instance.lang = lang;
    instance.interimResults = true;
    instance.maxAlternatives = 1;
    instance.onresult = (e) => {
      let text = '';
      let isFinal = false;
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        if (!res) continue;
        text += res[0]?.transcript ?? '';
        if (res.isFinal) isFinal = true;
      }
      onTranscript(text.trim(), isFinal);
    };
    instance.onerror = () => stop();
    instance.onend = () => {
      rec = null;
      setListening(false);
    };
    rec = instance;
    setListening(true);
    try {
      instance.start();
    } catch {
      stop();
    }
  };

  return {
    toggle: () => (listening ? stop() : start()),
    stop,
    get active() {
      return listening;
    },
  };
}
