/**
 * Pure stealth preference helpers shared by Electron main/window state and unit tests.
 */

export function resolveSkipTaskbar(
  platform: string = process.platform,
  persisted?: boolean,
): boolean {
  if (typeof persisted === "boolean") {
    return persisted;
  }
  return platform === "win32";
}
