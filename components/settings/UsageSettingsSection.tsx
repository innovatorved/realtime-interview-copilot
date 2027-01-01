"use client";

import {
  AlertTriangle,
  BarChart3,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { openExternalUrl } from "@/lib/browser-utils";
import type { ByokStatus } from "@/lib/byok-local";
import { ricFetch } from "@/lib/ric-fetch";
import {
  type CustomRateMap,
  densifyTimeseries,
  estimateRowCost,
  estimateTotalCost,
  formatAudioMinutes,
  formatUsdEstimate,
  getDefaultModelRate,
  getProviderBillingLinks,
  getProviderDisplayName,
  getRateKey,
  isLocalHost,
  isSttAction,
  loadCustomRates,
  resetCustomRates,
  resolveModelRate,
  saveCustomRates,
  USAGE_WINDOWS,
  type UsageMeResponse,
  type UsagePerModelRow,
  type UsageWindow,
} from "@/lib/usage-cost";
import { cn } from "@/lib/utils";

interface UsageSettingsSectionProps {
  status: ByokStatus | null;
}

function getErrorCountLabel(errors: number): string {
  return errors === 1 ? "1 error" : `${errors.toLocaleString()} errors`;
}

function getRequestsOrAudioLabel(row: UsagePerModelRow): string {
  if (isSttAction(row.action)) {
    return formatAudioMinutes(row.audioSeconds);
  }
  return row.events === 1
    ? "1 request"
    : `${row.events.toLocaleString()} requests`;
}

function pickAxisLabelIndices(count: number): number[] {
  if (count <= 1) return [0];
  if (count <= 5) return Array.from({ length: count }, (_, i) => i);
  const last = count - 1;
  return [
    0,
    Math.round(last * 0.25),
    Math.round(last * 0.5),
    Math.round(last * 0.75),
    last,
  ];
}

export function UsageSettingsSection({ status }: UsageSettingsSectionProps) {
  const [windowKey, setWindowKey] = useState<UsageWindow>("30d");
  const [data, setData] = useState<UsageMeResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [customRates, setCustomRates] = useState<CustomRateMap>(() =>
    loadCustomRates(),
  );
  const [rateModalOpen, setRateModalOpen] = useState<boolean>(false);
  const requestSeqRef = useRef(0);

  const fetchUsage = useCallback(async (targetWindow: UsageWindow) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await ricFetch(`/api/usage/me?window=${targetWindow}`);
      if (seq !== requestSeqRef.current) return;
      if (!res.ok) {
        let message = `Could not load usage (${res.status})`;
        try {
          const errJson = (await res.json()) as { error?: string };
          if (typeof errJson?.error === "string" && errJson.error.trim()) {
            message = errJson.error;
          }
        } catch {
          // Non-JSON error body.
        }
        setError(message);
        return;
      }
      const payload = (await res.json()) as UsageMeResponse;
      if (seq !== requestSeqRef.current) return;
      setData(payload);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(
        err instanceof Error
          ? err.message
          : "Network error while loading usage telemetry.",
      );
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchUsage(windowKey);
  }, [fetchUsage, windowKey]);

  const perModel = useMemo(() => data?.perModel ?? [], [data]);
  const estimatedSpend = useMemo(
    () => estimateTotalCost(perModel, customRates),
    [perModel, customRates],
  );

  const completionsCount = useMemo(() => {
    if (!data) return 0;
    if (typeof data.totals.completions === "number") {
      return data.totals.completions;
    }
    const compAction = data.perAction.find((a) => a.action === "completion");
    return compAction ? Number(compAction.events ?? 0) : 0;
  }, [data]);

  const audioSeconds = useMemo(() => {
    if (!data) return 0;
    if (typeof data.audioSeconds === "number") return data.audioSeconds;
    if (typeof data.totals.audioSeconds === "number") {
      return data.totals.audioSeconds;
    }
    return perModel.reduce((sum, r) => sum + Number(r.audioSeconds ?? 0), 0);
  }, [data, perModel]);

  const errorsCount = data ? Number(data.totals.errors ?? 0) : 0;
  const totalEvents = data ? Number(data.totals.events ?? 0) : 0;
  const errorRatePct =
    totalEvents > 0 && errorsCount > 0
      ? `${((errorsCount / totalEvents) * 100).toFixed(1)}%`
      : null;

  const isEmpty =
    !loading &&
    !error &&
    data !== null &&
    completionsCount === 0 &&
    audioSeconds === 0 &&
    perModel.length === 0;

  const buckets = useMemo(() => {
    if (!data) return [];
    return densifyTimeseries(
      data.since,
      data.bucketSeconds,
      data.window,
      data.timeseries ?? [],
    );
  }, [data]);

  const maxCompletions = useMemo(
    () => Math.max(1, ...buckets.map((b) => b.completions)),
    [buckets],
  );
  const maxAudioMinutes = useMemo(
    () => Math.max(1, ...buckets.map((b) => b.audioMinutes)),
    [buckets],
  );

  const axisLabels = useMemo(() => {
    const indices = pickAxisLabelIndices(buckets.length);
    return indices.map((idx) => buckets[idx]?.label ?? "").filter(Boolean);
  }, [buckets]);

  const billingLinks = useMemo(
    () => getProviderBillingLinks(status, perModel),
    [status, perModel],
  );

  const activeWindowMeta =
    USAGE_WINDOWS.find((w) => w.id === windowKey) ?? USAGE_WINDOWS[2];

  const hasCustomRates = Object.keys(customRates).length > 0;

  const handleUpdateRate = (
    row: UsagePerModelRow,
    field:
      | "inputPerMillionTokens"
      | "outputPerMillionTokens"
      | "audioPerMinute",
    rawValue: string,
  ) => {
    const parsed = rawValue.trim() === "" ? 0 : Number(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    const key = getRateKey(row);
    setCustomRates((prev) => {
      const current = prev[key] ?? getDefaultModelRate(row);
      const next: CustomRateMap = {
        ...prev,
        [key]: {
          ...current,
          [field]: parsed,
        },
      };
      saveCustomRates(next);
      return next;
    });
  };

  const handleResetRates = () => {
    resetCustomRates();
    setCustomRates({});
  };

  return (
    <section className="w-full space-y-5">
      {/* Header Row */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-xl font-semibold tracking-[-0.02em] text-text-primary sm:text-2xl">
            Usage &amp; Spend
          </h2>
          <p className="text-xs text-text-secondary sm:text-[13px]">
            Estimated BYOK usage across your configured providers
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="tablist"
            aria-label="Time window"
            className="inline-flex items-center rounded-lg border border-border-default bg-surface-raised p-0.5"
          >
            {USAGE_WINDOWS.map((w) => {
              const selected = windowKey === w.id;
              return (
                <button
                  key={w.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setWindowKey(w.id)}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition-colors",
                    selected
                      ? "border border-border-default/60 bg-surface-active text-text-primary"
                      : "border border-transparent text-text-secondary hover:text-text-primary",
                  )}
                >
                  {w.label}
                </button>
              );
            })}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void fetchUsage(windowKey)}
            className="cursor-pointer gap-1.5"
          >
            <RefreshCw
              className={cn(
                "h-3.5 w-3.5 text-text-secondary",
                loading && "animate-spin",
              )}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </Button>
        </div>
      </header>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive-muted px-4 py-3 text-xs text-destructive"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void fetchUsage(windowKey)}
            className="cursor-pointer border-destructive/40 text-destructive hover:bg-destructive/15"
          >
            Retry
          </Button>
        </div>
      )}

      {/* Loading Skeleton (initial load when no data yet) */}
      {loading && data === null && !error && (
        <div
          aria-busy="true"
          aria-label="Loading usage data"
          className="space-y-5"
        >
          <div className="grid grid-cols-2 divide-y divide-border-subtle rounded-xl border border-border-default bg-surface-raised sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            {["spend", "completions", "audio", "errors"].map((key) => (
              <div key={key} className="space-y-2 p-4">
                <div className="animate-skeleton h-3 w-20 rounded" />
                <div className="animate-skeleton h-6 w-16 rounded" />
              </div>
            ))}
          </div>
          <div className="space-y-4 rounded-xl border border-border-default bg-surface-raised p-5">
            <div className="animate-skeleton h-4 w-36 rounded" />
            <div className="animate-skeleton h-32 w-full rounded" />
          </div>
          <div className="space-y-3 rounded-xl border border-border-default bg-surface-raised p-5">
            <div className="animate-skeleton h-4 w-40 rounded" />
            <div className="animate-skeleton h-24 w-full rounded" />
          </div>
        </div>
      )}

      {/* Empty State */}
      {isEmpty && (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border-default bg-surface-raised px-6 py-12 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-text-tertiary">
            <BarChart3 className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-text-primary">
              No usage recorded for this window
            </h3>
            <p className="max-w-md text-xs leading-relaxed text-text-secondary">
              Usage appears here after your first AI completion or transcription
              session. Only metadata counts (model, character counts, audio
              duration, and error status) are recorded — never your API keys,
              prompts, or transcripts.
            </p>
          </div>
        </div>
      )}

      {/* Populated Dashboard */}
      {data !== null && !isEmpty && (
        <>
          {/* Unified Horizontal Summary Strip */}
          <section
            aria-label="Usage summary"
            className={cn(
              "grid grid-cols-2 divide-y divide-border-subtle rounded-xl border border-border-default bg-surface-raised sm:grid-cols-4 sm:divide-x sm:divide-y-0",
              loading && "opacity-70 transition-opacity",
            )}
          >
            <div className="flex flex-col gap-1 p-4">
              <span className="text-xs font-medium text-text-secondary">
                Estimated spend
              </span>
              <div className="flex items-baseline gap-1.5">
                <span
                  data-testid="metric-spend"
                  className="font-mono text-xl font-medium tabular-nums text-text-primary"
                >
                  {formatUsdEstimate(estimatedSpend)}
                </span>
                <span className="font-mono text-[11px] font-medium text-text-tertiary">
                  Est.
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-1 p-4">
              <span className="text-xs font-medium text-text-secondary">
                Completions
              </span>
              <span
                data-testid="metric-completions"
                className="font-mono text-xl font-medium tabular-nums text-text-primary"
              >
                {completionsCount.toLocaleString()}
              </span>
            </div>

            <div className="flex flex-col gap-1 p-4">
              <span className="text-xs font-medium text-text-secondary">
                Audio transcribed
              </span>
              <span
                data-testid="metric-audio"
                className="font-mono text-xl font-medium tabular-nums text-text-primary"
              >
                {formatAudioMinutes(audioSeconds)}
              </span>
            </div>

            <div className="flex flex-col gap-1 p-4">
              <span className="text-xs font-medium text-text-secondary">
                Errors
              </span>
              <div className="flex items-baseline gap-2">
                <span
                  data-testid="metric-errors"
                  className={cn(
                    "font-mono text-xl font-medium tabular-nums",
                    errorsCount > 0 ? "text-warning" : "text-text-primary",
                  )}
                >
                  {errorsCount.toLocaleString()}
                </span>
                {errorRatePct && (
                  <span className="font-mono text-[11px] text-text-tertiary">
                    {errorRatePct}
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* Activity Chart Card */}
          <section
            aria-label={activeWindowMeta.chartTitle}
            className="space-y-4 rounded-xl border border-border-default bg-surface-raised p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-text-primary">
                {activeWindowMeta.chartTitle}
              </h3>
              <div className="flex items-center gap-4 text-xs text-text-secondary">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-[2px] bg-accent"
                  />
                  <span>Completions</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-[2px] border border-accent/60 bg-accent/35"
                  />
                  <span>Audio minutes</span>
                </span>
              </div>
            </div>

            <div className="relative flex h-40 flex-col justify-end pt-2">
              {/* Subtle Horizontal Gridlines */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-2 bottom-6 flex flex-col justify-between"
              >
                <div className="w-full border-b border-border-subtle" />
                <div className="w-full border-b border-border-subtle" />
                <div className="w-full border-b border-border-subtle" />
                <div className="w-full border-b border-border-default/60" />
              </div>

              {/* Paired Vertical Bars */}
              <div className="relative z-10 flex h-32 items-end justify-between gap-1 px-0.5">
                {buckets.map((bucket) => {
                  const compHeightPct =
                    bucket.completions > 0
                      ? Math.max(
                          6,
                          Math.round(
                            (bucket.completions / maxCompletions) * 100,
                          ),
                        )
                      : 0;
                  const audioHeightPct =
                    bucket.audioMinutes > 0
                      ? Math.max(
                          6,
                          Math.round(
                            (bucket.audioMinutes / maxAudioMinutes) * 100,
                          ),
                        )
                      : 0;
                  const audioLabel =
                    bucket.audioMinutes > 0 && bucket.audioMinutes < 1
                      ? "<1 min"
                      : `${Math.round(bucket.audioMinutes)} min`;

                  return (
                    <div
                      key={bucket.index}
                      className="group flex h-full flex-1 items-end gap-0.5"
                      title={`${bucket.label}: ${bucket.completions} completions, ${audioLabel} audio`}
                    >
                      <div
                        className={cn(
                          "w-full rounded-t-[2px] transition-colors duration-150",
                          compHeightPct > 0
                            ? "bg-accent group-hover:bg-accent-text"
                            : "bg-transparent",
                        )}
                        style={{ height: `${compHeightPct}%` }}
                      />
                      <div
                        className={cn(
                          "w-full rounded-t-[2px] transition-colors duration-150",
                          audioHeightPct > 0
                            ? "bg-accent/35 group-hover:bg-accent/55"
                            : "bg-transparent",
                        )}
                        style={{ height: `${audioHeightPct}%` }}
                      />
                    </div>
                  );
                })}
              </div>

              {/* X-Axis Labels */}
              <div className="flex items-center justify-between px-0.5 pt-2 font-mono text-[11px] text-text-tertiary">
                {axisLabels.map((label, idx) => (
                  <span key={`${label}-${idx}`}>{label}</span>
                ))}
              </div>
            </div>
          </section>

          {/* Breakdown by Model Table */}
          <section
            aria-label="Breakdown by model"
            className="overflow-hidden rounded-xl border border-border-default bg-surface-raised"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-3 sm:px-5">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-text-primary">
                  Breakdown by model
                </h3>
                {hasCustomRates && (
                  <span className="eco-pill eco-pill--green">Custom rates</span>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRateModalOpen(true)}
                className="cursor-pointer gap-1.5"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Edit rates</span>
              </Button>
            </div>

            {perModel.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-text-secondary">
                No per-model breakdown available for this window.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border-subtle bg-surface-elevated/60 text-xs font-medium text-text-secondary">
                      <th className="px-4 py-2.5 font-medium sm:px-5">Model</th>
                      <th className="px-4 py-2.5 font-medium sm:px-5">
                        Provider
                      </th>
                      <th className="px-4 py-2.5 font-medium sm:px-5">
                        Requests / Audio
                      </th>
                      <th className="px-4 py-2.5 font-medium sm:px-5">
                        Errors
                      </th>
                      <th className="px-4 py-2.5 text-right font-medium sm:px-5">
                        Est. cost
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle text-xs">
                    {perModel.map((row) => {
                      const rowCost = estimateRowCost(row, customRates);
                      const providerLabel = getProviderDisplayName(
                        row.provider,
                        row.host,
                      );
                      return (
                        <tr
                          key={getRateKey(row)}
                          className="transition-colors hover:bg-surface-overlay/50"
                        >
                          <td className="px-4 py-3 font-mono text-[12px] text-text-primary sm:px-5">
                            {row.model}
                          </td>
                          <td className="px-4 py-3 text-text-secondary sm:px-5">
                            {providerLabel}
                          </td>
                          <td className="px-4 py-3 font-mono text-[12px] tabular-nums text-text-primary sm:px-5">
                            {getRequestsOrAudioLabel(row)}
                          </td>
                          <td
                            className={cn(
                              "px-4 py-3 font-mono text-[12px] tabular-nums sm:px-5",
                              row.errors > 0
                                ? "text-warning"
                                : "text-text-tertiary",
                            )}
                          >
                            {getErrorCountLabel(row.errors)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-[12px] tabular-nums text-text-primary sm:px-5">
                            {formatUsdEstimate(rowCost)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {/* Footer Strip: Provider Billing Links + Estimate Disclaimer */}
      <footer className="flex flex-wrap items-center justify-between gap-3 pt-1 pb-2 text-xs text-text-tertiary">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {billingLinks.map((link) => (
            <button
              key={link.id}
              type="button"
              onClick={() => void openExternalUrl(link.url)}
              className="inline-flex cursor-pointer items-center gap-1 text-text-secondary transition-colors hover:text-text-primary"
            >
              <span>{link.label}</span>
              <ExternalLink className="h-3 w-3 opacity-75" aria-hidden="true" />
            </button>
          ))}
        </div>
        <p className="text-[11px] leading-relaxed text-text-tertiary">
          Dollar values are local estimates from character counts and audio
          duration. Actual provider invoices are authoritative.
        </p>
      </footer>

      {/* Local Rate Card Editor Modal */}
      <Modal
        isOpen={rateModalOpen}
        onClose={() => setRateModalOpen(false)}
        title="Edit local cost rates"
        size="lg"
      >
        <div className="space-y-4">
          <p className="text-xs leading-relaxed text-text-secondary">
            Adjust per-million-token or per-minute rates to match your provider
            pricing or free tiers. Changes recalculate immediately and stay in
            local storage on this device. Local Ollama hosts default to $0.00.
          </p>

          {perModel.length === 0 ? (
            <p className="rounded-lg border border-border-subtle bg-surface-inset p-3 text-xs text-text-tertiary">
              No models have recorded usage in this window yet.
            </p>
          ) : (
            <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1 custom-scrollbar">
              {perModel.map((row) => {
                const key = getRateKey(row);
                const rate = resolveModelRate(row, customRates);
                const stt = isSttAction(row.action);
                const local = isLocalHost(row.host);
                const providerLabel = getProviderDisplayName(
                  row.provider,
                  row.host,
                );

                return (
                  <div
                    key={key}
                    className="space-y-2 rounded-lg border border-border-subtle bg-surface-elevated p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-medium text-text-primary">
                          {row.model}
                        </span>
                        <span className="text-[11px] text-text-tertiary">
                          {providerLabel}
                        </span>
                      </div>
                      {local && (
                        <span className="eco-pill eco-pill--green">
                          Local · $0 default
                        </span>
                      )}
                    </div>

                    {stt ? (
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor={`rate-audio-${key}`}
                          className="w-36 shrink-0 text-[11px] text-text-secondary"
                        >
                          Audio ($ / min)
                        </label>
                        <Input
                          id={`rate-audio-${key}`}
                          type="number"
                          min="0"
                          step="0.0005"
                          value={rate.audioPerMinute}
                          onChange={(e) =>
                            handleUpdateRate(
                              row,
                              "audioPerMinute",
                              e.target.value,
                            )
                          }
                          className="h-8 font-mono text-xs"
                        />
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label
                            htmlFor={`rate-in-${key}`}
                            className="block text-[11px] text-text-secondary"
                          >
                            Input ($ / 1M tokens)
                          </label>
                          <Input
                            id={`rate-in-${key}`}
                            type="number"
                            min="0"
                            step="0.05"
                            value={rate.inputPerMillionTokens}
                            onChange={(e) =>
                              handleUpdateRate(
                                row,
                                "inputPerMillionTokens",
                                e.target.value,
                              )
                            }
                            className="h-8 font-mono text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor={`rate-out-${key}`}
                            className="block text-[11px] text-text-secondary"
                          >
                            Output ($ / 1M tokens)
                          </label>
                          <Input
                            id={`rate-out-${key}`}
                            type="number"
                            min="0"
                            step="0.05"
                            value={rate.outputPerMillionTokens}
                            onChange={(e) =>
                              handleUpdateRate(
                                row,
                                "outputPerMillionTokens",
                                e.target.value,
                              )
                            }
                            className="h-8 font-mono text-xs"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!hasCustomRates}
              onClick={handleResetRates}
              className="cursor-pointer gap-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reset to defaults</span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setRateModalOpen(false)}
              className="cursor-pointer"
            >
              Done
            </Button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
