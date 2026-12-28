import { useEffect, useState, type FormEvent } from 'react';
import type { EntryInput, EntryView, Pm2AppView, PortCheckResult, ZoneInfo } from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { inferAppPort, slugifyName } from '../pm2-port-utils';
import { IconAlert, IconCheck, IconCloud, IconGlobe } from './Icons';
import { Modal } from './Modal';

interface EntryModalProps {
  mode: 'create' | 'edit';
  entry: EntryView | null;
  initialPort?: number;
  defaultZone: string;
  zones: ZoneInfo[];
  cfEnabled: boolean;
  onClose: () => void;
  onSubmit: (input: EntryInput) => Promise<void>;
}

const SUBDOMAIN_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const ZONE_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const TTL_OPTIONS = [
  { value: 1, label: 'Auto — 300 detik (5 menit)' },
  { value: 60, label: '1 menit (60 detik)' },
  { value: 300, label: '5 menit (300 detik)' },
  { value: 600, label: '10 menit (600 detik)' },
  { value: 1800, label: '30 menit (1.800 detik)' },
  { value: 3600, label: '1 jam (3.600 detik)' },
  { value: 7200, label: '2 jam (7.200 detik)' },
  { value: 21600, label: '6 jam (21.600 detik)' },
  { value: 43200, label: '12 jam (43.200 detik)' },
  { value: 86400, label: '1 hari (86.400 detik)' },
];
const CUSTOM_TTL = 'custom';

