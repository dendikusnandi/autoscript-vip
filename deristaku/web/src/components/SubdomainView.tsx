import { useCallback, useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import type {
  GeneratedSubdomain,
  SubdomainListData,
  WebSiteFile,
  WebSiteView,
} from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { IconAlert, IconCheck, IconExternal, IconGlobe, IconTrash } from './Icons';
import { Modal } from './Modal';
import { useToast } from './Toast';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_FILES = 200;

type BusyKey = string | null;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso;
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Gagal membaca file ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function relativeUploadPath(file: File): string {
  const withPath = file as File & { webkitRelativePath?: string };
  const rel = withPath.webkitRelativePath;
  if (rel && rel.includes('/')) {
    const parts = rel.split('/');
    parts.shift();
    const rest = parts.join('/');
    if (rest) return rest;
  }
  return file.name;
}

const folderInputProps = { webkitdirectory: '', directory: '' } as InputHTMLAttributes<HTMLInputElement>;

export function SubdomainView() {
  const toast = useToast();
  const [data, setData] = useState<SubdomainListData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyKey>(null);
  const [lastCreated, setLastCreated] = useState<GeneratedSubdomain | null>(null);
  const [customLabel, setCustomLabel] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<GeneratedSubdomain | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const folderInputs = useRef<Record<string, HTMLInputElement | null>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await api.subdomains();
      setData(next);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Gagal memuat data subdomain.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const zone = data?.status.zone ?? 'dendikusnandi.my.id';

  async function generateRandom() {
    setBusy('random');
    setUploadNote(null);
    try {
      const result = await api.createSubdomain({ kind: 'random' });
      setLastCreated(result.data.subdomain);
      toast.success(`Subdomain ${result.data.subdomain.fqdn} berhasil dibuat.`);
      for (const w of result.warnings) toast.warn(w);
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Gagal membuat subdomain random.');
    } finally {
      setBusy(null);
    }
  }

  async function createCustom() {
    setCustomError(null);
    const label = customLabel.trim();
    if (!label) {
      setCustomError('Masukkan nama subdomain, contoh: vpnku');
      return;
    }
    setBusy('custom');
    try {
      const result = await api.createSubdomain({ kind: 'custom', label });
      setLastCreated(result.data.subdomain);
      setCustomLabel('');
      toast.success(`Subdomain ${result.data.subdomain.fqdn} berhasil dibuat.`);
      for (const w of result.warnings) toast.warn(w);
      await load();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Gagal membuat subdomain.';
      setCustomError(message);
    } finally {
      setBusy(null);
    }
  }

  async function confirmRemove() {
    if (!removeTarget) return;
    setBusy(`remove:${removeTarget.id}`);
    setRemoveError(null);
    try {
      const result = await api.removeSubdomain(removeTarget.id);
      toast.success(`Subdomain ${result.data.removed.fqdn} dihapus.`);
      for (const w of result.data.warnings) toast.warn(w);
      if (lastCreated?.id === removeTarget.id) setLastCreated(null);
      setRemoveTarget(null);
      await load();
    } catch (err) {
      setRemoveError(err instanceof ApiError ? err.message : 'Gagal menghapus subdomain.');
    } finally {
      setBusy(null);
    }
  }

  async function handleUpload(site: WebSiteView, fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setUploadNote(null);
    if (files.length > MAX_FILES) {
      toast.error(`Maksimal ${MAX_FILES} file sekali upload.`);
      return;
    }
    let total = 0;
    for (const file of files) {
      if (file.size > MAX_FILE_BYTES) {
        toast.error(`File ${file.name} terlalu besar (maksimal 5 MB per file).`);
        return;
      }
      total += file.size;
    }
    if (total > MAX_TOTAL_BYTES) {
      toast.error('Total ukuran upload terlalu besar (maksimal 12 MB sekali upload).');
      return;
    }

    setBusy(`upload:${site.id}`);
    try {
      const payload = [];
      for (const file of files) {
        payload.push({ path: relativeUploadPath(file), contentBase64: await fileToBase64(file) });
      }
      const result = await api.uploadWebFiles(site.id, payload);
      const { uploaded, replaced } = result.data;
      const parts: string[] = [];
      if (uploaded.length > 0) parts.push(`${uploaded.length} file baru`);
      if (replaced.length > 0) parts.push(`${replaced.length} file diganti`);
      toast.success(`Upload ke ${site.fqdn} selesai: ${parts.join(', ') || `${files.length} file`}.`);
      setUploadNote(`Terakhir upload ${files.length} file ke ${site.fqdn}.`);
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Gagal mengupload file.');
    } finally {
      setBusy(null);
      if (fileInputs.current[site.id]) fileInputs.current[site.id]!.value = '';
      if (folderInputs.current[site.id]) folderInputs.current[site.id]!.value = '';
    }
  }

  async function handleDeleteFile(site: WebSiteView, file: WebSiteFile) {
    setBusy(`delfile:${site.id}:${file.path}`);
    try {
      await api.deleteWebFile(site.id, file.path);
      toast.success(`File ${file.path} dihapus.`);
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Gagal menghapus file.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Subdomain</h1>
          <p className="page-sub">
            Generate subdomain random 5 digit (<span className="mono">free-XXXXX</span>) lengkap dengan SlowDNS dan Web
            Deristaku, atau pakai subdomain sendiri.
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={loading || busy !== null}>
            {loading ? <span className="spinner" /> : null}
            Muat ulang
          </button>
        </div>
      </div>

      {loadError ? (
        <div className="banner error" role="alert">
          <IconAlert size={16} />
          <span>{loadError}</span>
        </div>
      ) : null}

      {data ? (
        <div className="stats">
          <div className="stat">
            <div className="stat-label">Domain</div>
            <div className="stat-value mono">{data.status.zone}</div>
          </div>
          <div className="stat">
            <div className="stat-label">Token Cloudflare</div>
            <div className="stat-value">
              <span className={`chip ${data.status.cfConfigured ? 'ok' : 'warn'}`}>
                {data.status.cfConfigured ? 'Terisi' : 'Belum diatur'}
              </span>
            </div>
          </div>
          <div className="stat">
            <div className="stat-label">SlowDNS</div>
            <div className="stat-value">
              <span className={`chip ${data.status.slowdnsAvailable ? 'ok' : 'warn'}`}>
                {data.status.slowdnsAvailable ? 'Aktif' : 'Belum terpasang'}
              </span>
            </div>
          </div>
          <div className="stat">
            <div className="stat-label">Slot random</div>
            <div className="stat-value mono">
              {data.status.randomUsed}/{data.status.maxRandom}
            </div>
          </div>
        </div>
      ) : null}

      {lastCreated ? (
        <div className="banner success" role="status">
          <IconCheck size={16} />
          <div className="subdomain-lines">
            <span>
              Subdomain dibuat: <strong className="mono">{lastCreated.fqdn}</strong>
            </span>
            {lastCreated.slowdnsFqdn ? (
              <span>
                SlowDNS: <span className="mono">{lastCreated.slowdnsFqdn}</span>
              </span>
            ) : null}
            {lastCreated.webFqdn ? (
              <span>
                Web Deristaku: <span className="mono">{lastCreated.webFqdn}</span>
              </span>
            ) : null}
            {lastCreated.kind === 'custom' ? <span>Subdomain sendiri: hanya record A (abu-abu, TTL 5 menit).</span> : null}
          </div>
        </div>
      ) : null}

      <div className="stack">
        <section className="card">
          <div className="card-head subdomain-card-head">
            <div>
              <h2 className="card-title">Generate random 5 digit</h2>
              <p className="card-desc">
                Sistem memilih angka unik 5 digit lalu membuat: <span className="mono">free-XXXXX.{zone}</span> (A abu-abu,
                TTL 5 menit), <span className="mono">dns.free-XXXXX.{zone}</span> (NS SlowDNS), dan{' '}
                <span className="mono">webXXXXX.{zone}</span> (Web Deristaku).
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void generateRandom()}
              disabled={busy !== null || !data || !data.status.cfConfigured || data.status.randomUsed >= data.status.maxRandom}
            >
              {busy === 'random' ? <span className="spinner" /> : <IconGlobe size={16} />}
              {busy === 'random' ? 'Membuat…' : 'Generate Random'}
            </button>
          </div>
          <div className="card-body">
            {data && !data.status.cfConfigured ? (
              <div className="banner warn">
                <IconAlert size={16} />
                <span>Token Cloudflare belum diisi. Simpan token dulu di menu Pengaturan.</span>
              </div>
            ) : null}
            {data && data.status.randomUsed >= data.status.maxRandom ? (
              <div className="banner warn">
                <IconAlert size={16} />
                <span>Slot random penuh ({data.status.maxRandom}). Hapus salah satu subdomain untuk mengosongkan slot.</span>
              </div>
            ) : null}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Subdomain sendiri</h2>
              <p className="card-desc">
                Cukup masukkan nama subdomain. Hanya record A abu-abu (TTL 5 menit) yang dibuat — tanpa SlowDNS dan tanpa
                Web Deristaku.
              </p>
            </div>
          </div>
          <div className="card-body stack">
            <div className="field">
              <label className="field-label" htmlFor="custom-subdomain">
                Nama subdomain
              </label>
              <div className="subdomain-input-row">
                <input
                  id="custom-subdomain"
                  className="input mono"
                  placeholder="vpnku"
                  value={customLabel}
                  onChange={(e) => {
                    setCustomLabel(e.target.value);
                    setCustomError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void createCustom();
                  }}
                  disabled={busy !== null}
                />
                <span className="subdomain-suffix mono">.{zone}</span>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void createCustom()}
                  disabled={busy !== null || !data?.status.cfConfigured}
                >
                  {busy === 'custom' ? <span className="spinner" /> : null}
                  {busy === 'custom' ? 'Membuat…' : 'Buat'}
                </button>
              </div>
              {customError ? (
                <span className="field-hint subdomain-error" role="alert">
                  {customError}
                </span>
              ) : (
                <span className="field-hint">Huruf kecil, angka, dan tanda minus. Contoh: vpnku atau vpn.sg</span>
              )}
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Daftar subdomain</h2>
              <p className="card-desc">Semua subdomain yang dibuat lewat panel atau menu terminal.</p>
            </div>
          </div>
          <div className="card-body">
            {loading && !data ? (
              <div className="skeleton" style={{ height: 90 }} />
            ) : data && data.subdomains.length > 0 ? (
              <div className="subdomain-list">
                {data.subdomains.map((item) => (
                  <div key={item.id} className="subdomain-row">
                    <div className="subdomain-main">
                      <div className="subdomain-fqdn mono">
                        {item.fqdn}{' '}
                        <span className={`chip ${item.kind === 'random' ? 'accent' : ''}`}>
                          {item.kind === 'random' ? 'random' : 'sendiri'}
                        </span>
                      </div>
                      <div className="subdomain-lines">
                        <span>Dibuat {formatDate(item.createdAt)}</span>
                        {item.slowdnsFqdn ? (
                          <span>
                            SlowDNS: <span className="mono">{item.slowdnsFqdn}</span>
                          </span>
                        ) : (
                          <span>SlowDNS: tidak dibuat (subdomain sendiri)</span>
                        )}
                        {item.webFqdn ? (
                          <span>
                            Web Deristaku: <span className="mono">{item.webFqdn}</span>
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="subdomain-actions">
                      <button
                        type="button"
                        className="btn-icon danger"
                        title="Hapus subdomain"
                        aria-label={`Hapus ${item.fqdn}`}
                        onClick={() => {
                          setRemoveError(null);
                          setRemoveTarget(item);
                        }}
                        disabled={busy !== null}
                      >
                        <IconTrash size={16} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty">
                <IconGlobe size={26} />
                <p>Belum ada subdomain. Klik Generate Random atau buat subdomain sendiri di atas.</p>
              </div>
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Web Deristaku</h2>
              <p className="card-desc">
                Upload file dari perangkat (HP/laptop) untuk situs <span className="mono">webXXXXX</span>. File{' '}
                <span className="mono">index.html</span> tampil di alamat utama; folder dipertahankan.
              </p>
            </div>
          </div>
          <div className="card-body">
            {uploadNote ? (
              <div className="banner success" role="status">
                <IconCheck size={16} />
                <span>{uploadNote}</span>
              </div>
            ) : null}
            {data && data.webSites.length > 0 ? (
              <div className="stack">
                {data.webSites.map((site) => (
                  <div key={site.id} className="web-site">
                    <div className="web-site-head">
                      <a
                        className="web-site-link mono"
                        href={`https://${site.fqdn}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {site.fqdn} <IconExternal size={13} />
                      </a>
                      <div className="subdomain-actions">
                        <input
                          ref={(el) => {
                            fileInputs.current[site.id] = el;
                          }}
                          type="file"
                          multiple
                          hidden
                          onChange={(e) => void handleUpload(site, e.target.files)}
                        />
                        <input
                          ref={(el) => {
                            folderInputs.current[site.id] = el;
                          }}
                          type="file"
                          multiple
                          hidden
                          {...folderInputProps}
                          onChange={(e) => void handleUpload(site, e.target.files)}
                        />
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => fileInputs.current[site.id]?.click()}
                          disabled={busy !== null}
                        >
                          {busy === `upload:${site.id}` ? <span className="spinner" /> : null}
                          Upload file
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => folderInputs.current[site.id]?.click()}
                          disabled={busy !== null}
                        >
                          Upload folder
                        </button>
                      </div>
                    </div>
                    {site.files.length > 0 ? (
                      <ul className="web-file-list">
                        {site.files.map((file) => (
                          <li key={file.path} className="web-file-row">
                            <span className="web-file-path mono">{file.path}</span>
                            <span className="web-file-meta">
                              <span>{formatBytes(file.size)}</span>
                              <button
                                type="button"
                                className="btn-icon danger"
                                title={`Hapus ${file.path}`}
                                aria-label={`Hapus file ${file.path}`}
                                onClick={() => void handleDeleteFile(site, file)}
                                disabled={busy !== null}
                              >
                                {busy === `delfile:${site.id}:${file.path}` ? (
                                  <span className="spinner" />
                                ) : (
                                  <IconTrash size={14} />
                                )}
                              </button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="card-desc">Belum ada file. Upload file dari perangkat untuk memulai.</p>
                    )}
                    <p className="card-desc">
                      {site.files.length} file · {formatBytes(site.totalBytes)} · maks 5 MB/file, 12 MB sekali upload.
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty">
                <IconGlobe size={26} />
                <p>Belum ada Web Deristaku. Generate subdomain random untuk membuat situs webXXXXX.</p>
              </div>
            )}
          </div>
        </section>
      </div>

      {removeTarget ? (
        <Modal
          title="Hapus subdomain?"
          subtitle={`${removeTarget.fqdn} akan dihapus dari Cloudflare dan daftar panel.`}
          onClose={() => setRemoveTarget(null)}
          busy={busy === `remove:${removeTarget.id}`}
          size="sm"
          footer={
            <>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setRemoveTarget(null)}
                disabled={busy === `remove:${removeTarget.id}`}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void confirmRemove()}
                disabled={busy === `remove:${removeTarget.id}`}
              >
                {busy === `remove:${removeTarget.id}` ? <span className="spinner" /> : null}
                {busy === `remove:${removeTarget.id}` ? 'Menghapus…' : 'Hapus'}
              </button>
            </>
          }
        >
          <div className="modal-body">
            {removeError ? (
              <div className="banner error" role="alert">
                <IconAlert size={16} />
                <span>{removeError}</span>
              </div>
            ) : null}
            <div className="banner warn">
              <IconAlert size={16} />
              <span>
                Record DNS dan origin rule milik subdomain ini akan dihapus dari Cloudflare.
                {removeTarget.slowdnsFqdn
                  ? ` Layanan SlowDNS ${removeTarget.slowdnsFqdn} dihentikan dan dihapus dari router.`
                  : ''}
                {removeTarget.webFqdn ? ` Folder situs ${removeTarget.webFqdn} dan konfigurasi nginx-nya ikut dihapus.` : ''}
              </span>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
