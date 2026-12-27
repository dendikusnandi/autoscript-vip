export interface ThemeColors {
  accent: string;
  text: string;
  bg: string;
}

export interface ThemePreset extends ThemeColors {
  id: string;
  label: string;
}

export interface ContrastReport {
  dark: boolean;
  textOnBg: number;
  textPass: boolean;
  accentOnBg: number;
  buttonOnAccent: number;
  buttonPass: boolean;
}

export const MIN_TEXT_CONTRAST = 4.5;
export const MIN_UI_CONTRAST = 3;

export const DEFAULT_THEME: ThemeColors = { accent: '#1257d6', text: '#0f1620', bg: '#f4f6f9' };

export const THEME_PRESETS: readonly ThemePreset[] = [
  { id: 'presisi', label: 'Biru Presisi', accent: '#1257d6', text: '#0f1620', bg: '#f4f6f9' },
  { id: 'zamrud', label: 'Hijau Zamrud', accent: '#0b7a5a', text: '#10201a', bg: '#f2f7f4' },
  { id: 'toska', label: 'Toska', accent: '#0e7490', text: '#0d1c23', bg: '#f1f7f9' },
  { id: 'oranye', label: 'Oranye Bara', accent: '#c2410c', text: '#1c1410', bg: '#faf6f2' },
  { id: 'merah', label: 'Merah Anggur', accent: '#be123c', text: '#1d1216', bg: '#f9f4f6' },
  { id: 'ungu', label: 'Ungu Indigo', accent: '#5b3fd6', text: '#15122a', bg: '#f5f4fb' },
  { id: 'malam', label: 'Malam Biru', accent: '#2563eb', text: '#e8eef7', bg: '#0c1119' },
  { id: 'hutan', label: 'Hutan Gelap', accent: '#0f9d6f', text: '#e6f2ec', bg: '#0b1412' },
];

const HEX3 = /^#[0-9a-f]{3}$/;
const HEX6 = /^#[0-9a-f]{6}$/;

export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (HEX3.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  return HEX6.test(raw) ? raw : null;
}

export function hexToRgb(hex: string): [number, number, number] {
  const norm = normalizeHex(hex) ?? '#000000';
  return [parseInt(norm.slice(1, 3), 16), parseInt(norm.slice(3, 5), 16), parseInt(norm.slice(5, 7), 16)];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const part = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function linearChannel(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Campur warna a dan b; weight adalah porsi b (0 = a, 1 = b). */
export function mix(a: string, b: string, weight: number): string {
  const w = Math.max(0, Math.min(1, weight));
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar + (br - ar) * w, ag + (bg - ag) * w, ab + (bb - ab) * w);
}

export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** Geser warna ke arah hitam/putih sampai kontrasnya terhadap semua latar minimal `min`. */
export function ensureContrast(color: string, against: readonly string[], min = MIN_TEXT_CONTRAST): string {
  const worst = (c: string) => Math.min(...against.map((a) => contrastRatio(c, a)));
  if (worst(color) >= min || against.length === 0) return color;
  const target = luminance(against[0] ?? '#ffffff') > 0.4 ? '#000000' : '#ffffff';
  for (let step = 1; step <= 50; step += 1) {
    const candidate = mix(color, target, step * 0.02);
    if (worst(candidate) >= min) return candidate;
  }
  return target;
}

/** Pilih warna teks (putih/gelap) yang paling kontras di atas warna latar tertentu. */
export function pickOnColor(background: string): string {
  const candidates = ['#ffffff', '#0b1220', '#000000'];
  let best = '#ffffff';
  let bestRatio = 0;
  for (const c of candidates) {
    const ratio = contrastRatio(c, background);
    if (ratio >= MIN_TEXT_CONTRAST) return c;
    if (ratio > bestRatio) {
      best = c;
      bestRatio = ratio;
    }
  }
  return best;
}

export function parseTheme(value: unknown): ThemeColors | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  const accent = normalizeHex(rec.accent);
  const text = normalizeHex(rec.text);
  const bg = normalizeHex(rec.bg);
  if (!accent || !text || !bg) return null;
  return { accent, text, bg };
}

