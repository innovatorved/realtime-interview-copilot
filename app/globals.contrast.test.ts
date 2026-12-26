import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Oklch {
  l: number;
  c: number;
  h: number;
  alpha: number;
}

function parseOklch(value: string): Oklch {
  const match = value
    .trim()
    .match(
      /^oklch\(\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+%?))?\s*\)$/,
    );
  if (!match) {
    throw new Error(`Invalid OKLCH value: ${value}`);
  }
  const l = Number.parseFloat(match[1]);
  const c = Number.parseFloat(match[2]);
  const h = Number.parseFloat(match[3]);
  let alpha = 1;
  if (match[4]) {
    alpha = match[4].endsWith("%")
      ? Number.parseFloat(match[4]) / 100
      : Number.parseFloat(match[4]);
  }
  return { l, c, h, alpha };
}

function oklchToSrgb({ l, c, h }: Oklch): Rgb {
  const hRad = (h * Math.PI) / 180;
  const a = c * Math.cos(hRad);
  const b = c * Math.sin(hRad);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const linR = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const linG = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const linB = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  const encode = (x: number) => {
    const clamped = Math.min(1, Math.max(0, x));
    return clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * clamped ** (1 / 2.4) - 0.055;
  };

  return { r: encode(linR), g: encode(linG), b: encode(linB) };
}

function parseHex(hex: string): Rgb {
  const clean = hex.replace("#", "");
  return {
    r: Number.parseInt(clean.slice(0, 2), 16) / 255,
    g: Number.parseInt(clean.slice(2, 4), 16) / 255,
    b: Number.parseInt(clean.slice(4, 6), 16) / 255,
  };
}

