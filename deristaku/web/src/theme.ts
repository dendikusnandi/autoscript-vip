import { mergeTheme, themeToTokens, type ThemeColors } from '../../src/shared/theme';

const CACHE_KEY = 'deristaku.theme';

export function applyTheme(theme: ThemeColors): void {
  const root = document.documentElement;
  const tokens = themeToTokens(theme);
  for (const [name, value] of Object.entries(tokens)) {
    root.style.setProperty(name, value);
  }
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const bgToken = tokens['--bg'];
  if (meta && bgToken) meta.content = bgToken;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(theme));
  } catch {
    // Penyimpanan lokal tidak tersedia; tema tetap diterapkan untuk sesi ini.
  }
}

export function readCachedTheme(): ThemeColors | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    return mergeTheme(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}