/** Isi field tema yang hilang dengan bawaan (untuk data lama). */
export function mergeTheme(value: unknown): ThemeColors {
  const rec = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    accent: normalizeHex(rec.accent) ?? DEFAULT_THEME.accent,
    text: normalizeHex(rec.text) ?? DEFAULT_THEME.text,
    bg: normalizeHex(rec.bg) ?? DEFAULT_THEME.bg,
  };
}

export function themeContrast(theme: ThemeColors): ContrastReport {
  const textOnBg = contrastRatio(theme.text, theme.bg);
  const onAccent = pickOnColor(theme.accent);
  const buttonOnAccent = contrastRatio(onAccent, theme.accent);
  return {
    dark: luminance(theme.bg) < 0.35,
    textOnBg,
    textPass: textOnBg >= MIN_TEXT_CONTRAST,
    accentOnBg: contrastRatio(theme.accent, theme.bg),
    buttonOnAccent,
    buttonPass: buttonOnAccent >= MIN_TEXT_CONTRAST,
  };
}

export function formatRatio(ratio: number): string {
  return `${ratio.toFixed(2).replace('.', ',')}:1`;
}

/** Semua variabel CSS yang diturunkan dari tiga warna tema. */
export function themeToTokens(theme: ThemeColors): Record<string, string> {
  const accent = normalizeHex(theme.accent) ?? DEFAULT_THEME.accent;
  const textRaw = normalizeHex(theme.text) ?? DEFAULT_THEME.text;
  const bg = normalizeHex(theme.bg) ?? DEFAULT_THEME.bg;
  const dark = luminance(bg) < 0.35;

  const surface = dark ? mix(bg, '#ffffff', 0.07) : mix(bg, '#ffffff', 0.86);
  const surface2 = dark ? mix(surface, '#ffffff', 0.04) : mix(bg, '#ffffff', 0.46);
  const border = dark ? mix(bg, '#ffffff', 0.16) : mix(surface, textRaw, 0.1);
  const borderStrong = dark ? mix(bg, '#ffffff', 0.28) : mix(surface, textRaw, 0.22);
  const heading = dark ? mix(textRaw, '#ffffff', 0.12) : mix(textRaw, '#000000', 0.08);
  const surfaces = [bg, surface, surface2];

  const text = ensureContrast(textRaw, surfaces);
  const text2 = ensureContrast(mix(textRaw, bg, dark ? 0.12 : 0.14), surfaces);
  const muted = ensureContrast(mix(textRaw, bg, 0.36), surfaces);

  const onAccent = pickOnColor(accent);
  const hoverCandidate = dark ? mix(accent, '#ffffff', 0.12) : mix(accent, '#000000', 0.12);
  const accentHover = contrastRatio(hoverCandidate, onAccent) >= MIN_TEXT_CONTRAST ? hoverCandidate : accent;
  const accentSoft = dark ? mix(surface, accent, 0.16) : mix(surface, accent, 0.1);
  const accentBorder = dark ? mix(surface, accent, 0.42) : mix(surface, accent, 0.34);
  const accentInk = ensureContrast(accent, [...surfaces, accentSoft]);

  const successBg = dark ? mix(surface, '#10b981', 0.14) : '#ecfdf5';
  const successBorder = dark ? mix(surface, '#34d399', 0.42) : '#a7f3d0';
  const success = ensureContrast(dark ? '#34d399' : '#047857', [successBg, surface]);

  const warnBg = dark ? mix(surface, '#f59e0b', 0.14) : '#fffbeb';
  const warnBorder = dark ? mix(surface, '#fbbf24', 0.42) : '#fde68a';
  const warn = ensureContrast(dark ? '#fbbf24' : '#92400e', [warnBg, surface]);

  const dangerBg = dark ? mix(surface, '#ef4444', 0.14) : '#fef2f2';
  const dangerBorder = dark ? mix(surface, '#f87171', 0.42) : '#fecaca';
  const danger = ensureContrast(dark ? '#f87171' : '#b91c1c', [dangerBg, surface]);

  const cfBg = dark ? mix(surface, '#f97316', 0.14) : '#fff7ed';
  const cfBorder = dark ? mix(surface, '#fb923c', 0.42) : '#fed7aa';
  const cf = ensureContrast(dark ? '#fb923c' : '#c2410c', [cfBg, surface]);

  const codeBg = '#0b1220';
  const codeSurface = '#131c31';
  const codeAccent = ensureContrast(accent, [codeBg, codeSurface]);

  return {
    '--bg': bg,
    '--surface': surface,
    '--surface-2': surface2,
    '--border': border,
    '--border-strong': borderStrong,
    '--text': text,
    '--text-2': text2,
    '--muted': muted,
    '--heading': heading,
    '--accent': accent,
    '--accent-hover': accentHover,
    '--accent-ink': accentInk,
    '--accent-soft': accentSoft,
    '--accent-border': accentBorder,
    '--accent-ring': withAlpha(accent, dark ? 0.45 : 0.3),
    '--accent-glow': withAlpha(accent, dark ? 0.2 : 0.1),
    '--accent-shadow': withAlpha(accent, dark ? 0.5 : 0.32),
    '--on-accent': onAccent,
    '--grad-accent': accent,
    '--grad-cf': cf,
    '--success': success,
    '--success-bg': successBg,
    '--success-border': successBorder,
    '--warn': warn,
    '--warn-bg': warnBg,
    '--warn-border': warnBorder,
    '--danger': danger,
    '--danger-bg': dangerBg,
    '--danger-border': dangerBorder,
    '--danger-solid': dark ? '#dc2626' : '#b91c1c',
    '--danger-solid-hover': dark ? '#b91c1c' : '#991b1b',
    '--on-danger': '#ffffff',
    '--cf': cf,
    '--cf-bg': cfBg,
    '--cf-border': cfBorder,
    '--sidebar-bg': surface,
    '--sidebar-surface': surface2,
    '--sidebar-text': text2,
    '--sidebar-muted': muted,
    '--sidebar-border': border,
    '--sidebar-hover': accentSoft,
    '--sidebar-active-bg': accent,
    '--sidebar-active-text': onAccent,
    '--sidebar-active-shadow': withAlpha(accent, dark ? 0.5 : 0.35),
    '--code-bg': codeBg,
    '--code-surface': codeSurface,
    '--code-border': 'rgba(148, 163, 184, 0.18)',
    '--code-text': '#e2e8f0',
    '--code-muted': '#94a3b8',
    '--code-accent': codeAccent,
    '--code-border-accent': withAlpha(codeAccent, 0.4),
    '--code-ok': '#34d399',
    '--code-fail': '#f87171',
    '--code-warn': '#fbbf24',
    '--code-chip-bg': 'rgba(148, 163, 184, 0.16)',
    '--code-chip-border': 'rgba(148, 163, 184, 0.3)',
    '--toast-bg': '#0f172a',
    '--toast-text': '#f1f5f9',
    '--toast-muted': '#94a3b8',
    '--toast-hover': 'rgba(255, 255, 255, 0.1)',
    '--toast-ok': '#34d399',
    '--toast-fail': '#f87171',
    '--toast-warn': '#fbbf24',
    '--overlay': 'rgba(8, 12, 20, 0.58)',
    '--switch-off': borderStrong,
    '--switch-knob': '#ffffff',
    '--row-hover': surface2,
    '--skeleton-a': dark ? surface : '#e8edf5',
    '--skeleton-b': dark ? surface2 : '#f4f7fb',
  };
}
