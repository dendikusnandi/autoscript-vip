import { useEffect, useState } from 'react';
import type { SystemTool, TerminalJob } from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { IconAlert, IconPackage, IconX } from './Icons';
import { useToast } from './Toast';

interface SystemToolsCardProps {
  tools: SystemTool[];
  loading: boolean;
  simulate: boolean;
  onRefresh: () => void;
}

export function SystemToolsCard({ tools, loading, simulate, onRefresh }: SystemToolsCardProps) {
  const toast = useToast();
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [job, setJob] = useState<TerminalJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshedFor, setRefreshedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!job || job.id === refreshedFor) return;
    if (job.status === 'running') {
      const timer = window.setInterval(async () => {
        try {
          const next = await api.terminalJob(job.id);
          setJob(next);
        } catch {
          // Biarkan polling berikutnya mencoba lagi.
        }
      }, 800);
      return () => window.clearInterval(timer);
    }
    setRefreshedFor(job.id);
    setInstallingKey(null);
    if (job.status === 'done' && job.exitCode === 0) {
      toast.success('Instalasi selesai. Status paket diperbarui.');
    } else {
      toast.error('Instalasi gagal. Cek output perintah di bawah.');
    }
    onRefresh();
  }, [job, refreshedFor, onRefresh, toast]);

  async function install(tool: SystemTool) {
    setError(null);
    setInstallingKey(tool.key);
    setRefreshedFor(null);
    try {
      const started = await api.installTool(tool.key);
      setJob(started);
    } catch (err) {
      setInstallingKey(null);
      setError(err instanceof ApiError ? err.message : `Gagal memasang ${tool.label}.`);
    }
  }

  const missing = tools.filter((t) => !t.installed);

  return (
    <section className="card tools-card">
      <div className="card-head">
        <div>
          <h2 className="card-title">
            <IconPackage size={18} /> Paket &amp; Tools Server
          </h2>
          <p className="card-desc">
            Deristaku otomatis mendeteksi tool yang belum terpasang. Pasang sekali klik tanpa mengetik perintah.
            {simulate ? ' (Mode simulasi: pengecekan tetap memakai server ini.)' : ''}
          </p>
        </div>
        <div className="head-actions">
          {!loading && missing.length > 0 ? (
            <span className="chip warn">{missing.length} belum terpasang</span>
          ) : null}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onRefresh} disabled={loading}>
            {loading ? <span className="spinner" /> : null}
            Cek ulang
          </button>
        </div>
      </div>
      <div className="card-body">
        {error ? (
          <div className="banner error" role="alert">
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        {loading && tools.length === 0 ? (
          <div className="tools-grid">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="skeleton tool-skeleton" />
            ))}
          </div>
        ) : (
          <div className="tools-grid">
            {tools.map((tool) => {
              const busy = installingKey === tool.key && job?.status === 'running';
              return (
                <div key={tool.key} className={`tool-item ${tool.installed ? 'ok' : 'missing'}`}>
                  <div className="tool-top">
                    <span className={`tool-dot ${tool.installed ? 'ok' : 'warn'}`} />
                    <strong>{tool.label}</strong>
                    {tool.installed ? (
                      <span className="tool-version mono" title={tool.version ?? ''}>
                        {tool.version ?? 'terpasang'}
                      </span>
                    ) : null}
                  </div>
                  <p className="tool-purpose">{tool.purpose}</p>
                  <div className="tool-foot">
                    {tool.installed ? (
                      <span className="chip ok">Terpasang</span>
                    ) : tool.installable ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={installingKey !== null}
                        onClick={() => void install(tool)}
                      >
                        {busy ? <span className="spinner" /> : null}
                        {busy ? 'Memasang…' : `Pasang ${tool.label}`}
                      </button>
                    ) : (
                      <span className="chip danger">Belum tersedia</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {job ? (
          <div className="install-job">
            <div className="install-job-head">
              <span className="mono">$ {job.command}</span>
              <div className="install-job-status">
                {job.status === 'running' ? (
                  <span className="chip accent">
                    <span className="spinner" /> Berjalan…
                  </span>
                ) : job.exitCode === 0 ? (
                  <span className="chip ok">Selesai</span>
                ) : (
                  <span className="chip danger">Gagal (exit {job.exitCode ?? '?'})</span>
                )}
                {job.status === 'running' ? (
                  <button
                    type="button"
                    className="btn-icon danger"
                    aria-label="Hentikan perintah"
                    onClick={() => {
                      void api.cancelTerminalJob(job.id).catch(() => undefined);
                    }}
                  >
                    <IconX size={16} />
                  </button>
                ) : (
                  <button type="button" className="btn-icon" aria-label="Tutup output" onClick={() => setJob(null)}>
                    <IconX size={16} />
                  </button>
                )}
              </div>
            </div>
            <pre className="terminal-pre install-job-pre">{job.output || 'Menunggu output…'}</pre>
          </div>
        ) : null}
      </div>
    </section>
  );
}
