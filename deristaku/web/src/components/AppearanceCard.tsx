import { useEffect, useMemo, useState } from 'react';
import type { PublicSettings, ThemeColors } from '../../../src/shared/types';
import {
  DEFAULT_THEME,
  MIN_UI_CONTRAST,
  THEME_PRESETS,
  formatRatio,
  normalizeHex,
  themeContrast,
  themeToTokens,
  type ThemePreset,
} from '../../../src/shared/theme';
import { api, ApiError } from '../api';
import { useToast } from './Toast';
import { IconAlert, IconCheck, IconInfo, IconPalette } from './Icons';

type ColorKey = keyof ThemeColors;

const COLOR_FIELDS: { key: ColorKey; label: string; hint: string }[] = [
  { key: 'accent', label: 'Warna utama', hint: 'Dipakai untuk tombol, menu aktif, dan sorotan.' },
  { key: 'text', label: 'Warna teks', hint: 'Warna judul dan isi teks di seluruh panel.' },
  { key: 'bg', label: 'Warna latar', hint: 'Latar halaman; kartu menyesuaikan terang/gelap otomatis.' },
];

function sameTheme(a: ThemeColors, b: ThemeColors): boolean {
  return a.accent === b.accent && a.text === b.text && a.bg === b.bg;
}

interface AppearanceCardProps {
  theme: ThemeColors;
  onPreview: (theme: ThemeColors | null) => void;
  onSettingsChange: (next: PublicSettings) => void;
}

