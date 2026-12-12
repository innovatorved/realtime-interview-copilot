import { app } from "electron";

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

const packagedConfig = app.isPackaged ? loadPackagedPostHogConfig() : {};
const token =
  process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN ||
  process.env.NEXT_PUBLIC_POSTHOG_KEY ||
  packagedConfig.token;
const host =
  process.env.NEXT_PUBLIC_POSTHOG_HOST ||
  packagedConfig.host ||
  "https://eu.i.posthog.com";
const logsEndpoint = token ? `${host.replace(/\/$/, "")}/i/v1/logs` : null;

if (!logsEndpoint && !app.isPackaged) {
  console.warn(
    "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes desktop lifecycle logs to be skipped.",
  );
}

type DesktopLifecycleEvent =
  | "desktop_app_ready"
  | "desktop_window_loaded"
  | "desktop_app_quitting";

const lifecycleMessages: Record<DesktopLifecycleEvent, string> = {
  desktop_app_ready: "Desktop application ready",
  desktop_window_loaded: "Desktop window loaded",
  desktop_app_quitting: "Desktop application quitting",
};

interface OtlpLogRecord {
  timeUnixNano: string;
  severityNumber: number;
  severityText: string;
  body: { stringValue: string };
  attributes: Array<{
    key: string;
    value: { stringValue?: string; boolValue?: boolean };
  }>;
}

const pendingRecords: OtlpLogRecord[] = [];
const inflightFlushes = new Set<Promise<void>>();

function toOtlpAttributes(
  attrs: Record<string, boolean | string>,
): OtlpLogRecord["attributes"] {
  return Object.entries(attrs).map(([key, val]) => ({
    key,
    value: typeof val === "boolean" ? { boolValue: val } : { stringValue: val },
  }));
}

function flushRecords(timeoutMs = 1500): Promise<void> {
  if (!logsEndpoint || !token || pendingRecords.length === 0) {
    return Promise.resolve();
  }
  const batch = pendingRecords.splice(0, pendingRecords.length);
  const payload = {
    resourceLogs: [
      {
        resource: {
          attributes: [
            {
              key: "service.name",
              value: { stringValue: "realtime-interview-copilot-desktop" },
            },
          ],
        },
        scopeLogs: [
          {
            scope: { name: "posthog-desktop-lifecycle" },
            logRecords: batch,
          },
        ],
      },
    ],
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const req = fetch(logsEndpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: controller.signal,
  })
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      clearTimeout(timer);
      inflightFlushes.delete(req);
    });

  inflightFlushes.add(req);
  return req;
}

export function logDesktopLifecycle(
  event: DesktopLifecycleEvent,
  attributes: Record<string, boolean | string> = {},
): void {
  if (!logsEndpoint) return;
  pendingRecords.push({
    timeUnixNano: `${Date.now()}000000`,
    severityNumber: 9, // OTLP SeverityNumber.INFO
    severityText: "INFO",
    body: { stringValue: lifecycleMessages[event] },
    attributes: toOtlpAttributes({ event, ...attributes }),
  });
  // Flush immediately for non-quitting events so logs appear right away.
  if (event !== "desktop_app_quitting") {
    void flushRecords(4000);
  }
}

let shutdownPromise: Promise<void> | null = null;

export function shutdownPostHogLogs(): Promise<void> {
  if (!logsEndpoint) return Promise.resolve();
  if (!shutdownPromise) {
    void flushRecords(1500);
    const all = Promise.all(Array.from(inflightFlushes)).then(() => undefined);
    shutdownPromise = new Promise((resolve) => {
      const timeout = setTimeout(resolve, 1500);
      void all.finally(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
  return shutdownPromise;
}
