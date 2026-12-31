import { useEffect, useMemo, useState } from 'react';
import type { MetaResponse, PublicLicenseResult } from '../../src/shared/types';
import { normalizeLicenseCode, validateSubdomainLabel } from '../../src/shared/validation';
import { ApiRequestError, api, formatDate } from './api';
import { IconActivity, IconSearch, IconTerminal } from './icons';
import { Brand, Contacts, CopyButton, Footer } from './ui';

interface LookupResponse {
  ok: true;
  license: PublicLicenseResult;
}

export function UserApp({ meta }: { meta: MetaResponse }) {
  const settings = meta.settings;
  const domains = meta.domains.map((d) => d.name);
  const [ip, setIp] = useState('');
  const [domain, setDomain] = useState(domains[0] ?? '');
  const [subdomain, setSubdomain] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [result, setResult] = useState<PublicLicenseResult | null>(null);
  const [lockedIp, setLockedIp] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [lookupIp, setLookupIp] = useState('');
  const [lookupMsg, setLookupMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  useEffect(() => {
    if (!domains.includes(domain) && domains[0]) setDomain(domains[0]);
  }, [domains, domain]);

  const cleanSub = subdomain.trim().toLowerCase();
  const subError = cleanSub ? validateSubdomainLabel(cleanSub) : null;
  const previewFqdn = cleanSub && !subError ? `${cleanSub}.${domain}` : `${cleanSub || 'sub'}.${domain}`;
  const previewNs = `ns-${previewFqdn}`;

  const activeDomain = useMemo(() => (domains.includes(domain) ? domain : domains[0] ?? ''), [domain, domains]);

  async function checkIp(value: string) {
    const trimmed = value.trim();
    setLookupMsg(null);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed)) return;
    setChecking(true);
    try {
      const res = await api<LookupResponse>(`/api/public/licenses/lookup?ip=${encodeURIComponent(trimmed)}`);
      setResult(res.license);
      setLockedIp(res.license.ip);
      setError(null);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 404) {
        setLockedIp(null);
      } else {
        setLookupMsg({ kind: 'error', text: err instanceof Error ? err.message : 'Gagal mengecek IP.' });
      }
    } finally {
      setChecking(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (lockedIp && ip.trim() === lockedIp) {
      setError({ message: 'IP VPS ini sudah memiliki lisensi dan tidak bisa diubah lagi.', field: 'ip' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await api<{ ok: true; license: PublicLicenseResult }>('/api/public/licenses', {
        method: 'POST',
        body: { ip: ip.trim(), domain: activeDomain, subdomain: cleanSub },
      });
      setResult(res.license);
      setLockedIp(res.license.ip);
    } catch (err) {
      if (err instanceof ApiRequestError) setError({ message: err.message, field: err.field });
      else setError({ message: 'Gagal membuat lisensi.' });
    } finally {
      setSubmitting(false);
    }
  }

  async function onSubmitLookup(e: React.FormEvent) {
    e.preventDefault();
    setLookupMsg(null);
    setChecking(true);
    try {
      const res = await api<LookupResponse>(`/api/public/licenses/lookup?ip=${encodeURIComponent(lookupIp.trim())}`);
      setResult(res.license);
      setLockedIp(res.license.ip);
      setIp(res.license.ip);
      setLookupMsg({ kind: 'info', text: 'Lisensi ditemukan. Form dikunci untuk IP ini.' });
    } catch (err) {
      if (err instanceof ApiRequestError) setLookupMsg({ kind: 'error', text: err.message });
      else setLookupMsg({ kind: 'error', text: 'Gagal mengecek lisensi.' });
    } finally {
      setChecking(false);
    }
  }

  function resetForm() {
    setResult(null);
    setLockedIp(null);
    setIp('');
    setSubdomain('');
    setError(null);
    setLookupMsg(null);
    setLookupIp('');
  }

  return (
    <div className="shell">
      <header className="topbar">
        <Brand title={settings.siteTitle} tag="license portal" />
        <Contacts settings={settings} />
      </header>

      <main>
        <section className="hero">
          <div>
            <span className="hero__eyebrow">
              <IconTerminal width={14} height={14} /> SlowDNS · NS ns-&lt;subdomain&gt;
            </span>
            <h1 className="hero__title">Subdomain SlowDNS untuk VPS kamu, otomatis lewat kode lisensi.</h1>
            <p className="hero__lead">{settings.siteDescription}</p>
            <ol className="steps-mini">
              <li>
                Isi <strong>IP VPS</strong>, pilih domain, lalu tulis subdomain (contoh <span className="mono">sg</span>{' '}
                → <span className="mono">sg.own.web.id</span>).
              </li>
              <li>
                Kamu mendapat kode lisensi <span className="mono">DRS-XXXX-XXXX-XXXX</span>. Satu IP VPS hanya untuk satu
                lisensi dan tidak bisa diubah lagi.
              </li>
              <li>
                Saat setup di VPS, pilih <strong>opsi 2 (kode lisensi)</strong>. Record{' '}
                <span className="mono">A</span> dan <span className="mono">NS ns-&lt;subdomain&gt;</span> dibuat otomatis
                di Cloudflare.
              </li>
            </ol>
          </div>

          <div>
            {result ? (
              <div className="card result" aria-live="polite">
                <div className="card__head" style={{ marginBottom: 0 }}>
                  <div>
                    <h2 className="card__title">Lisensi berhasil dibuat</h2>
                    <p className="card__sub">{lockedIp ? `Terdaftar untuk IP ${result.ip}` : 'Simpan kode ini baik-baik.'}</p>
                  </div>
                  <span className={`badge ${result.status === 'active' ? 'badge--ok' : 'badge--warn'}`}>
                    {result.status === 'active' ? 'DNS aktif' : result.status === 'revoked' ? 'dicabut' : 'menunggu setup'}
                  </span>
                </div>

                <div className="code-box">
                  <span className="code-box__value" aria-label="Kode lisensi">
                    {normalizeLicenseCode(result.code)}
                  </span>
                  <CopyButton value={result.code} label="Salin kode" />
                </div>

                <table className="records">
                  <thead>
                    <tr>
                      <th>Record</th>
                      <th>Nama</th>
                      <th>Isi</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        <span className="badge badge--muted">A</span>
                      </td>
                      <td className="mono">{result.fqdn}</td>
                      <td className="mono">{result.ip}</td>
                    </tr>
                    <tr>
                      <td>
                        <span className="badge badge--muted">NS</span>
                      </td>
                      <td className="mono">{result.nsFqdn}</td>
                      <td className="mono">{result.fqdn}</td>
                    </tr>
                  </tbody>
                </table>

                <div className="alert alert--info">
                  <IconActivity width={18} height={18} style={{ flex: 'none', marginTop: 2 }} />
                  <span>
                    Record A dan NS dibuat otomatis saat kode dipakai di setup (opsi 2). Subdomain SlowDNS:{' '}
                    <strong className="mono">{result.nsFqdn}</strong>.
                  </span>
                </div>

                <ol className="ordered">
                  <li>Masuk ke VPS lalu jalankan setup autoscript-vip.</li>
                  <li>
                    Pilih menu subdomain <strong>opsi 2 — kode lisensi</strong>.
                  </li>
                  <li>
                    Tempel kode <span className="mono">{result.code}</span>, lalu tunggu proses selesai.
                  </li>
                </ol>

                <div>
                  <button type="button" className="btn btn--ghost" onClick={resetForm}>
                    Buat lisensi untuk IP lain
                  </button>
                </div>
              </div>
            ) : (
              <div className="card">
                <div className="card__head">
                  <div>
                    <h2 className="card__title">Buat kode lisensi</h2>
                    <p className="card__sub">Isi data VPS kamu. Setelah tersimpan, data tidak bisa diubah dari halaman ini.</p>
                  </div>
                </div>

                {domains.length === 0 ? (
                  <div className="alert alert--warn">Belum ada domain aktif. Hubungi admin untuk menambahkan domain.</div>
                ) : null}

                <form className="form" onSubmit={onSubmit} noValidate>
                  {error ? (
                    <div className="alert alert--error" role="alert">
                      {error.message}
                    </div>
                  ) : null}

                  <div className="field">
                    <label className="field__label" htmlFor="ip">
                      IP VPS
                    </label>
                    <input
                      id="ip"
                      className="control mono"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="203.0.113.10"
                      value={ip}
                      onChange={(e) => setIp(e.target.value)}
                      onBlur={(e) => {
                        if (e.target.value.trim() !== lockedIp) void checkIp(e.target.value);
                      }}
                      aria-invalid={error?.field === 'ip' ? 'true' : undefined}
                      disabled={submitting}
                      required
                    />
                    {lockedIp ? (
                      <span className="field__hint">IP ini sudah punya lisensi — form dikunci agar tidak dobel.</span>
                    ) : (
                      <span className="field__hint">{checking ? 'Mengecek IP…' : 'IP publik VPS (IPv4).'}</span>
                    )}
                    {error?.field === 'ip' ? <span className="field__error">{error.message}</span> : null}
                  </div>

                  <div className="field">
                    <label className="field__label" htmlFor="domain">
                      Domain
                    </label>
                    <select
                      id="domain"
                      className="control"
                      value={activeDomain}
                      onChange={(e) => setDomain(e.target.value)}
                      disabled={submitting || domains.length === 0}
                      aria-invalid={error?.field === 'domain' ? 'true' : undefined}
                    >
                      {domains.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                    {error?.field === 'domain' ? <span className="field__error">{error.message}</span> : null}
                  </div>

                  <div className="field">
                    <label className="field__label" htmlFor="subdomain">
                      Subdomain
                    </label>
                    <div className="input-group">
                      <input
                        id="subdomain"
                        className="control mono"
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder="sg"
                        maxLength={30}
                        value={subdomain}
                        onChange={(e) => setSubdomain(e.target.value.toLowerCase())}
                        aria-invalid={error?.field === 'subdomain' || subError ? 'true' : undefined}
                        disabled={submitting}
                        required
                      />
                      <span className="input-group__suffix">.{activeDomain}</span>
                    </div>
                    {subError ? (
                      <span className="field__error">{subError}</span>
                    ) : error?.field === 'subdomain' ? (
                      <span className="field__error">{error.message}</span>
                    ) : (
                      <span className="field__hint">Satu label saja: huruf kecil, angka, tanda hubung.</span>
                    )}
                  </div>

                  <div className="preview" aria-live="polite">
                    <div className="preview__row">
                      <span className="preview__key">Subdomain</span>
                      <span className="preview__val">{previewFqdn}</span>
                    </div>
                    <div className="preview__row">
                      <span className="preview__key">NS SlowDNS</span>
                      <span className="preview__val">{previewNs}</span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="btn btn--primary btn--block"
                    disabled={submitting || !domains.length || Boolean(subError) || (lockedIp === ip.trim() && Boolean(lockedIp))}
                  >
                    {submitting ? 'Membuat kode lisensi…' : 'Buat Kode Lisensi'}
                  </button>
                </form>

                <div className="lookup">
                  <p className="card__sub">
                    Sudah pernah membuat dan lupa kodenya? Cek pakai IP VPS.
                  </p>
                  <form className="lookup__row" onSubmit={onSubmitLookup}>
                    <label htmlFor="lookup-ip" className="sr-only" style={{ position: 'absolute', left: -9999 }}>
                      Cek lisensi dari IP VPS
                    </label>
                    <input
                      id="lookup-ip"
                      className="control mono"
                      placeholder="Cek lisensi dari IP VPS"
                      inputMode="decimal"
                      value={lookupIp}
                      onChange={(e) => setLookupIp(e.target.value)}
                      disabled={checking}
                    />
                    <button type="submit" className="btn" disabled={checking || !lookupIp.trim()}>
                      <IconSearch width={16} height={16} />
                      {checking ? 'Mengecek…' : 'Cek'}
                    </button>
                  </form>
                  {lookupMsg ? (
                    <div className={`alert ${lookupMsg.kind === 'error' ? 'alert--error' : 'alert--info'}`} role="status">
                      {lookupMsg.text}
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </section>
      </main>

      <Footer settings={settings} />
    </div>
  );
}

export function ResultMeta({ license }: { license: PublicLicenseResult }) {
  return <span className="card__sub">Dibuat {formatDate(license.createdAt)}</span>;
}
