import { useState } from 'react';
import type { EntryView } from '../../../src/shared/types';
import { useToast } from './Toast';
import {
  IconAlert,
  IconCheck,
  IconCloud,
  IconCopy,
  IconExternal,
  IconGrid,
  IconPencil,
  IconPlug,
  IconPlus,
  IconShield,
  IconSync,
  IconTrash,
} from './Icons';

interface EntriesViewProps {
  entries: EntryView[];
  loading: boolean;
  error: string | null;
  busyId: string | null;
  onRetry: () => void;
  onCreate: () => void;
  onEdit: (entry: EntryView) => void;
  onDelete: (entry: EntryView) => void;
  onSync: (entry: EntryView) => void;
  onToggle: (entry: EntryView) => void;
  cfEnabled: boolean;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return '';
  }
}

function formatTtl(seconds: number): string {
  if (seconds === 1) return 'Auto';
  if (seconds % 86400 === 0) return `${seconds / 86400} hari`;
  if (seconds % 3600 === 0) return `${seconds / 3600} jam`;
  if (seconds % 60 === 0) return `${seconds / 60} menit`;
  return `${seconds} detik`;
}

function DnsChip({ entry }: { entry: EntryView }) {
  if (entry.dnsStatus === 'synced') {
    return (
      <span className="chip ok" title="Record A di Cloudflare tersambung ke IP VPS">
        <span className="dot" />
        DNS tersambung
      </span>
    );
  }
  if (entry.dnsStatus === 'pending') {
    return (
      <span className="chip warn">
        <span className="dot" />
        DNS diproses
      </span>
    );
  }
  if (entry.dnsStatus === 'error') {
    return (
      <span className="chip danger">
        <span className="dot" />
        DNS gagal
      </span>
    );
  }
  return (
    <span className="chip warn" title="Atur token Cloudflare di menu Pengaturan">
      <span className="dot" />
      DNS belum diatur
    </span>
  );
}

