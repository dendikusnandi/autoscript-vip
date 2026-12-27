import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_THEME,
  MIN_TEXT_CONTRAST,
  THEME_PRESETS,
  contrastRatio,
  ensureContrast,
  formatRatio,
  mergeTheme,
  normalizeHex,
  parseTheme,
  pickOnColor,
  themeContrast,
  themeToTokens,
  type ThemeColors,
} from '../src/shared/theme.js';

const THEMES: ThemeColors[] = [
  DEFAULT_THEME,
  ...THEME_PRESETS,
  { accent: '#ffe600', text: '#1a1a1a', bg: '#ffffff' },
  { accent: '#808080', text: '#f5f5f5', bg: '#0a0a0a' },
  { accent: '#000000', text: '#000000', bg: '#ffffff' },
  { accent: '#00a8a8', text: '#ffffff', bg: '#102030' },
];

function assertReadableTokens(theme: ThemeColors): void {
  const tokens = themeToTokens(theme);
  const get = (name: string): string => {
    const value = tokens[name];
    assert.ok(value, `token ${name} harus ada`);
    return value;
  };
  const pairs: [string, string][] = [
    ['--text', '--bg'],
    ['--text', '--surface'],
    ['--text-2', '--surface'],
    ['--muted', '--bg'],
    ['--muted', '--surface'],
    ['--heading', '--surface'],
    ['--on-accent', '--accent'],
    ['--accent-ink', '--surface'],
    ['--accent-ink', '--accent-soft'],
    ['--code-accent', '--code-bg'],
    ['--success', '--success-bg'],
    ['--danger', '--danger-bg'],
    ['--warn', '--warn-bg'],
    ['--cf', '--cf-bg'],
    ['--sidebar-text', '--sidebar-bg'],
    ['--sidebar-active-text', '--sidebar-active-bg'],
    ['--on-danger', '--danger-solid'],
  ];
  for (const [fg, bg] of pairs) {
    const ratio = contrastRatio(get(fg), get(bg));
    assert.ok(ratio >= MIN_TEXT_CONTRAST, `${fg} di atas ${bg} untuk ${JSON.stringify(theme)} hanya ${formatRatio(ratio)}`);
  }
}

describe('utilitas warna tema', () => {
  it('menormalkan hex 3 dan 6 digit', () => {
    assert.equal(normalizeHex('#ABC'), '#aabbcc');
    assert.equal(normalizeHex(' #1257D6 '), '#1257d6');
    assert.equal(normalizeHex('biru'), null);
    assert.equal(normalizeHex('#12345'), null);
    assert.equal(normalizeHex(null), null);
  });

  it('menghitung rasio kontras hitam-putih 21:1', () => {
    assert.equal(Math.round(contrastRatio('#000000', '#ffffff')), 21);
    assert.equal(contrastRatio('#1257d6', '#1257d6'), 1);
    assert.equal(formatRatio(21), '21,00:1');
  });

  it('menggeser warna sampai memenuhi kontras minimal', () => {
    const safe = ensureContrast('#bbbbbb', ['#ffffff'], 4.5);
    assert.ok(contrastRatio(safe, '#ffffff') >= 4.5);
    assert.equal(ensureContrast('#1257d6', ['#ffffff'], 4.5), '#1257d6');
  });

  it('memilih warna teks tombol yang terbaca untuk aksen ekstrem', () => {
    for (const accent of ['#1257d6', '#ffe600', '#808080', '#0a0a0a']) {
      assert.ok(contrastRatio(pickOnColor(accent), accent) >= 4.5, `aksen ${accent}`);
    }
  });

  it('memvalidasi objek tema', () => {
    assert.deepEqual(parseTheme({ accent: '#ABC', text: '#000', bg: '#FFF' }), {
      accent: '#aabbcc',
      text: '#000000',
      bg: '#ffffff',
    });
    assert.equal(parseTheme({ accent: '#1257d6', text: '#0f1620' }), null);
    assert.equal(parseTheme({ accent: 'navy', text: '#0f1620', bg: '#f4f6f9' }), null);
    assert.equal(parseTheme(null), null);
  });

  it('mengisi tema yang kosong dengan bawaan', () => {
    assert.deepEqual(mergeTheme(undefined), DEFAULT_THEME);
    assert.deepEqual(mergeTheme({ accent: '#0b7a5a' }), { ...DEFAULT_THEME, accent: '#0b7a5a' });
  });

  it('memakai token Workspace Presisi untuk bawaan', () => {
    const tokens = themeToTokens(DEFAULT_THEME);
    assert.equal(tokens['--bg'], '#f4f6f9');
    assert.equal(tokens['--accent'], '#1257d6');
    assert.ok(Object.values(tokens).every((v) => typeof v === 'string' && v.length > 0 && !v.includes('undefined')));
  });

  it('menurunkan token yang terbaca untuk semua preset dan tema ekstrem', () => {
    for (const theme of THEMES) {
      assertReadableTokens(theme);
    }
  });

  it('mendeteksi teks yang kontrasnya kurang', () => {
    const low = themeContrast({ accent: '#1257d6', text: '#c8cdd4', bg: '#f4f6f9' });
    assert.equal(low.textPass, false);
    assert.equal(low.dark, false);
    const ok = themeContrast(DEFAULT_THEME);
    assert.equal(ok.textPass, true);
    assert.equal(ok.buttonPass, true);
    const dark = themeContrast(THEME_PRESETS.find((p) => p.id === 'malam') ?? DEFAULT_THEME);
    assert.equal(dark.dark, true);
    assert.equal(dark.textPass, true);
  });
});