function composite(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function relativeLuminance({ r, g, b }: Rgb): number {
  const linearize = (c: number) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractBlockTokens(
  css: string,
  blockName: string,
): Map<string, string> {
  const escaped = blockName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const blockMatch = css.match(
    new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`),
  );
  if (!blockMatch) {
    throw new Error(`Could not find ${blockName} block in globals.css`);
  }
  const map = new Map<string, string>();
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/g;
  for (const m of blockMatch[1].matchAll(re)) {
    map.set(m[1], m[2].trim());
  }
  return map;
}

describe("OKLCH design tokens WCAG 2.2 AA contrast", () => {
  const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
  const rootTokens = extractBlockTokens(css, ":root");
  const themeTokens = extractBlockTokens(css, "@theme");

  const resolveColor = (tokenName: string, backdrop?: Rgb): Rgb => {
    const raw = themeTokens.get(`--color-${tokenName}`);
    if (!raw) throw new Error(`Missing @theme token --color-${tokenName}`);
    const parsed = parseOklch(raw);
    const srgb = oklchToSrgb(parsed);
    if (parsed.alpha < 1) {
      if (!backdrop) {
        throw new Error(
          `Token ${tokenName} has alpha < 1 and needs a backdrop`,
        );
      }
      return composite(srgb, parsed.alpha, backdrop);
    }
    return srgb;
  };

  it(":root and @theme color tokens stay synchronized", () => {
    for (const [rootKey, rootValue] of rootTokens.entries()) {
      if (!rootValue.startsWith("oklch(")) continue;
      const themeKey = `--color-${rootKey.slice(2)}`;
      assert.equal(themeTokens.get(themeKey), rootValue);
    }
  });

  it("all 23 OKLCH token pairs meet WCAG 2.2 AA contrast thresholds", () => {
    const surfaceBase = resolveColor("surface-base");
    const surfaceRaised = resolveColor("surface-raised");
    const surfaceElevated = resolveColor("surface-elevated");
    const surfaceOverlay = resolveColor("surface-overlay");
    const surfaceInset = resolveColor("surface-inset");

    const textPairs: Array<[string, Rgb, Rgb, number]> = [
      [
        "text-primary on surface-base",
        resolveColor("text-primary"),
        surfaceBase,
        4.5,
      ],
      [
        "text-primary on surface-raised",
        resolveColor("text-primary"),
        surfaceRaised,
        4.5,
      ],
      [
        "text-primary on surface-overlay",
        resolveColor("text-primary"),
        surfaceOverlay,
        4.5,
      ],
      [
        "text-secondary on surface-base",
        resolveColor("text-secondary"),
        surfaceBase,
        4.5,
      ],
      [
        "text-secondary on surface-raised",
        resolveColor("text-secondary"),
        surfaceRaised,
        4.5,
      ],
      [
        "text-secondary on surface-overlay",
        resolveColor("text-secondary"),
        surfaceOverlay,
        4.5,
      ],
      [
        "text-tertiary on surface-inset",
        resolveColor("text-tertiary"),
        surfaceInset,
        4.5,
      ],
      [
        "text-tertiary on surface-base",
        resolveColor("text-tertiary"),
        surfaceBase,
        4.5,
      ],
      [
        "text-tertiary on surface-raised",
        resolveColor("text-tertiary"),
        surfaceRaised,
        4.5,
      ],
      [
        "text-tertiary on surface-elevated",
        resolveColor("text-tertiary"),
        surfaceElevated,
        4.5,
      ],
      [
        "text-tertiary on surface-overlay",
        resolveColor("text-tertiary"),
        surfaceOverlay,
        4.5,
      ],
      [
        "accent-foreground on accent",
        resolveColor("accent-foreground"),
        resolveColor("accent"),
        4.5,
      ],
      [
        "accent-foreground on accent-hover",
        resolveColor("accent-foreground"),
        resolveColor("accent-hover"),
        4.5,
      ],
      [
        "accent-foreground on destructive",
        resolveColor("accent-foreground"),
        resolveColor("destructive"),
        4.5,
      ],
      [
        "accent-text on surface-raised",
        resolveColor("accent-text"),
        surfaceRaised,
        4.5,
      ],
      [
        "destructive on surface-raised",
        resolveColor("destructive"),
        surfaceRaised,
        4.5,
      ],
      [
        "destructive on destructive-muted over surface-raised",
        resolveColor("destructive"),
        resolveColor("destructive-muted", surfaceRaised),
        4.5,
      ],
    ];

    const nonTextPairs: Array<[string, Rgb, Rgb, number]> = [
      [
        "border-default on surface-base",
        resolveColor("border-default", surfaceBase),
        surfaceBase,
        3.0,
      ],
      [
        "border-default on surface-raised",
        resolveColor("border-default", surfaceRaised),
        surfaceRaised,
        3.0,
      ],
      [
        "border-default on surface-elevated",
        resolveColor("border-default", surfaceElevated),
        surfaceElevated,
        3.0,
      ],
      [
        "border-strong on surface-elevated",
        resolveColor("border-strong", surfaceElevated),
        surfaceElevated,
        3.0,
      ],
      [
        "ring on surface-base",
        resolveColor("ring", surfaceBase),
        surfaceBase,
        3.0,
      ],
      [
        "ring on surface-raised",
        resolveColor("ring", surfaceRaised),
        surfaceRaised,
        3.0,
      ],
    ];

    const allPairs = [...textPairs, ...nonTextPairs];
    assert.equal(allPairs.length, 23);

    for (const [label, fg, bg, minRatio] of allPairs) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= minRatio,
        `${label} contrast (${ratio.toFixed(2)}:1) must be >= ${minRatio}:1`,
      );
    }
  });

  it("global-error reload button meets WCAG 2.2 AA text and focus contrast", () => {
    const fg = parseHex("#0b0906");
    const bg = parseHex("#3c9a6a");
    const focusOutline = parseHex("#53a070");
    const cardBg = parseHex("#22201d");

    assert.ok(
      contrastRatio(fg, bg) >= 4.5,
      `Reload button text contrast (${contrastRatio(fg, bg).toFixed(2)}:1) must be >= 4.5:1`,
    );
    assert.ok(
      contrastRatio(focusOutline, cardBg) >= 3.0,
      `Reload button focus outline contrast (${contrastRatio(focusOutline, cardBg).toFixed(2)}:1) must be >= 3.0:1`,
    );
  });
});