export function AppearanceCard({ theme, onPreview, onSettingsChange }: AppearanceCardProps) {
  const toast = useToast();
  const [draft, setDraft] = useState<ThemeColors>(theme);
  const [fields, setFields] = useState<Record<ColorKey, string>>(theme);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(theme);
    setFields(theme);
  }, [theme.accent, theme.text, theme.bg]);

  useEffect(() => () => onPreview(null), [onPreview]);

  const report = useMemo(() => themeContrast(draft), [draft]);
  const tokens = useMemo(() => themeToTokens(draft), [draft]);
  const dirty = !sameTheme(draft, theme);
  const canSave = report.textPass && dirty && !saving;

  function updateTheme(next: ThemeColors) {
    setDraft(next);
    setFields(next);
    setError(null);
    onPreview(next);
  }

  function updateColor(key: ColorKey, value: string) {
    const hex = normalizeHex(value);
    if (!hex) return;
    const next = { ...draft, [key]: hex };
    setDraft(next);
    setFields((prev) => ({ ...prev, [key]: hex }));
    setError(null);
    onPreview(next);
  }

  function typeHex(key: ColorKey, value: string) {
    setFields((prev) => ({ ...prev, [key]: value }));
    const hex = normalizeHex(value);
    if (hex) updateColor(key, hex);
  }

  function blurHex(key: ColorKey) {
    setFields((prev) => ({ ...prev, [key]: draft[key] }));
  }

  function applyPreset(preset: ThemePreset) {
    updateTheme({ accent: preset.accent, text: preset.text, bg: preset.bg });
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const next = await api.saveSettings({ theme: draft });
      onSettingsChange(next);
      onPreview(null);
      toast.success('Tema panel disimpan.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menyimpan tema.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card appearance-card" aria-labelledby="appearance-title">
      <div className="card-head">
        <div>
          <h2 className="card-title" id="appearance-title">
            <IconPalette size={18} /> Tampilan &amp; Warna
          </h2>
          <p className="card-desc">
            Pilih preset atau atur sendiri warna utama, teks, dan latar. Perubahan langsung terlihat di panel; kontras
            teks dicek otomatis agar tetap nyaman dibaca.
          </p>
        </div>
        {dirty ? (
          <span className="chip accent">
            <span className="dot" /> Belum disimpan
          </span>
        ) : (
          <span className="chip ok">
            <span className="dot" /> Tersimpan
          </span>
        )}
      </div>
      <div className="card-body stack" style={{ gap: 16 }}>
        {error ? (
          <div className="banner error" role="alert">
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        <div>
          <div className="field-label" id="preset-label" style={{ marginBottom: 8 }}>
            Preset siap pakai
          </div>
          <div className="preset-grid" role="group" aria-labelledby="preset-label">
            {THEME_PRESETS.map((preset) => {
              const active = sameTheme(preset, draft);
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`preset-btn${active ? ' active' : ''}`}
                  aria-pressed={active}
                  onClick={() => applyPreset(preset)}
                >
                  <span className="preset-swatch" style={{ background: preset.bg, borderColor: preset.text }} aria-hidden="true">
                    <span style={{ background: preset.accent }} />
                    <span style={{ background: preset.accent }} />
                    <span style={{ background: preset.text }} />
                  </span>
                  <span className="preset-label">{preset.label}</span>
                  {active ? <IconCheck size={14} /> : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="appearance-layout">
          <div className="color-fields">
            {COLOR_FIELDS.map(({ key, label, hint }) => (
              <div className="color-field" key={key}>
                <label htmlFor={`theme-${key}`}>{label}</label>
                <div className="color-input-row">
                  <input
                    id={`theme-${key}`}
                    type="color"
                    className="color-picker"
                    value={draft[key]}
                    onChange={(e) => updateColor(key, e.target.value)}
                    aria-describedby={`theme-${key}-hint`}
                  />
                  <input
                    type="text"
                    className="input mono"
                    value={fields[key]}
                    onChange={(e) => typeHex(key, e.target.value)}
                    onBlur={() => blurHex(key)}
                    maxLength={7}
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    aria-label={`Kode hex ${label.toLowerCase()}`}
                    aria-invalid={normalizeHex(fields[key]) === null}
                  />
                </div>
                <p className="field-hint" id={`theme-${key}-hint`}>
                  {hint}
                </p>
              </div>
            ))}
          </div>

          <div className="appearance-side">
            <div
              className="theme-preview"
              aria-label="Pratinjau tampilan"
              role="img"
              style={{
                background: tokens['--bg'],
                color: tokens['--text'],
                borderColor: tokens['--border'],
              }}
            >
              <div
                className="theme-preview-card"
                style={{ background: tokens['--surface'], borderColor: tokens['--border'] }}
              >
                <span className="theme-preview-eyebrow" style={{ color: tokens['--accent-ink'] }}>
                  Panel Kontrol VPS
                </span>
                <strong style={{ color: tokens['--heading'] }}>Kelola PM2, port, dan subdomain</strong>
                <p style={{ color: tokens['--muted'] }}>Status layanan dan pemetaan tampil jelas di satu layar.</p>
                <div className="theme-preview-actions">
                  <span className="theme-preview-btn" style={{ background: tokens['--accent'], color: tokens['--on-accent'] }}>
                    Buka Dasbor
                  </span>
                  <span
                    className="theme-preview-chip"
                    style={{ background: tokens['--accent-soft'], color: tokens['--accent-ink'] }}
                  >
                    Subdomain aktif
                  </span>
                </div>
              </div>
            </div>

            <ul className="contrast-list" aria-live="polite" aria-label="Hasil cek kontras">
              <li>
                <span>Teks di atas latar</span>
                <span className={`chip ${report.textPass ? 'ok' : 'danger'}`}>
                  {report.textPass ? <IconCheck size={13} /> : <IconAlert size={13} />}
                  {formatRatio(report.textOnBg)}
                </span>
              </li>
              <li>
                <span>Tombol utama</span>
                <span className={`chip ${report.buttonPass ? 'ok' : 'warn'}`}>
                  {report.buttonPass ? <IconCheck size={13} /> : <IconAlert size={13} />}
                  {formatRatio(report.buttonOnAccent)}
                </span>
              </li>
              <li>
                <span>Aksen di atas latar</span>
                <span className={`chip ${report.accentOnBg >= MIN_UI_CONTRAST ? 'ok' : 'warn'}`}>
                  {formatRatio(report.accentOnBg)}
                </span>
              </li>
            </ul>
            {!report.textPass ? (
              <div className="banner error" role="alert">
                <IconAlert size={16} />
                <span>Kontras teks dan latar minimal 4.5:1. Geser warna teks atau latar sampai lolos.</span>
              </div>
            ) : (
              <p className="field-hint contrast-note">
                <IconInfo size={14} /> Kontras teks dan latar minimal 4.5:1. Warna aksen otomatis disesuaikan untuk teks dan
                tombol.
              </p>
            )}
          </div>
        </div>

        <div className="section-actions">
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={!canSave}>
            {saving ? <span className="spinner" /> : null}
            {saving ? 'Menyimpan…' : 'Simpan tema'}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => updateTheme(DEFAULT_THEME)}
            disabled={saving || sameTheme(draft, DEFAULT_THEME)}
          >
            Kembalikan bawaan
          </button>
          {dirty ? (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                updateTheme(theme);
                onPreview(null);
              }}
              disabled={saving}
            >
              Batalkan perubahan
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
