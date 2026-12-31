import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AdminSettings, DomainInfo, EventInfo, LicenseInfo, PublicSettings } from '../../src/shared/types';
import { ApiRequestError, api, formatDate } from './api';
import {
  IconActivity,
  IconEdit,
  IconGlobe,
  IconLock,
  IconLogout,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconShield,
  IconTrash,
  IconX,
} from './icons';
import { Brand, CopyButton, Footer, statusBadge, useToast } from './ui';

type Tab = 'licenses' | 'domains' | 'settings' | 'events';

interface LicenseForm {
  ip: string;
  domain: string;
  subdomain: string;
  notes: string;
  status: 'issued' | 'active' | 'revoked';
  skipDnsCheck: boolean;
}

const EMPTY_FORM: LicenseForm = {
  ip: '',
  domain: '',
  subdomain: '',
  notes: '',
  status: 'issued',
  skipDnsCheck: false,
};

function subOnly(fqdn: string, domain: string): string {
  const suffix = `.${domain}`;
  return fqdn.endsWith(suffix) ? fqdn.slice(0, -suffix.length) : fqdn;
}

export function AdminApp({ initialSettings }: { initialSettings: PublicSettings }) {
  const [auth, setAuth] = useState<'checking' | 'login' | 'authed'>('checking');
  const [tab, setTab] = useState<Tab>('licenses');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const { show, node: toastNode } = useToast();

  const [licenses, setLicenses] = useState<LicenseInfo[] | null>(null);
  const [domains, setDomains] = useState<DomainInfo[] | null>(null);
  const [events, setEvents] = useState<EventInfo[] | null>(null);
  const [settings, setSettings] = useState<AdminSettings | null>(null);

  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [modal, setModal] = useState<{ mode: 'create' } | { mode: 'edit'; license: LicenseInfo } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LicenseInfo | null>(null);
  const [form, setForm] = useState<LicenseForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<{ message: string; field?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const [newDomain, setNewDomain] = useState('');
  const [domainError, setDomainError] = useState('');
  const [siteForm, setSiteForm] = useState<PublicSettings>(initialSettings);
  const [passForm, setPassForm] = useState({ current: '', next: '', confirm: '' });
  const [passError, setPassError] = useState('');

  const handleAuthError = useCallback((err: unknown) => {
    if (err instanceof ApiRequestError && err.status === 401) {
      setAuth('login');
      return true;
    }
    return false;
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [lic, dom, ev, st] = await Promise.all([
        api<{ ok: true; licenses: LicenseInfo[] }>('/api/admin/licenses'),
        api<{ ok: true; domains: DomainInfo[] }>('/api/admin/domains'),
        api<{ ok: true; events: EventInfo[] }>('/api/admin/events?limit=150'),
        api<{ ok: true; settings: AdminSettings }>('/api/admin/settings'),
      ]);
      setLicenses(lic.licenses);
      setDomains(dom.domains);
      setEvents(ev.events);
      setSettings(st.settings);
      setSiteForm({
        siteTitle: st.settings.siteTitle,
        siteDescription: st.settings.siteDescription,
        contactWhatsapp: st.settings.contactWhatsapp,
        contactTelegram: st.settings.contactTelegram,
        contactNote: st.settings.contactNote,
        registrationOpen: st.settings.registrationOpen,
      });
    } catch (err) {
      if (!handleAuthError(err)) show(err instanceof Error ? err.message : 'Gagal memuat data.', 'error');
    }
  }, [handleAuthError, show]);

  const reloadLicenses = useCallback(async () => {
    const [lic, ev] = await Promise.all([
      api<{ ok: true; licenses: LicenseInfo[] }>('/api/admin/licenses'),
      api<{ ok: true; events: EventInfo[] }>('/api/admin/events?limit=150'),
    ]);
    setLicenses(lic.licenses);
    setEvents(ev.events);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<{ ok: true; authenticated: boolean }>('/api/admin/session')
      .then((res) => {
        if (cancelled) return;
        if (res.authenticated) {
          setAuth('authed');
          void loadAll();
        } else {
          setAuth('login');
        }
      })
      .catch(() => {
        if (!cancelled) setAuth('login');
      });
    return () => {
      cancelled = true;
    };
  }, [loadAll]);

  async function onLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError('');
    setLoginBusy(true);
    try {
      await api<{ ok: true }>('/api/admin/login', { method: 'POST', body: { password } });
      setPassword('');
      setAuth('authed');
      await loadAll();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Gagal masuk.');
    } finally {
      setLoginBusy(false);
    }
  }

  async function onLogout() {
    try {
      await api('/api/admin/logout', { method: 'POST' });
    } catch {
      // sesi sudah tidak aktif
    }
    setAuth('login');
  }

  const filtered = useMemo(() => {
    if (!licenses) return [];
    const needle = q.trim().toLowerCase();
    return licenses.filter((l) => {
      if (statusFilter && l.status !== statusFilter) return false;
      if (!needle) return true;
      return [l.code, l.ip, l.fqdn, l.nsFqdn, l.notes].some((v) => v.toLowerCase().includes(needle));
    });
  }, [licenses, q, statusFilter]);

  const stats = useMemo(() => {
    const list = licenses ?? [];
    return {
      total: list.length,
      active: list.filter((l) => l.status === 'active').length,
      waiting: list.filter((l) => l.status === 'issued').length,
    };
  }, [licenses]);

  function openCreate() {
    setForm({ ...EMPTY_FORM, domain: domains?.[0]?.name ?? '' });
    setFormError(null);
    setModal({ mode: 'create' });
  }

  function openEdit(license: LicenseInfo) {
    setForm({
      ip: license.ip,
      domain: license.domain,
      subdomain: subOnly(license.fqdn, license.domain),
      notes: license.notes,
      status: license.status,
      skipDnsCheck: false,
    });
    setFormError(null);
    setModal({ mode: 'edit', license });
  }

  async function onSaveLicense(e: React.FormEvent) {
    e.preventDefault();
    if (!modal) return;
    setSaving(true);
    setFormError(null);
    try {
      if (modal.mode === 'create') {
        await api('/api/admin/licenses', {
          method: 'POST',
          body: {
            ip: form.ip.trim(),
            domain: form.domain,
            subdomain: form.subdomain.trim(),
            notes: form.notes,
            skipDnsCheck: form.skipDnsCheck,
          },
        });
        show('Lisensi berhasil dibuat.');
      } else {
        await api(`/api/admin/licenses/${modal.license.id}`, {
          method: 'PUT',
          body: {
            ip: form.ip.trim(),
            domain: form.domain,
            subdomain: form.subdomain.trim(),
            notes: form.notes,
            status: form.status,
          },
        });
        show('Lisensi berhasil diperbarui.');
      }
      setModal(null);
      await reloadLicenses();
    } catch (err) {
      if (!handleAuthError(err)) {
        setFormError({
          message: err instanceof Error ? err.message : 'Gagal menyimpan.',
          field: err instanceof ApiRequestError ? err.field : undefined,
        });
      }
    } finally {
      setSaving(false);
    }
  }

  async function licenseAction(id: number, action: () => Promise<unknown>, successMessage: string) {
    setBusyId(id);
    try {
      await action();
      show(successMessage);
      await reloadLicenses();
    } catch (err) {
      if (!handleAuthError(err)) show(err instanceof Error ? err.message : 'Aksi gagal.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function onDeleteLicense(withDns: boolean) {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    await licenseAction(
      target.id,
      () => api(`/api/admin/licenses/${target.id}${withDns ? '?dns=1' : ''}`, { method: 'DELETE' }),
      withDns ? 'Lisensi dan record DNS dihapus.' : 'Lisensi dihapus.',
    );
  }

  async function onAddDomain(e: React.FormEvent) {
    e.preventDefault();
    setDomainError('');
    try {
      await api('/api/admin/domains', { method: 'POST', body: { name: newDomain.trim() } });
      setNewDomain('');
      show('Domain ditambahkan.');
      const dom = await api<{ ok: true; domains: DomainInfo[] }>('/api/admin/domains');
      setDomains(dom.domains);
    } catch (err) {
      if (!handleAuthError(err)) setDomainError(err instanceof Error ? err.message : 'Gagal menambah domain.');
    }
  }

  async function domainAction(id: number, action: () => Promise<unknown>, successMessage: string) {
    setBusyId(id);
    try {
      await action();
      show(successMessage);
      const dom = await api<{ ok: true; domains: DomainInfo[] }>('/api/admin/domains');
      setDomains(dom.domains);
    } catch (err) {
      if (!handleAuthError(err)) show(err instanceof Error ? err.message : 'Aksi gagal.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function onSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api<{ ok: true; settings: AdminSettings }>('/api/admin/settings', {
        method: 'PUT',
        body: siteForm,
      });
      setSettings(res.settings);
      show('Pengaturan disimpan.');
    } catch (err) {
      if (!handleAuthError(err)) show(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function onChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPassError('');
    if (passForm.next !== passForm.confirm) {
      setPassError('Konfirmasi password tidak sama.');
      return;
    }
    setSaving(true);
    try {
      await api('/api/admin/password', {
        method: 'POST',
        body: { current: passForm.current, next: passForm.next },
      });
      setPassForm({ current: '', next: '', confirm: '' });
      show('Password admin diganti.');
    } catch (err) {
      if (!handleAuthError(err)) setPassError(err instanceof Error ? err.message : 'Gagal mengganti password.');
    } finally {
      setSaving(false);
    }
  }

  if (auth === 'checking') {
    return (
      <div className="shell admin-shell">
        <div className="topbar">
          <Brand title={initialSettings.siteTitle} tag="admin panel" />
        </div>
        <div className="skeleton-row" style={{ height: 180 }} />
      </div>
    );
  }

  if (auth === 'login') {
    return (
      <div className="login-wrap">
        <div className="card login-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
            <span className="brand__mark" aria-hidden="true">
              <IconLock width={20} height={20} />
            </span>
            <div>
              <h1 className="card__title">Admin Panel</h1>
              <p className="card__sub">Khusus pemilik layanan.</p>
            </div>
          </div>
          <form className="form" onSubmit={onLogin}>
            {loginError ? (
              <div className="alert alert--error" role="alert">
                {loginError}
              </div>
            ) : null}
            <div className="field">
              <label className="field__label" htmlFor="admin-password">
                Password admin
              </label>
              <input
                id="admin-password"
                type="password"
                className="control"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={loginBusy}
                autoFocus
                required
              />
            </div>
            <button type="submit" className="btn btn--primary btn--block" disabled={loginBusy || !password}>
              {loginBusy ? 'Masuk…' : 'Masuk'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const domainNames = (domains ?? []).map((d) => d.name);
  const formDomain = domains?.some((d) => d.name === form.domain) ? form.domain : domainNames[0] ?? '';
  const previewFqdn = form.subdomain.trim() ? `${form.subdomain.trim().toLowerCase()}.${formDomain}` : `sub.${formDomain}`;

  return (
    <div className="shell admin-shell">
      <header className="topbar">
        <Brand title={settings?.siteTitle ?? initialSettings.siteTitle} tag="admin panel" />
        <div className="contacts">
          {settings?.simulate ? <span className="badge badge--warn">mode simulasi</span> : null}
          {settings?.cloudflareConfigured ? (
            <span className="badge badge--ok">Cloudflare siap</span>
          ) : (
            <span className="badge badge--muted">Cloudflare belum diatur</span>
          )}
          <button type="button" className="btn btn--sm" onClick={onLogout}>
            <IconLogout width={16} height={16} />
            Keluar
          </button>
        </div>
      </header>

      <main>
        <h1 className="sr-only">Panel admin {settings?.siteTitle ?? initialSettings.siteTitle}</h1>
        <div className="tabs" role="tablist" aria-label="Menu admin">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'licenses'}
            className="tab"
            onClick={() => setTab('licenses')}
          >
            <IconShield width={16} height={16} /> Lisensi
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'domains'}
            className="tab"
            onClick={() => setTab('domains')}
          >
            <IconGlobe width={16} height={16} /> Domain
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'settings'}
            className="tab"
            onClick={() => setTab('settings')}
          >
            <IconSettings width={16} height={16} /> Pengaturan
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'events'}
            className="tab"
            onClick={() => {
              setTab('events');
              api<{ ok: true; events: EventInfo[] }>('/api/admin/events?limit=150')
                .then((res) => setEvents(res.events))
                .catch(handleAuthError);
            }}
          >
            <IconActivity width={16} height={16} /> Log
          </button>
        </div>

        {tab === 'licenses' ? (
          <>
            <div className="stats">
              <div className="stat">
                <div className="stat__value">{stats.total}</div>
                <div className="stat__label">Total lisensi</div>
              </div>
              <div className="stat">
                <div className="stat__value">{stats.active}</div>
                <div className="stat__label">Aktif (DNS dibuat)</div>
              </div>
              <div className="stat">
                <div className="stat__value">{stats.waiting}</div>
                <div className="stat__label">Menunggu setup</div>
              </div>
            </div>

            <div className="card card--flush">
              <div className="toolbar">
                <div className="toolbar__group">
                  <div className="search">
                    <IconSearch width={16} height={16} />
                    <input
                      className="control"
                      placeholder="Cari kode, IP, subdomain, catatan…"
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      aria-label="Cari lisensi"
                    />
                  </div>
                  <select
                    className="control"
                    style={{ width: 'auto', minWidth: 150 }}
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    aria-label="Filter status"
                  >
                    <option value="">Semua status</option>
                    <option value="issued">Menunggu</option>
                    <option value="active">Aktif</option>
                    <option value="revoked">Dicabut</option>
                  </select>
                </div>
                <button type="button" className="btn btn--primary" onClick={openCreate} disabled={!domains?.length}>
                  <IconPlus width={16} height={16} /> Tambah Lisensi
                </button>
              </div>

              {licenses === null ? (
                <div style={{ padding: 16, display: 'grid', gap: 8 }}>
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                </div>
              ) : filtered.length === 0 ? (
                <div className="empty">
                  <strong>Belum ada lisensi yang cocok</strong>
                  <span>Ubah pencarian/filter, atau tambah lisensi baru.</span>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Kode</th>
                        <th>IP VPS</th>
                        <th>Subdomain &amp; NS SlowDNS</th>
                        <th>Status</th>
                        <th>DNS</th>
                        <th>Dibuat</th>
                        <th style={{ textAlign: 'right' }}>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((l) => (
                        <tr key={l.id}>
                          <td data-label="Kode">
                            <span className="cell-code">{l.code}</span>
                            <span style={{ marginLeft: 8 }}>
                              <CopyButton value={l.code} label="Salin" />
                            </span>
                          </td>
                          <td data-label="IP VPS" className="mono">
                            {l.ip}
                          </td>
                          <td data-label="Subdomain">
                            <span className="mono">{l.fqdn}</span>
                            <span className="cell-sub mono">{l.nsFqdn}</span>
                            {l.notes ? <span className="cell-sub">{l.notes}</span> : null}
                          </td>
                          <td data-label="Status">{statusBadge(l.status)}</td>
                          <td data-label="DNS">
                            {l.dnsAId && l.dnsNsId ? (
                              <span className="badge badge--ok">lengkap</span>
                            ) : (
                              <span className="badge badge--muted">belum</span>
                            )}
                          </td>
                          <td data-label="Dibuat">
                            <span className="cell-sub">{formatDate(l.createdAt)}</span>
                          </td>
                          <td data-label="Aksi" className="row-actions">
                            <button type="button" className="btn btn--sm" onClick={() => openEdit(l)}>
                              <IconEdit width={14} height={14} /> Edit
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={busyId === l.id || l.status === 'revoked'}
                              onClick={() =>
                                licenseAction(
                                  l.id,
                                  () => api(`/api/admin/licenses/${l.id}/sync`, { method: 'POST' }),
                                  'DNS disinkronkan.',
                                )
                              }
                            >
                              <IconRefresh width={14} height={14} /> Sync DNS
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={busyId === l.id}
                              onClick={() =>
                                licenseAction(
                                  l.id,
                                  () => api(`/api/admin/licenses/${l.id}/regenerate`, { method: 'POST' }),
                                  'Kode lisensi diganti.',
                                )
                              }
                            >
                              Kode baru
                            </button>
                            {l.status === 'revoked' ? (
                              <button
                                type="button"
                                className="btn btn--sm"
                                disabled={busyId === l.id}
                                onClick={() =>
                                  licenseAction(
                                    l.id,
                                    () =>
                                      api(`/api/admin/licenses/${l.id}/status`, {
                                        method: 'POST',
                                        body: { status: l.dnsAId ? 'active' : 'issued' },
                                      }),
                                    'Lisensi diaktifkan kembali.',
                                  )
                                }
                              >
                                Aktifkan
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn--sm"
                                disabled={busyId === l.id}
                                onClick={() =>
                                  licenseAction(
                                    l.id,
                                    () =>
                                      api(`/api/admin/licenses/${l.id}/status`, {
                                        method: 'POST',
                                        body: { status: 'revoked' },
                                      }),
                                    'Lisensi dicabut.',
                                  )
                                }
                              >
                                Cabut
                              </button>
                            )}
                            <button type="button" className="btn btn--sm btn--danger" onClick={() => setDeleteTarget(l)}>
                              <IconTrash width={14} height={14} /> Hapus
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : null}

        {tab === 'domains' ? (
          <div style={{ display: 'grid', gap: 24 }}>
            <div className="card">
              <div className="card__head">
                <div>
                  <h2 className="card__title">Tambah domain</h2>
                  <p className="card__sub">Domain harus sudah aktif (zona) di akun Cloudflare yang sama.</p>
                </div>
              </div>
              <form className="lookup__row" onSubmit={onAddDomain}>
                <input
                  className="control mono"
                  placeholder="contoh.id"
                  value={newDomain}
                  onChange={(e) => setNewDomain(e.target.value.toLowerCase())}
                  aria-label="Nama domain baru"
                  disabled={saving}
                />
                <button type="submit" className="btn btn--primary" disabled={!newDomain.trim()}>
                  <IconPlus width={16} height={16} /> Tambah
                </button>
              </form>
              {domainError ? (
                <div className="alert alert--error" role="alert" style={{ marginTop: 12 }}>
                  {domainError}
                </div>
              ) : null}
            </div>

            <div className="card card--flush">
              <div className="toolbar">
                <div className="card__head" style={{ margin: 0 }}>
                  <div>
                    <h2 className="card__title">Daftar domain</h2>
                    <p className="card__sub">Hanya domain aktif yang muncul di form user.</p>
                  </div>
                </div>
              </div>
              {domains === null ? (
                <div style={{ padding: 16 }}>
                  <div className="skeleton-row" />
                </div>
              ) : domains.length === 0 ? (
                <div className="empty">
                  <strong>Belum ada domain</strong>
                  <span>Tambahkan minimal satu domain di atas.</span>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Domain</th>
                        <th>Zone ID Cloudflare</th>
                        <th>Status</th>
                        <th style={{ textAlign: 'right' }}>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {domains.map((d) => (
                        <tr key={d.id}>
                          <td data-label="Domain" className="mono">
                            {d.name}
                          </td>
                          <td data-label="Zone ID" className="mono">
                            <span className="cell-sub">{d.zoneId ?? '—'}</span>
                          </td>
                          <td data-label="Status">
                            {d.active ? (
                              <span className="badge badge--ok">aktif</span>
                            ) : (
                              <span className="badge badge--muted">nonaktif</span>
                            )}
                          </td>
                          <td data-label="Aksi" className="row-actions">
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={busyId === d.id}
                              onClick={() =>
                                domainAction(
                                  d.id,
                                  () => api(`/api/admin/domains/${d.id}`, { method: 'PUT', body: { active: !d.active } }),
                                  d.active ? 'Domain dinonaktifkan.' : 'Domain diaktifkan.',
                                )
                              }
                            >
                              {d.active ? 'Nonaktifkan' : 'Aktifkan'}
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={busyId === d.id}
                              onClick={() =>
                                domainAction(
                                  d.id,
                                  () => api(`/api/admin/domains/${d.id}/resync`, { method: 'POST' }),
                                  'Zone ID diperbarui.',
                                )
                              }
                            >
                              <IconRefresh width={14} height={14} /> Resync
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm btn--danger"
                              disabled={busyId === d.id}
                              onClick={() =>
                                domainAction(
                                  d.id,
                                  () => api(`/api/admin/domains/${d.id}`, { method: 'DELETE' }),
                                  'Domain dihapus.',
                                )
                              }
                            >
                              <IconTrash width={14} height={14} /> Hapus
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {tab === 'settings' ? (
          <div style={{ display: 'grid', gap: 24 }}>
            <div className="card">
              <div className="card__head">
                <div>
                  <h2 className="card__title">Pengaturan situs</h2>
                  <p className="card__sub">Tampil di halaman web user.</p>
                </div>
              </div>
              <form className="form" onSubmit={onSaveSettings}>
                <div className="field">
                  <label className="field__label" htmlFor="s-title">
                    Judul situs
                  </label>
                  <input
                    id="s-title"
                    className="control"
                    maxLength={80}
                    value={siteForm.siteTitle}
                    onChange={(e) => setSiteForm({ ...siteForm, siteTitle: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-desc">
                    Deskripsi
                  </label>
                  <textarea
                    id="s-desc"
                    className="control"
                    maxLength={400}
                    value={siteForm.siteDescription}
                    onChange={(e) => setSiteForm({ ...siteForm, siteDescription: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-wa">
                    Kontak WhatsApp
                  </label>
                  <input
                    id="s-wa"
                    className="control mono"
                    placeholder="6281234567890"
                    value={siteForm.contactWhatsapp}
                    onChange={(e) => setSiteForm({ ...siteForm, contactWhatsapp: e.target.value })}
                  />
                  <span className="field__hint">Angka saja atau format 62…; ditampilkan sebagai tombol WhatsApp.</span>
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-tg">
                    Kontak Telegram
                  </label>
                  <input
                    id="s-tg"
                    className="control mono"
                    placeholder="@username"
                    value={siteForm.contactTelegram}
                    onChange={(e) => setSiteForm({ ...siteForm, contactTelegram: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-note">
                    Catatan footer
                  </label>
                  <input
                    id="s-note"
                    className="control"
                    maxLength={300}
                    value={siteForm.contactNote}
                    onChange={(e) => setSiteForm({ ...siteForm, contactNote: e.target.value })}
                  />
                </div>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={siteForm.registrationOpen}
                    onChange={(e) => setSiteForm({ ...siteForm, registrationOpen: e.target.checked })}
                  />
                  Pendaftaran lisensi dibuka di web user
                </label>
                <div>
                  <button type="submit" className="btn btn--primary" disabled={saving}>
                    {saving ? 'Menyimpan…' : 'Simpan pengaturan'}
                  </button>
                </div>
              </form>
            </div>

            <div className="card">
              <div className="card__head">
                <div>
                  <h2 className="card__title">Ganti password admin</h2>
                  <p className="card__sub">Minimal 8 karakter. Password tidak disimpan di repo atau README.</p>
                </div>
              </div>
              <form className="form" onSubmit={onChangePassword}>
                {passError ? (
                  <div className="alert alert--error" role="alert">
                    {passError}
                  </div>
                ) : null}
                <div className="field">
                  <label className="field__label" htmlFor="p-cur">
                    Password saat ini
                  </label>
                  <input
                    id="p-cur"
                    type="password"
                    className="control"
                    autoComplete="current-password"
                    value={passForm.current}
                    onChange={(e) => setPassForm({ ...passForm, current: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="p-new">
                    Password baru
                  </label>
                  <input
                    id="p-new"
                    type="password"
                    className="control"
                    autoComplete="new-password"
                    value={passForm.next}
                    onChange={(e) => setPassForm({ ...passForm, next: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="p-confirm">
                    Ulangi password baru
                  </label>
                  <input
                    id="p-confirm"
                    type="password"
                    className="control"
                    autoComplete="new-password"
                    value={passForm.confirm}
                    onChange={(e) => setPassForm({ ...passForm, confirm: e.target.value })}
                  />
                </div>
                <div>
                  <button
                    type="submit"
                    className="btn btn--primary"
                    disabled={saving || !passForm.current || !passForm.next}
                  >
                    Ganti password
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : null}

        {tab === 'events' ? (
          <div className="card card--flush">
            <div className="toolbar">
              <div>
                <h2 className="card__title">Log aktivitas</h2>
                <p className="card__sub">150 kejadian terakhir.</p>
              </div>
              <div className="toolbar__group" style={{ flex: '0 0 auto' }}>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() =>
                    api<{ ok: true; events: EventInfo[] }>('/api/admin/events?limit=150')
                      .then((res) => setEvents(res.events))
                      .catch((err: unknown) => {
                        if (!handleAuthError(err)) show('Gagal memuat log.', 'error');
                      })
                  }
                >
                  <IconRefresh width={14} height={14} /> Muat ulang
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--danger"
                  onClick={() => {
                    if (!window.confirm('Bersihkan semua log?')) return;
                    api('/api/admin/events', { method: 'DELETE' })
                      .then(() => {
                        setEvents([]);
                        show('Log dibersihkan.');
                      })
                      .catch((err: unknown) => {
                        if (!handleAuthError(err)) show('Gagal membersihkan log.', 'error');
                      });
                  }}
                >
                  <IconTrash width={14} height={14} /> Bersihkan
                </button>
              </div>
            </div>
            {events === null ? (
              <div style={{ padding: 16 }}>
                <div className="skeleton-row" />
              </div>
            ) : events.length === 0 ? (
              <div className="empty">
                <strong>Belum ada aktivitas</strong>
              </div>
            ) : (
              <ul className="event-list">
                {events.map((ev) => (
                  <li key={ev.id}>
                    <div className="event-list__meta">
                      <span className="badge badge--muted">{ev.type}</span>
                      <span className="event-list__time">{formatDate(ev.createdAt)}</span>
                    </div>
                    <span>{ev.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </main>

      {modal ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Form lisensi">
          <div className="modal">
            <div className="modal__head">
              <h2 className="card__title">{modal.mode === 'create' ? 'Tambah lisensi' : `Edit lisensi ${modal.license.code}`}</h2>
              <button type="button" className="btn btn--icon btn--ghost" onClick={() => setModal(null)} aria-label="Tutup">
                <IconX width={18} height={18} />
              </button>
            </div>
            <form className="form" onSubmit={onSaveLicense} noValidate>
              {formError ? (
                <div className="alert alert--error" role="alert">
                  {formError.message}
                </div>
              ) : null}
              <div className="field">
                <label className="field__label" htmlFor="f-ip">
                  IP VPS
                </label>
                <input
                  id="f-ip"
                  className="control mono"
                  inputMode="decimal"
                  value={form.ip}
                  onChange={(e) => setForm({ ...form, ip: e.target.value })}
                  aria-invalid={formError?.field === 'ip' ? 'true' : undefined}
                  required
                />
              </div>
              <div className="field">
                <label className="field__label" htmlFor="f-domain">
                  Domain
                </label>
                <select
                  id="f-domain"
                  className="control"
                  value={formDomain}
                  onChange={(e) => setForm({ ...form, domain: e.target.value })}
                >
                  {domainNames.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="f-sub">
                  Subdomain
                </label>
                <div className="input-group">
                  <input
                    id="f-sub"
                    className="control mono"
                    value={form.subdomain}
                    onChange={(e) => setForm({ ...form, subdomain: e.target.value.toLowerCase() })}
                    aria-invalid={formError?.field === 'subdomain' ? 'true' : undefined}
                    required
                  />
                  <span className="input-group__suffix">.{formDomain}</span>
                </div>
                {formError?.field === 'subdomain' ? <span className="field__error">{formError.message}</span> : null}
              </div>
              <div className="preview">
                <div className="preview__row">
                  <span className="preview__key">Subdomain</span>
                  <span className="preview__val">{previewFqdn}</span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">NS SlowDNS</span>
                  <span className="preview__val">ns-{previewFqdn}</span>
                </div>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="f-notes">
                  Catatan
                </label>
                <textarea
                  id="f-notes"
                  className="control"
                  maxLength={500}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </div>
              {modal.mode === 'edit' ? (
                <div className="field">
                  <label className="field__label" htmlFor="f-status">
                    Status
                  </label>
                  <select
                    id="f-status"
                    className="control"
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value as LicenseForm['status'] })}
                  >
                    <option value="issued">Menunggu (issued)</option>
                    <option value="active">Aktif (active)</option>
                    <option value="revoked">Dicabut (revoked)</option>
                  </select>
                  <span className="field__hint">
                    Mengubah IP/domain/subdomain yang sudah punya record DNS akan menghapus record lama dan mengembalikan status ke menunggu.
                  </span>
                </div>
              ) : (
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={form.skipDnsCheck}
                    onChange={(e) => setForm({ ...form, skipDnsCheck: e.target.checked })}
                  />
                  Lewati cek DNS Cloudflare (untuk impor record yang sudah ada)
                </label>
              )}
              <div className="modal__actions">
                <button type="button" className="btn" onClick={() => setModal(null)} disabled={saving}>
                  Batal
                </button>
                <button type="submit" className="btn btn--primary" disabled={saving || !formDomain}>
                  {saving ? 'Menyimpan…' : modal.mode === 'create' ? 'Buat lisensi' : 'Simpan perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Hapus lisensi">
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal__head">
              <h2 className="card__title">Hapus lisensi {deleteTarget.code}?</h2>
              <button
                type="button"
                className="btn btn--icon btn--ghost"
                onClick={() => setDeleteTarget(null)}
                aria-label="Tutup"
              >
                <IconX width={18} height={18} />
              </button>
            </div>
            <p className="card__sub">
              Lisensi untuk <span className="mono">{deleteTarget.fqdn}</span> (IP <span className="mono">{deleteTarget.ip}</span>).
              Setelah dihapus, IP tersebut bisa membuat lisensi baru.
            </p>
            <div className="modal__actions">
              <button type="button" className="btn" onClick={() => setDeleteTarget(null)}>
                Batal
              </button>
              <button type="button" className="btn btn--danger" onClick={() => void onDeleteLicense(false)}>
                Hapus lisensi saja
              </button>
              <button type="button" className="btn btn--danger" onClick={() => void onDeleteLicense(true)}>
                Hapus + record DNS
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <Footer settings={settings ?? initialSettings} />
      {toastNode}
    </div>
  );
}
