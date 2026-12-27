import { useCallback, useEffect, useState } from 'react';
import type {
  Pm2AppDetail,
  Pm2AppInput,
  Pm2AppView,
  Pm2ControlAction,
  Pm2Overview,
  SystemTool,
} from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { inferAppPort } from '../pm2-port-utils';
import { LogsModal } from './LogsModal';
import { Pm2Modal } from './Pm2Modal';
import { SystemToolsCard } from './SystemToolsCard';
import { useToast } from './Toast';
import {
  IconAlert,
  IconCheck,
  IconFileText,
  IconGlobe,
  IconInfo,
  IconPencil,
  IconPlay,
  IconPlus,
  IconPower,
  IconServer,
  IconStop,
  IconSync,
  IconTrash,
  IconX,
} from './Icons';
import { Modal } from './Modal';

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatUptime(ms: number | null): string {
  if (ms === null || ms <= 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}h ${hours}j ${minutes}m`;
  if (hours > 0) return `${hours}j ${minutes}m`;
  return `${minutes}m`;
}

function formatMemory(bytes: number): string {
  if (!bytes) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(iso: string | null): string {
  if (!iso) return 'belum pernah';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function statusChip(status: string | undefined | null): { cls: string; label: string } {
  switch (status) {
    case 'online':
      return { cls: 'ok', label: 'Online' };
    case 'stopped':
      return { cls: 'warn', label: 'Berhenti' };
    case 'errored':
      return { cls: 'danger', label: 'Error' };
    case 'launching':
      return { cls: 'accent', label: 'Menyalakan' };
    case 'stopping':
      return { cls: 'warn', label: 'Menghentikan' };
    case 'unknown':
      return { cls: 'danger', label: 'Tidak diketahui' };
    default:
      return { cls: '', label: 'Belum berjalan' };
  }
}

type ModalState = { mode: 'create' } | { mode: 'edit'; app: Pm2AppView } | null;

interface Pm2ViewProps {
  onCreateMapping: (port: number) => void;
}

export function Pm2View({ onCreateMapping }: Pm2ViewProps) {
  const toast = useToast();
  const [overview, setOverview] = useState<Pm2Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tools, setTools] = useState<SystemTool[]>([]);
  const [toolsLoading, setToolsLoading] = useState(true);
  const [modal, setModal] = useState<ModalState>(null);
  const [logName, setLogName] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Pm2AppView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [startupBusy, setStartupBusy] = useState<'enable' | 'save' | null>(null);
  const [flushBusy, setFlushBusy] = useState(false);
  const [detailName, setDetailName] = useState<string | null>(null);
  const [detail, setDetail] = useState<Pm2AppDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);

  const loadOverview = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await api.pm2Overview();
      setOverview(data);
      setError(null);
    } catch (err) {
      if (!silent) setError(err instanceof ApiError ? err.message : 'Gagal memuat status PM2.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const loadTools = useCallback(async () => {
    setToolsLoading(true);
    try {
      const data = await api.systemTools();
      setTools(data.tools);
    } catch {
      setTools([]);
    } finally {
      setToolsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
    void loadTools();
  }, [loadOverview, loadTools]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadOverview(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loadOverview]);

  async function submitApp(input: Pm2AppInput) {
    const isEdit = modal?.mode === 'edit';
    if (isEdit && modal.mode === 'edit' && modal.app.config) {
      await api.updatePm2App(modal.app.config.id, input);
      toast.success(`Aplikasi "${input.name}" diperbarui dan di-restart.`);
    } else {
      await api.createPm2App(input);
      toast.success(`Aplikasi "${input.name}" dijalankan lewat PM2.`);
    }
    setModal(null);
    await loadOverview();
  }

  async function runAction(app: Pm2AppView, action: Pm2ControlAction) {
    const setBusy = (value: boolean) => {
      if (detailName === app.name) setDetailBusy(value);
      else setBusyName(value ? app.name : null);
    };
    setBusy(true);
    try {
      await api.pm2Action(app.name, action);
      const labels: Record<Pm2ControlAction, string> = {
        start: 'dijalankan',
        stop: 'dihentikan',
        restart: 'di-restart',
        reload: 'di-reload tanpa downtime',
        flush: 'log-nya dibersihkan',
        reset: 'penghitung restart direset',
      };
      toast.success(`"${app.name}" ${labels[action]}.`);
      await loadOverview(true);
      if (action === 'restart' || action === 'start' || action === 'reload') void loadTools();
      if (detailName === app.name) await refreshDetail(app.name);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : `Gagal ${action} aplikasi.`);
    } finally {
      setBusy(false);
    }
  }

  async function refreshDetail(name: string) {
    setDetailLoading(true);
    try {
      const data = await api.pm2Detail(name);
      setDetail(data);
      setDetailError(null);
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : 'Gagal memuat detail aplikasi.');
    } finally {
      setDetailLoading(false);
    }
  }

  function openDetail(name: string) {
    setDetailName(name);
    setDetail(null);
    setDetailError(null);
    void refreshDetail(name);
  }

  async function flushAllLogs() {
    setFlushBusy(true);
    try {
      await api.pm2FlushAll();
      toast.success('Semua log PM2 berhasil dibersihkan.');
      await loadOverview(true);
      if (detailName) await refreshDetail(detailName);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Gagal membersihkan log PM2.');
    } finally {
      setFlushBusy(false);
    }
  }

  async function enableStartup() {
    setStartupBusy('enable');
    try {
      const state = await api.pm2EnableStartup();
      toast.success(state.enabled ? 'Auto-start PM2 saat reboot aktif dan konfigurasi disimpan.' : 'Konfigurasi disimpan.');
      await loadOverview(true);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Gagal mengaktifkan auto-start.');
    } finally {
      setStartupBusy(null);
    }
  }

  async function saveNow() {
    setStartupBusy('save');
    try {
      await api.pm2Save();
      toast.success('Daftar aplikasi PM2 disimpan untuk reboot berikutnya.');
      await loadOverview(true);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Gagal menyimpan konfigurasi PM2.');
    } finally {
      setStartupBusy(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget?.config) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deletePm2App(deleteTarget.config.id);
      toast.success(`Aplikasi "${deleteTarget.name}" dihapus dari PM2.`);
      setDeleteTarget(null);
      await loadOverview(true);
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : 'Gagal menghapus aplikasi.');
    } finally {
      setDeleting(false);
    }
  }

  async function runDetailAction(action: Pm2ControlAction) {
    if (!detailName) return;
    const app = overview?.apps.find((a) => a.name === detailName) ?? {
      name: detailName,
      config: detail?.config ?? null,
      process: null,
    };
    await runAction(app, action);
  }

  const apps = overview?.apps ?? [];
  const onlineCount = apps.filter((a) => a.process?.status === 'online').length;
  const managedCount = apps.filter((a) => a.config).length;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">PM2 Apps</h1>
          <p className="page-sub">
            Jalankan, pantau, dan kelola bot di latar belakang. Aplikasi tetap hidup setelah VPS reboot lewat PM2 Auto-Start.
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void loadOverview()} disabled={loading}>
            {loading ? <span className="spinner" /> : <IconSync size={16} />}
            Muat ulang
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void flushAllLogs()}
            disabled={flushBusy || apps.length === 0 || (overview !== null && !overview.available)}
          >
            {flushBusy ? <span className="spinner" /> : <IconX size={16} />}
            Bersihkan Semua Log
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setModal({ mode: 'create' })}
            disabled={overview !== null && !overview.available}
          >
            <IconPlus size={16} />
            Tambah Aplikasi
          </button>
        </div>
      </div>

      {error ? (
        <div className="banner error" role="alert">
          <IconAlert size={16} />
          <span>{error}</span>
        </div>
      ) : null}

      {overview && !overview.available ? (
        <div className="banner warn" role="alert">
          <IconAlert size={16} />
          <span>
            PM2 belum terpasang di server ini. Pasang lewat kartu <strong>Paket &amp; Tools Server</strong> di bawah (tombol
            &ldquo;Pasang PM2&rdquo;) atau jalankan <span className="mono">npm install -g pm2</span> di Terminal. Setelah terpasang,
            muat ulang halaman ini.
          </span>
        </div>
      ) : null}

      {overview ? (
        <div className="pm2-stats">
          <div className="stat-card">
            <span className="stat-label">Aplikasi terkelola</span>
            <span className="stat-value">{managedCount}</span>
            <span className="stat-sub">
              {apps.length} total proses · {onlineCount} online
            </span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Versi PM2</span>
            <span className="stat-value mono">{overview.version ?? '—'}</span>
            <span className="stat-sub mono">{overview.pm2Home}</span>
          </div>
          <div className={`stat-card startup-card ${overview.startup.enabled ? 'ok' : 'warn'}`}>
            <span className="stat-label">Auto-start saat reboot</span>
            <span className="stat-value-inline">
              {overview.startup.enabled ? <IconCheck size={18} /> : <IconAlert size={18} />}
              {overview.startup.enabled ? 'Aktif' : 'Belum aktif'}
            </span>
            <span className="stat-sub">
              Tersimpan: {formatTime(overview.startup.savedAt)}
              {overview.startup.unit ? ` · ${overview.startup.unit}` : ''}
            </span>
          </div>
          <div className="stat-card startup-actions">
            <span className="stat-label">Jaga setelah reboot</span>
            <div className="startup-buttons">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void enableStartup()}
                disabled={startupBusy !== null || (overview !== null && !overview.available)}
              >
                {startupBusy === 'enable' ? <span className="spinner" /> : <IconPower size={15} />}
                {overview.startup.enabled ? 'Perbarui Auto-Start' : 'Aktifkan Auto-Start'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void saveNow()}
                disabled={startupBusy !== null}
              >
                {startupBusy === 'save' ? <span className="spinner" /> : null}
                Simpan sekarang
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <section className="card pm2-section">
        <div className="card-head">
          <div>
            <h2 className="card-title">
              <IconServer size={18} /> Daftar Aplikasi
            </h2>
            <p className="card-desc">
              Aplikasi yang dibuat lewat panel bisa diedit, dihentikan, di-restart, dilihat log-nya, dan dihapus.
            </p>
          </div>
          {overview?.simulate ? <span className="chip accent">Mode simulasi</span> : null}
        </div>
        <div className="card-body">
          {loading && !overview ? (
            <div className="pm2-list">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="skeleton" style={{ height: 110, borderRadius: 16 }} />
              ))}
            </div>
          ) : null}

          {overview && apps.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <IconServer size={26} />
              </div>
              <strong>Belum ada aplikasi PM2</strong>
              <p>
                Klik <em>Tambah Aplikasi</em>, pilih folder bot (mis. <span className="mono">/root/bot-telegram</span>), lalu
                Deristaku akan mendeteksi skrip dan paket yang belum terpasang.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setModal({ mode: 'create' })}
                disabled={!overview.available}
              >
                <IconPlus size={16} />
                Tambah Aplikasi
              </button>
            </div>
          ) : null}

          {apps.length > 0 ? (
            <div className="pm2-list">
              {apps.map((app) => {
                const proc = app.process;
                const chip = statusChip(proc?.status);
                const busy = busyName === app.name;
                return (
                  <article key={app.name} className={`pm2-app ${proc?.status === 'online' ? 'online' : ''}`}>
                    <div className="pm2-app-main">
                      <div className="pm2-app-head">
                        <span className={`pm2-dot ${proc?.status === 'online' ? 'online' : proc?.status === 'errored' ? 'error' : 'off'}`} />
                        <h3 className="pm2-name">{app.name}</h3>
                        <span className={`chip ${chip.cls}`}>{chip.label}</span>
                        {!app.config ? <span className="chip">Eksternal</span> : null}
                      </div>
                      {app.config?.notes ? <p className="pm2-notes">{app.config.notes}</p> : null}
                      <div className="pm2-meta">
                        <span className="pm2-meta-item">
                          <span className="pm2-meta-label">Folder</span>
                          <span className="mono">{proc?.cwd ?? app.config?.cwd ?? '—'}</span>
                        </span>
                        <span className="pm2-meta-item">
                          <span className="pm2-meta-label">Perintah</span>
                          <span className="mono">
                            {(app.config?.interpreter && app.config.interpreter !== 'none' ? `${app.config.interpreter} ` : '') +
                              (app.config?.script ?? proc?.script ?? '—')}
                            {app.config?.args ? ` ${app.config.args}` : proc?.args ? ` ${proc.args}` : ''}
                          </span>
                        </span>
                      </div>
                      {proc ? (
                        <div className="pm2-metrics">
                          <span>PID <strong className="mono">{proc.pid ?? '—'}</strong></span>
                          <span>CPU <strong>{proc.cpu.toFixed(1)}%</strong></span>
                          <span>RAM <strong>{formatMemory(proc.memory)}</strong></span>
                          <span>Uptime <strong>{formatUptime(proc.uptimeMs)}</strong></span>
                          <span>Restart <strong>{proc.restarts}×</strong></span>
                        </div>
                      ) : (
                        <p className="field-hint">Proses belum berjalan di PM2. Klik Start untuk menyalakan.</p>
                      )}
                    </div>
                    <div className="pm2-app-actions">
                      {proc?.status === 'online' ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy}
                          onClick={() => void runAction(app, 'stop')}
                        >
                          {busy ? <span className="spinner" /> : <IconStop size={14} />}
                          Stop
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy || (app.config === null && proc === null)}
                          onClick={() => void runAction(app, 'start')}
                        >
                          {busy ? <span className="spinner" /> : <IconPlay size={14} />}
                          Start
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busy || (app.config === null && proc === null)}
                        onClick={() => void runAction(app, 'restart')}
                      >
                        <IconSync size={14} />
                        Restart
                      </button>
                      {proc?.status === 'online' ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy}
                          onClick={() => void runAction(app, 'reload')}
                          title="Reload tanpa downtime (cluster mode) atau restart singkat (fork mode)"
                        >
                          <IconSync size={14} />
                          Reload
                        </button>
                      ) : null}
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLogName(app.name)}>
                        <IconFileText size={14} />
                        Log
                      </button>
                      {proc ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy}
                          onClick={() => void runAction(app, 'flush')}
                          title="Kosongkan isi file log aplikasi ini"
                        >
                          <IconX size={14} />
                          Flush log
                        </button>
                      ) : null}
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => openDetail(app.name)}>
                        <IconInfo size={14} />
                        Detail
                      </button>
                      {inferAppPort(app) !== null ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            const port = inferAppPort(app);
                            if (port !== null) onCreateMapping(port);
                          }}
                          title={`Buat mapping subdomain ke port ${inferAppPort(app)}`}
                        >
                          <IconGlobe size={14} />
                          Mapping
                        </button>
                      ) : null}
                      {app.config ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setModal({ mode: 'edit', app })}
                          >
                            <IconPencil size={14} />
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger-soft btn-sm"
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget(app);
                            }}
                          >
                            <IconTrash size={14} />
                            Hapus
                          </button>
                        </>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}
        </div>
      </section>

      <SystemToolsCard tools={tools} loading={toolsLoading} simulate={overview?.simulate ?? false} onRefresh={() => void loadTools()} />

      {modal ? (
        <Pm2Modal
          mode={modal.mode}
          app={modal.mode === 'edit' ? modal.app : null}
          onClose={() => setModal(null)}
          onSubmit={submitApp}
        />
      ) : null}

      {logName ? <LogsModal name={logName} onClose={() => setLogName(null)} /> : null}

      {detailName ? (
        <Modal
          title={`Detail: ${detailName}`}
          subtitle="Informasi proses PM2, ukuran log, dan aksi cepat."
          onClose={() => setDetailName(null)}
          busy={detailBusy}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setDetailName(null)} disabled={detailBusy}>
                Tutup
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setLogName(detailName);
                  setDetailName(null);
                }}
              >
                <IconFileText size={16} />
                Buka Log
              </button>
            </>
          }
        >
          <div className="modal-body">
            {detailError ? (
              <div className="banner error" role="alert">
                <IconAlert size={16} />
                <span>{detailError}</span>
              </div>
            ) : null}
            {detailLoading && !detail ? <div className="skeleton" style={{ height: 220, borderRadius: 14 }} /> : null}
            {detail && !detail.process ? (
              <div className="banner info">
                <IconInfo size={16} />
                <span>Proses belum berjalan di PM2. Jalankan lewat tombol Start di daftar aplikasi.</span>
              </div>
            ) : null}
            {detail?.process ? (
              <>
                <dl className="pm2-detail-grid">
                  <div>
                    <dt>Status</dt>
                    <dd>{detail.process.status}</dd>
                  </div>
                  <div>
                    <dt>PID</dt>
                    <dd className="mono">{detail.process.pid ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>PM2 ID</dt>
                    <dd className="mono">{detail.process.pmId ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>CPU</dt>
                    <dd>{detail.process.cpu.toFixed(1)}%</dd>
                  </div>
                  <div>
                    <dt>RAM</dt>
                    <dd>{formatMemory(detail.process.memory)}</dd>
                  </div>
                  <div>
                    <dt>Uptime</dt>
                    <dd>{formatUptime(detail.process.uptimeMs)}</dd>
                  </div>
                  <div>
                    <dt>Restart</dt>
                    <dd>
                      {detail.process.restarts}× (unstable {detail.process.unstableRestarts})
                    </dd>
                  </div>
                  <div>
                    <dt>Mode</dt>
                    <dd>{detail.process.execMode ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>Node</dt>
                    <dd className="mono">{detail.process.nodeVersion ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>Watch</dt>
                    <dd>{detail.process.watch ? 'Aktif' : 'Nonaktif'}</dd>
                  </div>
                  <div>
                    <dt>Max memory</dt>
                    <dd className="mono">{detail.process.maxMemoryRestart ?? '—'}</dd>
                  </div>
                  <div className="wide">
                    <dt>Skrip</dt>
                    <dd className="mono">
                      {detail.process.script ?? '—'}
                      {detail.process.args ? ` ${detail.process.args}` : ''}
                    </dd>
                  </div>
                  <div className="wide">
                    <dt>Folder</dt>
                    <dd className="mono">{detail.process.cwd ?? '—'}</dd>
                  </div>
                  <div className="wide">
                    <dt>Log output</dt>
                    <dd className="mono">
                      {detail.process.outLog.path ?? '—'} · {formatBytes(detail.process.outLog.sizeBytes)}
                    </dd>
                  </div>
                  <div className="wide">
                    <dt>Log error</dt>
                    <dd className="mono">
                      {detail.process.errLog.path ?? '—'} · {formatBytes(detail.process.errLog.sizeBytes)}
                    </dd>
                  </div>
                </dl>
                <div className="pm2-detail-actions">
                  {detail.process.status === 'online' ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={detailBusy}
                      onClick={() => void runDetailAction('reload')}
                    >
                      <IconSync size={14} />
                      Reload
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={detailBusy}
                    onClick={() => void runDetailAction('flush')}
                  >
                    <IconX size={14} />
                    Flush log
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={detailBusy}
                    onClick={() => void runDetailAction('reset')}
                    title="Nolkan penghitung restart PM2"
                  >
                    <IconSync size={14} />
                    Reset counter
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {deleteTarget ? (
        <Modal
          title="Hapus aplikasi PM2?"
          subtitle={`Aplikasi "${deleteTarget.name}" akan dihentikan dan dihapus dari PM2.`}
          onClose={() => setDeleteTarget(null)}
          busy={deleting}
          size="sm"
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Batal
              </button>
              <button type="button" className="btn btn-danger" onClick={() => void confirmDelete()} disabled={deleting}>
                {deleting ? <span className="spinner" /> : null}
                {deleting ? 'Menghapus…' : 'Hapus'}
              </button>
            </>
          }
        >
          <div className="modal-body">
            {deleteError ? (
              <div className="banner error" role="alert">
                <IconAlert size={16} />
                <span>{deleteError}</span>
              </div>
            ) : null}
            <div className="banner warn">
              <IconAlert size={16} />
              <span>
                Proses <span className="mono">{deleteTarget.name}</span> dihentikan dan konfigurasi PM2-nya dihapus dari panel.
                File kode bot di folder <span className="mono">{deleteTarget.config?.cwd}</span> tidak ikut terhapus, dan mapping
                subdomain di menu Mapping tetap aman.
              </span>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