export function EntryModal({ mode, entry, initialPort, defaultZone, zones, cfEnabled, onClose, onSubmit }: EntryModalProps) {
  const initialTtl = entry ? entry.ttl : 300;
  const initialIsPreset = TTL_OPTIONS.some((o) => o.value === initialTtl);

  const [name, setName] = useState(entry?.name ?? '');
  const [zone, setZone] = useState(entry?.zone ?? zones[0]?.name ?? defaultZone);
  const [subdomain, setSubdomain] = useState(entry?.subdomain ?? '');
  const [port, setPort] = useState(
    entry ? String(entry.port) : initialPort && initialPort >= 1 && initialPort <= 65535 ? String(initialPort) : '3000',
  );
  const [pm2Apps, setPm2Apps] = useState<Pm2AppView[]>([]);

  useEffect(() => {
    let active = true;
    api
      .pm2Overview()
      .then((data) => {
        if (active) setPm2Apps(data.apps);
      })
      .catch(() => {
        if (active) setPm2Apps([]);
      });
    return () => {
      active = false;
    };
  }, []);

  const pm2PortApps = pm2Apps.filter((app) => inferAppPort(app) !== null);
  const [proxied, setProxied] = useState(entry?.proxied ?? true);
  const [ttlChoice, setTtlChoice] = useState(initialIsPreset ? String(initialTtl) : CUSTOM_TTL);
  const [customTtl, setCustomTtl] = useState(initialIsPreset ? '' : String(initialTtl));
  const [enabled, setEnabled] = useState(entry?.enabled ?? true);
  const [notes, setNotes] = useState(entry?.notes ?? '');

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [portResult, setPortResult] = useState<PortCheckResult | { error: string } | null>(null);

  const zoneOptions = Array.from(
    new Set([...zones.map((z) => z.name), ...(zone ? [zone] : []), ...(zones.length === 0 && defaultZone ? [defaultZone] : [])]),
  );

  const cleanZone = zone.trim().toLowerCase().replace(/\.$/, '');
  const cleanSub = subdomain.trim().toLowerCase().replace(/^\.+|\.+$/g, '').replace(/^@$/, '');
  const fqdn = cleanSub ? `${cleanSub}.${cleanZone}` : cleanZone;
  const portNum = Number(port);
  const portValid = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
  const proxyOn = cfEnabled && proxied;
  const scheme = proxyOn ? 'https' : 'http';
  const ttlNumber = ttlChoice === CUSTOM_TTL ? Number(customTtl) : Number(ttlChoice);
  const ttlLabel = proxyOn
    ? 'Auto'
    : Number.isInteger(ttlNumber) && ttlNumber > 0
      ? ttlNumber === 1
        ? 'Auto'
        : `${ttlNumber} detik`
      : 'kustom';

  async function checkPortNow() {
    if (!portValid) {
      setError('Port harus angka bulat 1 sampai 65535.');
      return;
    }
    setChecking(true);
    setPortResult(null);
    try {
      setPortResult(await api.checkPort(portNum));
    } catch (err) {
      setPortResult({ error: err instanceof ApiError ? err.message : 'Gagal mengecek port.' });
    } finally {
      setChecking(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError('Nama mapping wajib diisi.');
    if (!ZONE_RE.test(cleanZone)) return setError('Domain tidak valid. Contoh: domainkamu.com');
    if (cleanSub && !SUBDOMAIN_RE.test(cleanSub)) {
      return setError('Subdomain tidak valid. Gunakan huruf kecil, angka, dan tanda hubung.');
    }
    if (!portValid) return setError('Port harus angka bulat 1 sampai 65535.');
    let ttl = 1;
    if (cfEnabled && !proxied) {
      ttl = ttlNumber;
      if (!Number.isInteger(ttl) || (ttl !== 1 && (ttl < 60 || ttl > 86400))) {
        return setError('TTL mode abu-abu harus Auto (1) atau 60–86400 detik.');
      }
    }

    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        name: name.trim(),
        zone: cleanZone,
        subdomain: cleanSub,
        port: portNum,
        proxied: cfEnabled ? proxied : (entry?.proxied ?? false),
        ttl: cfEnabled ? ttl : (entry?.ttl ?? ttl),
        enabled,
        notes: notes.trim(),
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menyimpan mapping.');
      setSaving(false);
    }
  }

  return (
    <Modal
      title={mode === 'create' ? 'Tambah Mapping' : 'Edit Mapping'}
      subtitle={
        mode === 'create'
          ? 'Cukup pilih domain, isi subdomain dan port — sisanya otomatis.'
          : `Ubah pengaturan untuk "${entry?.name ?? ''}".`
      }
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Batal
          </button>
          <button type="submit" form="entry-form" className="btn btn-primary" disabled={saving}>
            {saving ? <span className="spinner" /> : null}
            {saving ? 'Menyimpan…' : mode === 'create' ? 'Simpan & Terapkan' : 'Simpan Perubahan'}
          </button>
        </>
      }
    >
      <form id="entry-form" className="modal-body" onSubmit={submit} noValidate>
        {error ? (
          <div className="banner error" role="alert">
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        {!cfEnabled ? (
          <div className="banner info" role="status">
            <IconCloud size={16} />
            <span>
              Cloudflare OFF — API token belum diatur di Pengaturan, jadi record DNS dan proxy tidak dibuat. Mapping tetap
              diterapkan ke nginx di VPS.
            </span>
          </div>
        ) : null}

        <div className="field">
          <label htmlFor="entry-name">Nama mapping</label>
          <input
            id="entry-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Contoh: Bot Telegram"
            maxLength={60}
            autoFocus
            disabled={saving}
          />
        </div>

        <div className="row">
          <div className="field">
            <label htmlFor="entry-zone">
              <IconGlobe size={14} /> Domain (akun Cloudflare)
            </label>
            {zones.length > 0 ? (
              <select
                id="entry-zone"
                className="select"
                value={zone}
                onChange={(e) => setZone(e.target.value)}
                disabled={saving || zoneOptions.length <= 1}
              >
                {zoneOptions.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="entry-zone"
                className="input"
                value={zone}
                onChange={(e) => setZone(e.target.value)}
                placeholder="contoh: domainkamu.com"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={saving}
              />
            )}
            <p className="field-hint">
              {zones.length > 0
                ? `${zones.length} domain tersedia dari akun Cloudflare yang terhubung.`
                : 'Cloudflare OFF — tulis domain/subdomain langsung. Daftar domain otomatis muncul setelah API token Cloudflare diisi di Pengaturan.'}
            </p>
          </div>

          <div className="field">
            <label htmlFor="entry-subdomain">Subdomain</label>
            <div className="input-group">
              <input
                id="entry-subdomain"
                className="input"
                value={subdomain}
                onChange={(e) => setSubdomain(e.target.value)}
                placeholder="bot"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={saving}
              />
              <span className="addon" title={cleanZone || 'domain'}>
                .{cleanZone || 'domain'}
              </span>
            </div>
            <p className="field-hint">Kosongkan atau isi @ untuk memakai domain utama (root).</p>
          </div>
        </div>

        <div className="field">
          <label htmlFor="entry-port">Port di VPS</label>
          <div className="port-row">
            <input
              id="entry-port"
              className="input mono"
              type="number"
              inputMode="numeric"
              min={1}
              max={65535}
              value={port}
              onChange={(e) => {
                setPort(e.target.value);
                setPortResult(null);
              }}
              placeholder="3000"
              disabled={saving}
            />
            <button type="button" className="btn btn-ghost" onClick={() => void checkPortNow()} disabled={checking || saving}>
              {checking ? <span className="spinner" /> : null}
              Cek port
            </button>
          </div>
          {portResult ? (
            'error' in portResult ? (
              <p className="field-hint" style={{ color: 'var(--danger)' }}>
                {portResult.error}
              </p>
            ) : portResult.open ? (
              <p className="field-hint">
                <span className="chip ok">
                  <IconCheck size={13} /> Port {portResult.port} terbuka
                </span>
              </p>
            ) : (
              <p className="field-hint">
                <span className="chip warn">Belum ada yang listen di port {portResult.port}</span> — mapping tetap bisa
                disimpan, bot cukup dijalankan di port ini nanti.
              </p>
            )
          ) : (
            <p className="field-hint">Nginx akan meneruskan ke 127.0.0.1:port ini. Pastikan bot/app listen di port yang sama.</p>
          )}
          {pm2PortApps.length > 0 ? (
            <div className="pm2-port-picks">
              <span className="field-label">Atau ambil port dari aplikasi PM2</span>
              <div className="chips">
                {pm2PortApps.map((app) => {
                  const appPort = inferAppPort(app);
                  const online = app.process?.status === 'online';
                  return (
                    <button
                      key={app.name}
                      type="button"
                      className={`chip ${appPort === portNum ? 'accent' : ''}`}
                      title={online ? `Aplikasi PM2 online — pakai port ${appPort}` : `Aplikasi PM2 belum online — pakai port ${appPort}`}
                      disabled={saving || appPort === null}
                      onClick={() => {
                        if (appPort === null) return;
                        setPort(String(appPort));
                        setPortResult(null);
                        if (!name.trim()) setName(app.config?.notes?.trim() || app.name);
                        if (!subdomain.trim()) setSubdomain(slugifyName(app.name));
                      }}
                    >
                      <span className="dot" style={{ color: online ? 'var(--success)' : 'var(--muted)' }} />
                      <span className="mono">{app.name}</span>
                      <span className="mono">:{appPort}</span>
                    </button>
                  );
                })}
              </div>
              <p className="field-hint">Klik nama aplikasi untuk mengisi port, nama, dan subdomain otomatis.</p>
            </div>
          ) : null}
        </div>

        <div className="preview-box" aria-label="Pratinjau arah trafik">
          <span className={`preview-tag ${proxyOn ? 'is-proxied' : 'is-dns'}`}>
            {!cfEnabled ? 'Cloudflare OFF · nginx saja' : proxyOn ? 'Proxy ON' : `DNS only · TTL ${ttlLabel}`}
          </span>
          <span className="preview-url">
            {scheme}://{fqdn || 'subdomain.domain'}
          </span>
          <span className="arrow">→</span>
          <span className="preview-target">127.0.0.1:{portValid ? portNum : 'port'}</span>
        </div>

        <div className={`proxy-card ${proxyOn ? 'is-proxied' : 'is-dns'}`}>
          <div className="proxy-icon">
            <IconCloud size={22} />
          </div>
          <div className="proxy-info">
            <strong>
              {!cfEnabled
                ? 'Cloudflare OFF (belum diatur)'
                : proxyOn
                  ? 'Proxy aktif (awan oranye)'
                  : 'DNS only (awan abu-abu)'}
            </strong>
            <p>
              {!cfEnabled
                ? 'Fitur proxy, DNS otomatis, dan origin rule nonaktif sampai API token Cloudflare diisi di menu Pengaturan.'
                : proxyOn
                  ? 'Pointing otomatis: record DNS, HTTPS, dan port origin diatur panel. Tidak perlu setting lain.'
                  : 'Trafik langsung ke IP VPS lewat HTTP. Atur TTL manual di bawah, seperti di Cloudflare.'}
            </p>
          </div>
          <button
            type="button"
            className="switch"
            role="switch"
            aria-checked={proxyOn}
            aria-label="Proxy Cloudflare"
            disabled={saving || !cfEnabled}
            onClick={() => setProxied((v) => !v)}
          >
            <span className="switch-track" />
          </button>
        </div>

        {cfEnabled && !proxyOn ? (
          <div className="field ttl-field">
            <label htmlFor="entry-ttl">TTL (Time to Live)</label>
            <div className="ttl-row">
              <select
                id="entry-ttl"
                className="select"
                value={ttlChoice}
                onChange={(e) => setTtlChoice(e.target.value)}
                disabled={saving}
              >
                {TTL_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
                <option value={CUSTOM_TTL}>Kustom (detik)…</option>
              </select>
              {ttlChoice === CUSTOM_TTL ? (
                <input
                  id="entry-ttl-custom"
                  className="input mono"
                  type="number"
                  inputMode="numeric"
                  min={60}
                  max={86400}
                  value={customTtl}
                  onChange={(e) => setCustomTtl(e.target.value)}
                  placeholder="120"
                  aria-label="TTL kustom dalam detik"
                  disabled={saving}
                />
              ) : null}
            </div>
            <p className="field-hint">Isi 60–86400 detik untuk DNS only. Semakin kecil TTL, semakin cepat perubahan DNS menyebar.</p>
          </div>
        ) : null}

        <div className="check-row">
          <div>
            <strong>Mapping aktif</strong>
            <p>Jika nonaktif, route nginx dimatikan sementara tetapi record DNS tetap disimpan.</p>
          </div>
          <button
            type="button"
            className="switch"
            role="switch"
            aria-checked={enabled}
            aria-label="Mapping aktif"
            disabled={saving}
            onClick={() => setEnabled((v) => !v)}
          >
            <span className="switch-track" />
          </button>
        </div>

        <div className="field">
          <label htmlFor="entry-notes">Catatan (opsional)</label>
          <textarea
            id="entry-notes"
            className="textarea"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Contoh: bot telegram polling, jangan matikan PM2"
            maxLength={300}
            disabled={saving}
          />
        </div>
      </form>
    </Modal>
  );
}
