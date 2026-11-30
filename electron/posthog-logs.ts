import { SeverityNumber } from "@opentelemetry/api-logs";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchLogRecordProcessor, LoggerProvider } from "@opentelemetry/sdk-logs";

interface PackagedPostHogConfig {
  token?: string;
  host?: string;
}

function loadPackagedPostHogConfig(): PackagedPostHogConfig {
  try {
    // Generated at packaging time by scripts/apply-app-constants.js.
    return require("./posthog-config.js") as PackagedPostHogConfig;
  } catch {
    return {};
  }
}

const packagedConfig = loadPackagedPostHogConfig();
const token =
  process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN ||
  process.env.NEXT_PUBLIC_POSTHOG_KEY ||
  packagedConfig.token;
const host =
  process.env.NEXT_PUBLIC_POSTHOG_HOST ||
  packagedConfig.host ||
  "https://eu.i.posthog.com";

const loggerProvider =
  token && host
    ? new LoggerProvider({
        resource: resourceFromAttributes({
          "service.name": "realtime-interview-copilot-desktop",
        }),
        processors: [
          new BatchLogRecordProcessor({
            exporter: new OTLPLogExporter({
              url: `${host.replace(/\/$/, "")}/i/v1/logs`,
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
              },
            }),
          }),
        ],
      })
    : null;

if (!loggerProvider && process.env.NODE_ENV !== "production") {
  const missingVariable = token
    ? "NEXT_PUBLIC_POSTHOG_HOST"
    : "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN";
  console.warn(
    `${missingVariable} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${missingVariable} is configured`,
  );
}

const logger = loggerProvider?.getLogger("posthog-desktop-lifecycle");

type DesktopLifecycleEvent =
  | "desktop_app_ready"
  | "desktop_window_loaded"
  | "desktop_app_quitting";

const lifecycleMessages: Record<DesktopLifecycleEvent, string> = {
  desktop_app_ready: "Desktop application ready",
  desktop_window_loaded: "Desktop window loaded",
  desktop_app_quitting: "Desktop application quitting",
};

export function logDesktopLifecycle(
  event: DesktopLifecycleEvent,
  attributes: Record<string, boolean | string> = {},
): void {
  logger?.emit({
    body: lifecycleMessages[event],
    severityNumber: SeverityNumber.INFO,
    severityText: "INFO",
    attributes: { event, ...attributes },
  });
}

let shutdownPromise: Promise<void> | null = null;

export function shutdownPostHogLogs(): Promise<void> {
  if (!loggerProvider) return Promise.resolve();
  if (!shutdownPromise) {
    shutdownPromise = new Promise((resolve) => {
      const timeout = setTimeout(resolve, 3000);
      void loggerProvider
        .shutdown()
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(timeout);
          resolve();
        });
    });
  }
  return shutdownPromise;
}
