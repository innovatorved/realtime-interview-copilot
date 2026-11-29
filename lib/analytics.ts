import posthog from "posthog-js";

/**
 * Provider-agnostic product analytics wrapper.
 *
 * All product/UI analytics events across the app route through this module so
 * switching analytics providers (e.g. PostHog -> Mixpanel/Amplitude/Umami)
 * requires editing only this file and the provider initializer.
 *
 * Every function is safe to call in SSR or when analytics is disabled; errors
 * are swallowed so telemetry can never break user flows.
 */

export type AnalyticsProperties = Record<string, unknown>;

export function trackAnalyticsEvent(
  event: string,
  properties?: AnalyticsProperties,
): void {
  if (typeof window === "undefined") return;
  try {
    posthog.capture(event, properties);
  } catch {
    // Analytics must never break app flows.
  }
}

export function trackAnalyticsException(
  error: unknown,
  properties?: AnalyticsProperties,
): void {
  if (typeof window === "undefined") return;
  try {
    posthog.captureException(error, properties);
  } catch {
    // Analytics must never break app flows.
  }
}

export function identifyAnalyticsUser(
  distinctId: string,
  properties?: AnalyticsProperties,
): void {
  if (typeof window === "undefined" || !distinctId) return;
  try {
    posthog.identify(distinctId, properties);
  } catch {
    // Analytics must never break app flows.
  }
}

export function registerAnalyticsProperties(
  properties: AnalyticsProperties,
): void {
  if (typeof window === "undefined") return;
  try {
    posthog.register(properties);
  } catch {
    // Analytics must never break app flows.
  }
}

export function resetAnalyticsUser(): void {
  if (typeof window === "undefined") return;
  try {
    posthog.reset(true);
  } catch {
    // Analytics must never break app flows.
  }
}
