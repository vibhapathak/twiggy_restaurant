import { useRef, useState } from 'react';

const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
export const canListen = Boolean(Recognition);
export type VoiceLang = 'en-IN' | 'hi-IN';

/** Browser speech recognition. onResult runs once, with the final text. */
export function useListening(lang: VoiceLang, onInterim: (text: string) => void, onResult: (text: string) => void, onError: (message: string) => void) {
  const [listening, setListening] = useState(false);
  const active = useRef<any>(null);
  const toggle = () => {
    if (active.current) return active.current.stop();
    window.speechSynthesis?.cancel();
    const recognition = new Recognition();
    active.current = recognition;
    recognition.lang = lang;
    recognition.interimResults = true;
    let text = '';
    let failed = false;
    recognition.onresult = (e: any) => { text = [...e.results].map((r: any) => r[0].transcript).join(''); onInterim(text); };
    recognition.onerror = (e: any) => { failed = true; if (e.error !== 'aborted') onError(e.error === 'not-allowed' ? 'Allow the microphone in your browser to order by voice.' : 'I didn\'t catch that. Tap the mic and try again.'); };
    recognition.onend = () => { active.current = null; setListening(false); if (text.trim() && !failed) onResult(text.trim()); };
    recognition.start();
    setListening(true);
  };
  return { listening, toggle };
}

export function speak(text: string, lang: VoiceLang) {
  if (!window.speechSynthesis) return;
  const utterance = new SpeechSynthesisUtterance(text.replace(/₹\s?(\d+)/g, '$1 rupees').replace(/[*_#]/g, ''));
  utterance.lang = /[\u0900-\u097F]/.test(text) ? 'hi-IN' : lang;
  utterance.voice = window.speechSynthesis.getVoices().find((v) => v.lang === utterance.lang) ?? null;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}
