import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { PublicSettings, ThemeColors, ZoneInfo } from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { useToast } from './Toast';
import { IconAlert, IconCheck, IconCloud, IconEye, IconEyeOff, IconInfo, IconServer, IconShield } from './Icons';
import { AppearanceCard } from './AppearanceCard';

interface SettingsViewProps {
  settings: PublicSettings;
  onSettingsChange: (next: PublicSettings) => void;
  onPreviewTheme: (theme: ThemeColors | null) => void;
}

export function SettingsView({ settings, onSettingsChange, onPreviewTheme }: SettingsViewProps) {
  const toast = useToast();

  const [zones, setZones] = useState<ZoneInfo[]>([]);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [savingToken, setSavingToken] = useState(false);
  const [clearingToken, setClearingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: true; zones: ZoneInfo[] } | { ok: false; error: string } | null>(null);

  const [vpsIp, setVpsIp] = useState(settings.vpsIp);
  const [defaultZone, setDefaultZone] = useState(settings.defaultZone);
  const [savingServer, setSavingServer] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const [currentPw, setCurrentPw] = useState('');
  const [nextPw, setNextPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  const loadZones = useCallback(async () => {
    try {
      setZones(await api.zones());
    } catch {
      setZones([]);
    }
  }, []);

  useEffect(() => {
    void loadZones();
  }, [loadZones]);

  useEffect(() => {
    setVpsIp(settings.vpsIp);
    setDefaultZone(settings.defaultZone);
  }, [settings.vpsIp, settings.defaultZone]);

  async function saveToken(e: FormEvent) {
    e.preventDefault();
    if (!token.trim()) {
      setTokenError('Tempel API token Cloudflare terlebih dahulu.');
      return;
    }
    setSavingToken(true);
    setTokenError(null);
    setTestResult(null);
    try {
      const next = await api.saveSettings({ cfToken: token.trim() });
      onSettingsChange(next);
      setToken('');
      toast.success('Token Cloudflare tersimpan dan terverifikasi.');
      await loadZones();
    } catch (err) {
      setTokenError(err instanceof ApiError ? err.message : 'Gagal menyimpan token.');
    } finally {
      setSavingToken(false);
    }
  }

  async function clearToken() {
    setClearingToken(true);
    setTokenError(null);
    try {
      const next = await api.saveSettings({ clearCfToken: true });
      onSettingsChange(next);
      setZones([]);
      setTestResult(null);
      toast.info('Token Cloudflare dihapus dari panel.');
    } catch (err) {
      setTokenError(err instanceof ApiError ? err.message : 'Gagal menghapus token.');
    } finally {
      setClearingToken(false);
    }
  }

  async function testConnection() {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testCloudflare(token.trim() || undefined);
      setTestResult({ ok: true, zones: res.zones });
      if (!token.trim()) setZones(res.zones);
    } catch (err) {
      setTestResult({ ok: false, error: err instanceof ApiError ? err.message : 'Gagal menghubungi Cloudflare.' });
    } finally {
      setTesting(false);
    }
  }

  async function saveServer(e: FormEvent) {
    e.preventDefault();
    setSavingServer(true);
    setServerError(null);
    try {
      const next = await api.saveSettings({ vpsIp: vpsIp.trim(), defaultZone: defaultZone.trim() });
      onSettingsChange(next);
      toast.success('Pengaturan server disimpan.');
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Gagal menyimpan pengaturan server.');
    } finally {
      setSavingServer(false);
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    if (!currentPw) return setPwError('Masukkan password saat ini.');
    if (nextPw.length < 8) return setPwError('Password baru minimal 8 karakter.');
    if (nextPw !== confirmPw) return setPwError('Konfirmasi password baru tidak sama.');
    setSavingPw(true);
    setPwError(null);
    try {
      await api.changePassword(currentPw, nextPw);
      setCurrentPw('');
      setNextPw('');
      setConfirmPw('');
      toast.success('Password admin berhasil diganti.');
    } catch (err) {
      setPwError(err instanceof ApiError ? err.message : 'Gagal mengganti password.');
    } finally {
      setSavingPw(false);
    }
  }

  const zoneNames = zones.map((z) => z.name);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Pengaturan</h1>
          <p className="page-sub">Atur tampilan dan warna panel, hubungkan akun Cloudflare, atur IP VPS dan domain default, serta ganti password admin.</p>
        </div>
      </div>

      <div className="settings-grid">
        <AppearanceCard theme={settings.theme} onPreview={onPreviewTheme} onSettingsChange={onSettingsChange} />
        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconCloud size={18} /> Cloudflare
              </h2>
              <p className="card-desc">
                Token dipakai untuk membuat record DNS, aturan origin (mengarahkan hostname ke port HTTPS panel) dan mengatur SSL zona secara otomatis.
              </p>
            </div>
            {settings.cfConfigured ? (
              <span className="chip ok">
                <span className="dot" /> ON · {settings.cfTokenHint}
              </span>
            ) : (
              <span className="chip warn">
                <span className="dot" /> OFF — belum diatur
              </span>
            )}
          </div>
          <div className="card-body stack" style={{ gap: 14 }}>
            {!settings.cfConfigured ? (
              <div className="banner info" role="status">
                <IconInfo size={16} />
                <span>
                  Cloudflare OFF — fitur DNS otomatis, proxy, origin rule, dan SSL zona nonaktif sampai API token diisi dan
                  diverifikasi di kartu ini. Mapping tetap bisa dibuat lewat nginx lokal.
                </span>
              </div>
            ) : null}
            {tokenError ? (
              <div className="banner error" role="alert">
                <IconAlert size={16} />
                <span>{tokenError}</span>
              </div>
            ) : null}
            {testResult ? (
              testResult.ok ? (
                <div className="banner success" role="status">
                  <IconCheck size={16} />
                  <span>
                    Koneksi Cloudflare berhasil. {testResult.zones.length} zone terdeteksi
                    {testResult.zones.length > 0 ? ': ' : '.'}
                    {testResult.zones.map((z) => z.name).join(', ')}
                  </span>
                </div>
              ) : (
                <div className="banner error" role="alert">
                  <IconAlert size={16} />
                  <span>{testResult.error}</span>
                </div>
              )
            ) : null}

            <form onSubmit={saveToken} className="stack" style={{ gap: 10 }}>
              <div className="field">
                <label htmlFor="cf-token">
                  {settings.cfTokenSet ? 'Ganti API token Cloudflare' : 'API token Cloudflare'}
                </label>
                <div className="input-wrap">
                  <input
                    id="cf-token"
                    className="input mono"
                    type={showToken ? 'text' : 'password'}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder={settings.cfTokenSet ? `Kosongkan jika tidak ganti (${settings.cfTokenHint})` : 'Tempel token di sini'}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={savingToken}
                  />
                  <button
                    type="button"
                    className="btn-icon"
                    aria-label={showToken ? 'Sembunyikan token' : 'Tampilkan token'}
                    onClick={() => setShowToken((v) => !v)}
                    tabIndex={-1}
                  >
                    {showToken ? <IconEyeOff size={18} /> : <IconEye size={18} />}
                  </button>
                </div>
                <p className="field-hint">
                  Buat di{' '}
                  <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer noopener">
                    Cloudflare → My Profile → API Tokens
                  </a>{' '}
                  dengan izin:
                </p>
                <ul className="field-hint perm-list">
                  <li>Zone → Zone → Read</li>
                  <li>Zone → DNS → Edit</li>
                  <li>Zone → Origin Rules → Edit</li>
                  <li>Zone → Zone Settings → Edit</li>
                </ul>
              </div>
              <div className="section-actions">
                <button type="submit" className="btn btn-primary" disabled={savingToken || !token.trim()}>
                  {savingToken ? <span className="spinner" /> : null}
                  {savingToken ? 'Memverifikasi…' : 'Simpan & Verifikasi'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => void testConnection()}
                  disabled={testing || (!settings.cfConfigured && !token.trim())}
                  title={!settings.cfConfigured && !token.trim() ? 'Isi API token Cloudflare dulu' : undefined}
                >
                  {testing ? <span className="spinner" /> : null}
                  Uji koneksi
                </button>
                {settings.cfTokenSet ? (
                  <button
                    type="button"
                    className="btn btn-danger-soft"
                    onClick={() => void clearToken()}
                    disabled={clearingToken}
                  >
                    {clearingToken ? <span className="spinner" /> : null}
                    Hapus token
                  </button>
                ) : null}
              </div>
            </form>

            {zoneNames.length > 0 ? (
              <div>
                <div className="field-label" style={{ marginBottom: 6 }}>
                  Zone terhubung
                </div>
                <div className="zone-chips">
                  {zoneNames.map((z) => (
                    <span className="chip accent" key={z}>
                      {z}
                    </span>
                  ))}
                </div>
              </div>
            ) : settings.cfTokenSet ? (
              <div className="banner info">
                <IconInfo size={16} />
                <span>Zone belum muncul — klik “Uji koneksi” atau pastikan token punya izin Zone → Zone → Read.</span>
              </div>
            ) : null}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconServer size={18} /> Server &amp; Domain
              </h2>
              <p className="card-desc">IP tujuan record DNS (A) dan domain yang dipilih otomatis saat membuat mapping.</p>
            </div>
          </div>
          <div className="card-body">
            <form onSubmit={saveServer} className="stack" style={{ gap: 14 }}>
              {serverError ? (
                <div className="banner error" role="alert">
                  <IconAlert size={16} />
                  <span>{serverError}</span>
                </div>
              ) : null}
              <div className="row">
                <div className="field">
                  <label htmlFor="vps-ip">IP VPS</label>
                  <input
                    id="vps-ip"
                    className="input mono"
                    value={vpsIp}
                    onChange={(e) => setVpsIp(e.target.value)}
                    placeholder="157.15.125.110"
                    inputMode="decimal"
                    spellCheck={false}
                    disabled={savingServer}
                  />
                  <p className="field-hint">Record A akan mengarah ke IP ini.</p>
                </div>
                <div className="field">
                  <label htmlFor="default-zone">Domain default</label>
                  <input
                    id="default-zone"
                    className="input"
                    list="deristaku-zones-settings"
                    value={defaultZone}
                    onChange={(e) => setDefaultZone(e.target.value)}
                    placeholder="contoh: domainkamu.com"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={savingServer}
                  />
                  <datalist id="deristaku-zones-settings">
                    {zones.map((z) => (
                      <option key={z.id} value={z.name} />
                    ))}
                  </datalist>
                </div>
              </div>
              <div className="section-actions">
                <button type="submit" className="btn btn-primary" disabled={savingServer}>
                  {savingServer ? <span className="spinner" /> : null}
                  {savingServer ? 'Menyimpan…' : 'Simpan'}
                </button>
              </div>
            </form>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconShield size={18} /> Keamanan
              </h2>
              <p className="card-desc">Ganti password admin panel secara berkala.</p>
            </div>
          </div>
          <div className="card-body">
            <form onSubmit={changePassword} className="stack" style={{ gap: 14 }}>
              {pwError ? (
                <div className="banner error" role="alert">
                  <IconAlert size={16} />
                  <span>{pwError}</span>
                </div>
              ) : null}
              <div className="field">
                <label htmlFor="pw-current">Password saat ini</label>
                <input
                  id="pw-current"
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={currentPw}
                  onChange={(e) => setCurrentPw(e.target.value)}
                  disabled={savingPw}
                />
              </div>
              <div className="row">
                <div className="field">
                  <label htmlFor="pw-next">Password baru</label>
                  <input
                    id="pw-next"
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={nextPw}
                    onChange={(e) => setNextPw(e.target.value)}
                    placeholder="Minimal 8 karakter"
                    disabled={savingPw}
                  />
                </div>
                <div className="field">
                  <label htmlFor="pw-confirm">Ulangi password baru</label>
                  <input
                    id="pw-confirm"
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPw}
                    onChange={(e) => setConfirmPw(e.target.value)}
                    disabled={savingPw}
                  />
                </div>
              </div>
              <div className="section-actions">
                <button type="submit" className="btn btn-primary" disabled={savingPw}>
                  {savingPw ? <span className="spinner" /> : null}
                  {savingPw ? 'Menyimpan…' : 'Ganti password'}
                </button>
              </div>
            </form>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Info panel</h2>
              <p className="card-desc">Status cara kerja panel saat ini.</p>
            </div>
          </div>
          <div className="card-body">
            <dl className="kv">
              <dt>Mode</dt>
              <dd>{settings.simulate ? 'Simulasi (nginx tidak ditulis)' : 'Live (nginx dikelola langsung)'}</dd>
              <dt>File konfigurasi nginx</dt>
              <dd>{settings.nginxConfPath}</dd>
              <dt>Sertifikat TLS origin</dt>
              <dd>{settings.originTls ? 'Siap (self-signed untuk Cloudflare Full)' : 'Belum dibuat (jalankan installer)'}</dd>
            </dl>
            {settings.simulate ? (
              <div className="banner info" style={{ marginTop: 12 }}>
                <IconInfo size={16} />
                <span>
                  Mode simulasi: mapping dan token tetap tersimpan, tetapi file nginx tidak ditulis. Di VPS, panel berjalan
                  dalam mode live.
                </span>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
