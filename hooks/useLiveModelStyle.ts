"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type ByokStatus,
  getByokStatus,
  type SavedLlmProviderStatus,
  setByok,
} from "@/lib/byok-local";
import {
  DEFAULT_RESPONSE_PREFERENCES,
  RESPONSE_PREFERENCES_UPDATED_EVENT,
  type ResponsePreferences,
  readResponsePreferences,
  writeResponsePreferences,
} from "@/lib/prompt-storage";

const RESPONSE_PREFERENCES_STORAGE_KEY = "rcl-response-preferences";

export function resolveActiveModelLabel(
  status: ByokStatus | null,
  savedProviders: SavedLlmProviderStatus[],
  activeProviderId: string | null,
): string {
  const activeProvider =
    (activeProviderId
      ? savedProviders.find((p) => p.id === activeProviderId)
      : undefined) ?? savedProviders[0];
  if (activeProvider) {
    return (
      activeProvider.modelName.trim() || activeProvider.name.trim() || "Model"
    );
  }
  const legacyModel = status?.openai?.modelName?.trim();
  if (legacyModel) return legacyModel;
  return "Model";
}

export function useLiveModelStyle() {
  const [byokStatus, setByokStatus] = useState<ByokStatus | null>(null);
  const [preferences, setPreferences] = useState<ResponsePreferences>(
    DEFAULT_RESPONSE_PREFERENCES,
  );
  const [switchingProviderId, setSwitchingProviderId] = useState<string | null>(
    null,
  );
  const [providerError, setProviderError] = useState<string | null>(null);

  const refreshByok = useCallback(async () => {
    try {
      const next = await getByokStatus();
      setByokStatus(next);
    } catch {
      /* ignore read errors */
    }
  }, []);

  const refreshPreferences = useCallback(() => {
    setPreferences(readResponsePreferences());
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    void refreshByok();
    refreshPreferences();

    const onByokUpdated = () => {
      void refreshByok();
    };
    const onPreferencesUpdated = () => {
      refreshPreferences();
    };
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === RESPONSE_PREFERENCES_STORAGE_KEY
      ) {
        refreshPreferences();
      }
    };

    window.addEventListener("byok:updated", onByokUpdated);
    window.addEventListener(
      RESPONSE_PREFERENCES_UPDATED_EVENT,
      onPreferencesUpdated,
    );
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("byok:updated", onByokUpdated);
      window.removeEventListener(
        RESPONSE_PREFERENCES_UPDATED_EVENT,
        onPreferencesUpdated,
      );
      window.removeEventListener("storage", onStorage);
    };
  }, [refreshByok, refreshPreferences]);

  const savedProviders = useMemo(
    () => byokStatus?.llmProviders ?? [],
    [byokStatus],
  );
  const activeProviderId = byokStatus?.activeLlmProviderId ?? null;

  const activeModelLabel = useMemo(
    () => resolveActiveModelLabel(byokStatus, savedProviders, activeProviderId),
    [activeProviderId, byokStatus, savedProviders],
  );

  const selectProvider = useCallback(
    async (providerId: string) => {
      if (
        !providerId ||
        providerId === activeProviderId ||
        switchingProviderId
      ) {
        return;
      }
      setProviderError(null);
      setSwitchingProviderId(providerId);
      try {
        const res = await setByok({ activeLlmProviderId: providerId });
        if (!res.ok) {
          setProviderError(res.error);
        } else {
          setByokStatus(res.status);
        }
      } catch (err) {
        setProviderError(err instanceof Error ? err.message : String(err));
      } finally {
        setSwitchingProviderId(null);
      }
    },
    [activeProviderId, switchingProviderId],
  );

  const updatePreferences = useCallback(
    (patch: Partial<ResponsePreferences>) => {
      setPreferences((prev) => {
        const next: ResponsePreferences = { ...prev, ...patch };
        writeResponsePreferences(next);
        return next;
      });
    },
    [],
  );

  return {
    byokStatus,
    savedProviders,
    activeProviderId,
    activeModelLabel,
    preferences,
    switchingProviderId,
    providerError,
    selectProvider,
    updatePreferences,
  };
}