export function EntriesView({
  entries,
  loading,
  error,
  busyId,
  onRetry,
  onCreate,
  onEdit,
  onDelete,
  onSync,
  onToggle,
  cfEnabled,
}: EntriesViewProps) {
  const toast = useToast();
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const total = entries.length;
  const active = entries.filter((e) => e.enabled).length;
  const dnsSynced = entries.filter((e) => e.dnsStatus === 'synced').length;
  const portsUp = entries.filter((e) => e.portListening).length;

  async function copyUrl(entry: EntryView) {
    try {
      await navigator.clipboard.writeText(entry.url);
      setCopiedId(entry.id);
      toast.success('URL disalin ke clipboard.');
      window.setTimeout(() => setCopiedId((id) => (id === entry.id ? null : id)), 1800);
    } catch {
      toast.warn('Browser menolak akses clipboard. Salin URL secara manual.');
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Mapping Port &amp; Subdomain</h1>
          <p className="page-sub">
            {cfEnabled
              ? 'Setiap mapping menghubungkan satu subdomain ke satu port di VPS. Panel otomatis membuat record DNS di Cloudflare dan konfigurasi reverse proxy nginx.'
              : 'Setiap mapping menghubungkan satu subdomain ke satu port di VPS lewat reverse proxy nginx. Record DNS Cloudflare nonaktif sampai API token Cloudflare diisi di Pengaturan.'}
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-primary" onClick={onCreate}>
            <IconPlus size={17} />
            Tambah Mapping
          </button>
        </div>
      </div>

      {!cfEnabled ? (
        <div className="banner info" role="status">
          <IconCloud size={16} />
          <span>
            Cloudflare OFF — fitur DNS otomatis, proxy, dan origin rule nonaktif. Isi API token Cloudflare di menu Pengaturan
            untuk mengaktifkannya; mapping dan nginx di VPS tetap bisa dipakai.
          </span>
        </div>
      ) : null}

      <div className="stats">
        <div className="stat">
          <div className="stat-icon">
            <IconGrid size={19} />
          </div>
          <div>
            <div className="stat-label">Total mapping</div>
            <div className="stat-value">{total}</div>
          </div>
        </div>
        <div className="stat">
          <div className="stat-icon ok">
            <IconShield size={19} />
          </div>
          <div>
            <div className="stat-label">Mapping aktif</div>
            <div className="stat-value">{active}</div>
          </div>
        </div>
        <div className="stat">
          <div className="stat-icon cf">
            <IconCloud size={19} />
          </div>
          <div>
            <div className="stat-label">DNS tersambung</div>
            <div className="stat-value">{dnsSynced}</div>
          </div>
        </div>
        <div className="stat">
          <div className="stat-icon muted">
            <IconPlug size={19} />
          </div>
          <div>
            <div className="stat-label">Port sedang jalan</div>
            <div className="stat-value">{portsUp}</div>
          </div>
        </div>
      </div>

      {error ? (
        <div className="banner error" role="alert" style={{ marginBottom: 14, alignItems: 'center' }}>
          <IconAlert size={16} />
          <span style={{ flex: 1 }}>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>
            Coba lagi
          </button>
        </div>
      ) : null}

      {loading && entries.length === 0 ? (
        <div className="entries-grid" aria-label="Memuat data">
          <div className="skeleton" />
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      ) : entries.length === 0 ? (
        <div className="empty">
          <div className="empty-art">
            <IconPlug size={30} />
          </div>
          <h3>Belum ada mapping</h3>
          <p>
            Mulai dengan menambahkan bot Telegram, misalnya subdomain <span className="mono">bot</span> dengan port{' '}
            <span className="mono">3000</span>. Panel akan membuat <span className="mono">bot.domain-anda</span> dan
            meneruskannya ke <span className="mono">127.0.0.1:3000</span>.
          </p>
          <button type="button" className="btn btn-primary" onClick={onCreate}>
            <IconPlus size={17} />
            Tambah mapping pertama
          </button>
        </div>
      ) : (
        <div className="entries-grid">
          {entries.map((entry) => {
            const busy = busyId === entry.id;
            return (
              <article key={entry.id} className={`entry-card ${entry.enabled ? '' : 'off'}`}>
                <div className="entry-top">
                  <div className="entry-title-wrap">
                    <h2 className="entry-name">{entry.name}</h2>
                    <div className="entry-date">Dibuat {formatDate(entry.createdAt)}</div>
                  </div>
                  <span className="chip accent mono" title="Port tujuan di VPS">
                    :{entry.port}
                  </span>
                </div>

                <div className="url-row">
                  <span className="url-text" title={entry.url}>
                    {entry.url}
                  </span>
                  <button
                    type="button"
                    className="btn-icon"
                    aria-label={`Salin URL ${entry.fqdn}`}
                    title="Salin URL"
                    onClick={() => void copyUrl(entry)}
                  >
                    {copiedId === entry.id ? <IconCheck size={16} /> : <IconCopy size={16} />}
                  </button>
                  <a
                    className="btn-icon"
                    href={entry.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label={`Buka ${entry.fqdn} di tab baru`}
                    title="Buka di tab baru"
                  >
                    <IconExternal size={16} />
                  </a>
                </div>

                <div className="chips">
                  <DnsChip entry={entry} />
                  {entry.proxied ? (
                    <span className="chip cf" title="Record Cloudflare berstatus Proxied (oranye)">
                      Proxied CF
                    </span>
                  ) : (
                    <span className="chip" title="Record Cloudflare DNS only (abu-abu) dengan TTL manual">
                      DNS only · TTL {formatTtl(entry.ttl)}
                    </span>
                  )}
                  {!entry.enabled ? (
                    <span className="chip">Nonaktif</span>
                  ) : entry.nginxActive ? (
                    <span className="chip ok">
                      <span className="dot" />
                      Nginx aktif
                    </span>
                  ) : (
                    <span className="chip danger">
                      <span className="dot" />
                      Nginx gagal
                    </span>
                  )}
                  {entry.enabled ? (
                    entry.portListening ? (
                      <span className="chip ok" title="Ada aplikasi yang listen di port ini">
                        Port jalan
                      </span>
                    ) : (
                      <span className="chip" title="Belum ada aplikasi yang listen di port ini">
                        Port mati
                      </span>
                    )
                  ) : null}
                </div>

                {entry.dnsStatus === 'error' && entry.dnsError ? <p className="entry-error">{entry.dnsError}</p> : null}
                {entry.notes ? <p className="entry-notes">{entry.notes}</p> : null}

                <div className="entry-foot">
                  <button
                    type="button"
                    className="switch"
                    role="switch"
                    aria-checked={entry.enabled}
                    aria-label={`${entry.enabled ? 'Nonaktifkan' : 'Aktifkan'} mapping ${entry.name}`}
                    disabled={busy}
                    onClick={() => onToggle(entry)}
                  >
                    <span className="switch-track" />
                    {entry.enabled ? 'Aktif' : 'Nonaktif'}
                  </button>
                  <div className="entry-actions">
                    <button
                      type="button"
                      className="btn-icon"
                      aria-label={`Sinkronkan ${entry.name}`}
                      title={cfEnabled ? 'Sinkronkan DNS & nginx' : 'Cloudflare OFF — isi API token di Pengaturan untuk sinkron DNS'}
                      disabled={busy || !cfEnabled}
                      onClick={() => onSync(entry)}
                    >
                      {busy ? <span className="spinner" /> : <IconSync size={17} />}
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      aria-label={`Edit ${entry.name}`}
                      title="Edit"
                      disabled={busy}
                      onClick={() => onEdit(entry)}
                    >
                      <IconPencil size={17} />
                    </button>
                    <button
                      type="button"
                      className="btn-icon danger"
                      aria-label={`Hapus ${entry.name}`}
                      title="Hapus"
                      disabled={busy}
                      onClick={() => onDelete(entry)}
                    >
                      <IconTrash size={17} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
