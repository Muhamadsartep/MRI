import { useCallback, useEffect, useRef, useState } from "react";

/* Minimal typings for the Web Speech API (not part of lib.dom in every TS version). */
interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const ERROR_MESSAGES: Record<string, string> = {
  "not-allowed": "Microphone access was blocked. Allow it in the browser's address bar and try again.",
  "service-not-allowed": "Speech recognition is not allowed in this browser or context.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition needs an internet connection (the browser's speech service is unreachable).",
  "language-not-supported": "English (US) dictation is not supported by this browser.",
};
/** Errors after which restarting would only loop. */
const FATAL_ERRORS = new Set(Object.keys(ERROR_MESSAGES));

export interface Dictation {
  /** False when the browser has no SpeechRecognition implementation. */
  supported: boolean;
  listening: boolean;
  /** Live, not-yet-final words currently being recognised. */
  interim: string;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}

interface UseDictationOptions {
  /** Called with each finalised chunk of speech (already trimmed, never empty). */
  onFinal: (text: string) => void;
  /** Called when dictation stops because of a problem (permissions, network, …). */
  onError?: (message: string) => void;
  lang?: string;
}

/** Live voice-to-text via the browser's native speech recognition. */
export function useDictation({ onFinal, onError, lang = "en-US" }: UseDictationOptions): Dictation {
  const Ctor = getRecognitionCtor();
  const supported = Ctor !== null;

  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  /** True while the user wants dictation on; Chrome ends sessions on silence, so we restart them. */
  const wantedRef = useRef(false);

  // Always call the latest callbacks without recreating the recognition session.
  const onFinalRef = useRef(onFinal);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onFinalRef.current = onFinal;
    onErrorRef.current = onError;
  });

  function detachHandlers(recognition: SpeechRecognitionLike | null) {
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  }

  const stop = useCallback(() => {
    wantedRef.current = false;
    const current = recognitionRef.current;
    recognitionRef.current = null;
    detachHandlers(current);
    try {
      current?.stop();
    } catch {
      // Ignore if already stopped.
    }
    setListening(false);
    setInterim("");
  }, []);

  const start = useCallback(() => {
    const Recognition = getRecognitionCtor();
    if (!Recognition || wantedRef.current) return;

    if (recognitionRef.current) {
      const stale = recognitionRef.current;
      recognitionRef.current = null;
      detachHandlers(stale);
      try {
        stale.abort();
      } catch {
        // Ignore teardown errors on stale session.
      }
    }

    const recognition = new Recognition();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (e) => {
      if (!wantedRef.current || recognitionRef.current !== recognition) return;
      let interimText = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (!result) continue;
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) {
          const text = transcript.trim();
          if (text) onFinalRef.current(text);
        } else {
          interimText += transcript;
        }
      }
      setInterim(interimText.trim());
    };

    recognition.onerror = (e) => {
      if (recognitionRef.current !== recognition) return;
      // "no-speech" and "aborted" are routine (silence / our own stop); onend restarts if still wanted.
      if (!FATAL_ERRORS.has(e.error)) return;
      wantedRef.current = false;
      recognitionRef.current = null;
      detachHandlers(recognition);
      setListening(false);
      setInterim("");
      onErrorRef.current?.(ERROR_MESSAGES[e.error] ?? "Dictation stopped unexpectedly.");
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      setInterim("");
      if (wantedRef.current) {
        try {
          recognition.start(); // the browser stops after a pause in speech: keep listening
          return;
        } catch {
          wantedRef.current = false;
        }
      }
      recognitionRef.current = null;
      setListening(false);
    };

    recognitionRef.current = recognition;
    wantedRef.current = true;
    try {
      recognition.start();
      setListening(true);
    } catch {
      wantedRef.current = false;
      recognitionRef.current = null;
      detachHandlers(recognition);
      onErrorRef.current?.("Could not start the microphone.");
    }
  }, [lang]);

  const toggle = useCallback(() => {
    if (wantedRef.current) stop();
    else start();
  }, [start, stop]);

  // Release the microphone when the component goes away.
  useEffect(
    () => () => {
      wantedRef.current = false;
      const current = recognitionRef.current;
      recognitionRef.current = null;
      detachHandlers(current);
      try {
        current?.abort();
      } catch {
        // Ignore teardown errors.
      }
    },
    [],
  );

  return { supported, listening, interim, start, stop, toggle };
}

/**
 * Appends a spoken chunk to the existing report text: joins with a space (or newline when asked
 * for by voice), capitalises at sentence starts and understands "period / comma / new line".
 */
export function appendDictation(existing: string, spoken: string): string {
  let text = spoken
    .replace(/\s*\b(?:new paragraph)\b[,.]?\s*/gi, "\n\n")
    .replace(/\s*\b(?:new line|next line)\b[,.]?\s*/gi, "\n")
    .replace(/\s*\b(?:period|full stop)\b\s*/gi, ". ")
    .replace(/\s*\bcomma\b\s*/gi, ", ")
    .replace(/[ \t]+$/g, "")
    .replace(/^[ \t]+/g, "");
  if (!text.trim()) return existing;

  const base = existing.replace(/[ \t]+$/g, "");
  const atSentenceStart = base === "" || /[.!?:\n]$/.test(base);
  if (atSentenceStart || /^\n/.test(text)) {
    text = text.replace(/^(\n*)(\S)/, (_m, nl: string, ch: string) => nl + ch.toUpperCase());
  }
  if (base === "" || /\n$/.test(base) || /^[\n.,]/.test(text)) return base + text;
  return `${base} ${text}`;
}
