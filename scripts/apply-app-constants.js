#!/usr/bin/env node

// Reads lib/constant.ts → updates package.json build.productName,
// pins artifactName for stable download filenames, and rewrites macOS
// permission strings to use displayName.

const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const pkgPath = path.join(root, "package.json");
const constantPath = path.join(root, "lib/constant.ts");

const src = fs.readFileSync(constantPath, "utf8");
const match = src.match(/export const APP_DISPLAY_NAME = "([^"]+)"/);
const displayName =
  match?.[1] && match[1].length > 0 ? match[1] : "Meeting Copilot";
const descMatch = src.match(/export const APP_DESCRIPTION = "([^"]+)"/);
const description =
  descMatch?.[1] && descMatch[1].length > 0 ? descMatch[1] : undefined;

const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
if (!pkg.build) pkg.build = {};

if (description) {
  pkg.description = description;
}
pkg.build.productName = displayName;
pkg.build.artifactName = `${displayName}-\${version}-\${os}-\${arch}.\${ext}`;

if (pkg.build.mac?.extendInfo) {
  const info = pkg.build.mac.extendInfo;
  if (typeof info.NSMicrophoneUsageDescription === "string") {
    info.NSMicrophoneUsageDescription = `${displayName} uses the microphone to transcribe your voice for the Ask AI feature.`;
  }
  if (typeof info.NSCameraUsageDescription === "string") {
    info.NSCameraUsageDescription = `${displayName} does not record from the camera; this permission is requested only by macOS for media capture APIs and will not be used.`;
  }
  if (typeof info.NSAppleEventsUsageDescription === "string") {
    info.NSAppleEventsUsageDescription = `${displayName} does not script other apps; this permission is requested only by macOS for system integration.`;
  }
}

fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
console.log(
  `Applied displayName "${displayName}" to package.json build config.`,
);

const posthogToken =
  process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN ||
  process.env.NEXT_PUBLIC_POSTHOG_KEY ||
  "";
const posthogHost =
  process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://eu.i.posthog.com";
const posthogConfigPath = path.join(root, "electron/posthog-config.js");
fs.writeFileSync(
  posthogConfigPath,
  `// Auto-generated at build time by scripts/apply-app-constants.js (gitignored).\nmodule.exports = ${JSON.stringify({ token: posthogToken, host: posthogHost }, null, 2)};\n`,
);
console.log(
  `Wrote electron/posthog-config.js (PostHog ${posthogToken ? "enabled" : "disabled"}).`,
);
