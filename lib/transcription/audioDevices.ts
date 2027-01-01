/**
 * Helpers for persisting the selected microphone deviceId, building WebRTC
 * getUserMedia constraints, and enumerating live audio input devices.
 */

export const MIC_DEVICE_STORAGE_KEY = "copilot.micDeviceId.v1";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
  groupId: string;
  isDefault: boolean;
}

/** Normalize raw deviceId values: empty string or "default" means OS default (`null`). */
export function normalizeMicDeviceId(
  deviceId: string | null | undefined,
): string | null {
  if (typeof deviceId !== "string") return null;
  const trimmed = deviceId.trim();
  if (!trimmed || trimmed === "default") return null;
  return trimmed;
}

/** Read the persisted microphone deviceId from localStorage (SSR-safe). */
export function loadSelectedMicDeviceId(): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return normalizeMicDeviceId(localStorage.getItem(MIC_DEVICE_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Persist the selected microphone deviceId to localStorage (SSR-safe). */
export function saveSelectedMicDeviceId(deviceId: string | null): void {
  if (typeof localStorage === "undefined") return;
  const normalized = normalizeMicDeviceId(deviceId);
  try {
    if (normalized) {
      localStorage.setItem(MIC_DEVICE_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(MIC_DEVICE_STORAGE_KEY);
    }
  } catch {
    /* ignore storage quota / privacy mode errors */
  }
}

/** Build standard speech capture constraints for `getUserMedia({ audio })`. */
export function buildMicAudioConstraints(
  deviceId?: string | null,
): MediaTrackConstraints {
  const normalized = normalizeMicDeviceId(deviceId);
  return {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...(normalized ? { deviceId: { exact: normalized } } : {}),
  };
}

/** True when a `getUserMedia` error indicates the requested deviceId is no longer available. */
export function isDeviceUnavailableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === "OverconstrainedError" ||
    err.name === "ConstraintNotSatisfiedError" ||
    err.name === "NotFoundError" ||
    err.name === "DevicesNotFoundError"
  );
}

/** Enumerate available `audioinput` devices with clean fallback labels. */
export async function listAudioInputDevices(): Promise<AudioInputDevice[]> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices?.enumerateDevices
  ) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices.filter((d) => d.kind === "audioinput");
    const seen = new Set<string>();
    const result: AudioInputDevice[] = [];
    let unnamedIndex = 1;

    for (const d of audioInputs) {
      const id = d.deviceId ?? "";
      // Deduplicate by deviceId while keeping the first occurrence (often "default").
      if (seen.has(id)) continue;
      seen.add(id);

      const rawLabel = (d.label ?? "").trim();
      const isDefault = id === "default" || /^default\s*[-–—(]/i.test(rawLabel);
      const label =
        rawLabel ||
        (isDefault
          ? "System Default Microphone"
          : `Microphone ${unnamedIndex++}`);

      result.push({
        deviceId: id,
        label,
        groupId: d.groupId ?? "",
        isDefault,
      });
    }

    return result;
  } catch {
    return [];
  }
}

/**
 * Request a microphone MediaStream using the preferred deviceId, falling back
 * automatically to the OS default microphone if the saved device is unavailable.
 */
export async function acquireMicStreamWithFallback(
  preferredDeviceId: string | null,
): Promise<{
  stream: MediaStream;
  usedFallback: boolean;
}> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    throw new Error("Microphone capture is not supported in this environment.");
  }

  const normalized = normalizeMicDeviceId(preferredDeviceId);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: buildMicAudioConstraints(normalized),
      video: false,
    });
    return { stream, usedFallback: false };
  } catch (err) {
    if (normalized && isDeviceUnavailableError(err)) {
      const fallbackStream = await navigator.mediaDevices.getUserMedia({
        audio: buildMicAudioConstraints(null),
        video: false,
      });
      return { stream: fallbackStream, usedFallback: true };
    }
    throw err;
  }
}
