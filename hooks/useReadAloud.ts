"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelSpeech,
  DEFAULT_READ_ALOUD_SETTINGS,
  getSpeechSynthesisVoices,
  isSpeechSynthesisSupported,
  normalizeReadAloudRate,
  readReadAloudSettings,
  stripMarkdownForSpeech,
  writeReadAloudSettings,
} from "@/lib/read-aloud";

export interface ReadAloudHandle {
  isSupported: boolean;
  isSpeaking: boolean;
  voices: SpeechSynthesisVoice[];
  autoReadAloud: boolean;
  setAutoReadAloud: (enabled: boolean) => void;
  rate: number;
  setRate: (rate: number) => void;
  voiceURI: string;
  setVoiceURI: (uri: string) => void;
  speak: (markdownText: string) => boolean;
  stop: () => void;
  toggleSpeak: (markdownText: string) => void;
}

export function useReadAloud(): ReadAloudHandle {
  const [isSupported, setIsSupported] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [autoReadAloud, setAutoReadAloudState] = useState(
    DEFAULT_READ_ALOUD_SETTINGS.autoReadAloud,
  );
  const [rate, setRateState] = useState(DEFAULT_READ_ALOUD_SETTINGS.rate);
  const [voiceURI, setVoiceURIState] = useState(
    DEFAULT_READ_ALOUD_SETTINGS.voiceURI,
  );

  const settingsReadyRef = useRef(false);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const voiceURIRef = useRef(voiceURI);
  voiceURIRef.current = voiceURI;
  const voicesRef = useRef(voices);
  voicesRef.current = voices;
  const isSpeakingRef = useRef(isSpeaking);
  isSpeakingRef.current = isSpeaking;

  useEffect(() => {
    const supported = isSpeechSynthesisSupported();
    setIsSupported(supported);

    const saved = readReadAloudSettings();
    setAutoReadAloudState(saved.autoReadAloud);
    setRateState(saved.rate);
    setVoiceURIState(saved.voiceURI);
    settingsReadyRef.current = true;

    if (!supported) return;

    const refreshVoices = () => {
      setVoices(getSpeechSynthesisVoices());
    };
    refreshVoices();

    const synth = window.speechSynthesis;
    if (typeof synth.addEventListener === "function") {
      synth.addEventListener("voiceschanged", refreshVoices);
      return () => {
        synth.removeEventListener("voiceschanged", refreshVoices);
      };
    }

    const prevHandler = synth.onvoiceschanged;
    synth.onvoiceschanged = refreshVoices;
    return () => {
      if (synth.onvoiceschanged === refreshVoices) {
        synth.onvoiceschanged = prevHandler ?? null;
      }
    };
  }, []);

  useEffect(() => {
    if (!settingsReadyRef.current) return;
    writeReadAloudSettings({
      autoReadAloud,
      rate,
      voiceURI,
    });
  }, [autoReadAloud, rate, voiceURI]);

  const stop = useCallback(() => {
    activeUtteranceRef.current = null;
    isSpeakingRef.current = false;
    setIsSpeaking(false);
    cancelSpeech();
  }, []);

  // Always cancel active speech on unmount so audio never leaks after navigation.
  useEffect(() => {
    return () => {
      activeUtteranceRef.current = null;
      cancelSpeech();
    };
  }, []);

  const speak = useCallback((markdownText: string): boolean => {
    if (!isSpeechSynthesisSupported()) return false;
    const cleanText = stripMarkdownForSpeech(markdownText);
    if (!cleanText) {
      activeUtteranceRef.current = null;
      isSpeakingRef.current = false;
      setIsSpeaking(false);
      cancelSpeech();
      return false;
    }

    cancelSpeech();

    try {
      const utterance = new SpeechSynthesisUtterance(cleanText);
      utterance.rate = normalizeReadAloudRate(rateRef.current);

      const selectedURI = voiceURIRef.current;
      if (selectedURI) {
        const available =
          voicesRef.current.length > 0
            ? voicesRef.current
            : getSpeechSynthesisVoices();
        const match = available.find((v) => v.voiceURI === selectedURI);
        if (match) {
          utterance.voice = match;
        }
      }

      activeUtteranceRef.current = utterance;
      isSpeakingRef.current = true;
      setIsSpeaking(true);

      utterance.onstart = () => {
        if (activeUtteranceRef.current !== utterance) return;
        isSpeakingRef.current = true;
        setIsSpeaking(true);
      };
      utterance.onend = () => {
        if (activeUtteranceRef.current !== utterance) return;
        activeUtteranceRef.current = null;
        isSpeakingRef.current = false;
        setIsSpeaking(false);
      };
      utterance.onerror = () => {
        if (activeUtteranceRef.current !== utterance) return;
        activeUtteranceRef.current = null;
        isSpeakingRef.current = false;
        setIsSpeaking(false);
      };

      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      activeUtteranceRef.current = null;
      isSpeakingRef.current = false;
      setIsSpeaking(false);
      return false;
    }
  }, []);

  const toggleSpeak = useCallback(
    (markdownText: string) => {
      if (isSpeakingRef.current) {
        stop();
      } else {
        speak(markdownText);
      }
    },
    [speak, stop],
  );

  const setAutoReadAloud = useCallback((enabled: boolean) => {
    setAutoReadAloudState(Boolean(enabled));
  }, []);

  const setRate = useCallback((nextRate: number) => {
    setRateState(normalizeReadAloudRate(nextRate));
  }, []);

  const setVoiceURI = useCallback((uri: string) => {
    setVoiceURIState(uri);
  }, []);

  return useMemo(
    () => ({
      isSupported,
      isSpeaking,
      voices,
      autoReadAloud,
      setAutoReadAloud,
      rate,
      setRate,
      voiceURI,
      setVoiceURI,
      speak,
      stop,
      toggleSpeak,
    }),
    [
      isSupported,
      isSpeaking,
      voices,
      autoReadAloud,
      setAutoReadAloud,
      rate,
      setRate,
      voiceURI,
      setVoiceURI,
      speak,
      stop,
      toggleSpeak,
    ],
  );
}
