import { useCallback, useEffect, useRef, useState } from 'react';
import type { Pm2Logs } from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { IconAlert, IconFileText, IconSync } from './Icons';
import { Modal } from './Modal';

interface LogsModalProps {
  name: string;
  onClose: () => void;
}

type LogTab = 'all' | 'out' | 'err';

export function LogsModal({ name, onClose }: LogsModalProps) {
  const [lines, setLines] = useState(200);
  const [tab, setTab] = useState<LogTab>('all');
  const [logs, setLogs] = useState<Pm2Logs | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const preRef = useRef<HTMLPreElement | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await api.pm2Logs(name, lines);
        setLogs(data);
        setError(null);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Gagal memuat log.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [name, lines],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!auto) return;
    const timer = window.setInterval(() => void load(true), 2500);
    return () => window.clearInterval(timer);
  }, [auto, load]);

  useEffect(() => {
    if (auto && preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [logs, auto]);

  let content = '';
  if (logs) {
    if (tab === 'out') content = logs.stdout || '(belum ada output)';
    else if (tab === 'err') content = logs.stderr || '(tidak ada error)';
    else {
      const parts = [logs.stdout && `--- stdout ---\n${logs.stdout}`, logs.stderr && `--- stderr ---\n${logs.stderr}`].filter(Boolean);
      content = parts.join('\n\n') || '(belum ada log)';
    }
  }

  return (
    <Modal
      title={`Log: ${name}`}
      subtitle={logs ? `${logs.outPath ?? ''}${logs.errPath ? ` · ${logs.errPath}` : ''}` : 'Memuat log PM2…'}
      onClose={onClose}
      footer={
        <>
          <label className="inline-check">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            <span>Ikuti otomatis</span>
          </label>
          <span className="grow" />
          <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={loading}>
            {loading ? <span className="spinner" /> : <IconSync size={15} />}
            Muat ulang
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Tutup
          </button>
        </>
      }
    >
      <div className="modal-body logs-modal">
        <div className="logs-toolbar">
          <div className="seg">
            <button type="button" className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>
              Gabungan
            </button>
            <button type="button" className={tab === 'out' ? 'active' : ''} onClick={() => setTab('out')}>
              Output
            </button>
            <button type="button" className={tab === 'err' ? 'active' : ''} onClick={() => setTab('err')}>
              Error
            </button>
          </div>
          <label className="logs-lines">
            <span>Baris</span>
            <select
              className="select"
              value={lines}
              onChange={(e) => setLines(Number(e.target.value))}
              aria-label="Jumlah baris log"
            >
              <option value={100}>100</option>
              <option value={200}>200</option>
              <option value={500}>500</option>
              <option value={1000}>1000</option>
            </select>
          </label>
        </div>

        {error ? (
          <div className="banner error" role="alert">
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        <pre className="terminal-pre logs-pre" ref={preRef}>
          {content || (loading ? 'Memuat log…' : '')}
        </pre>
        {logs ? (
          <p className="field-hint">
            <IconFileText size={13} /> Menampilkan maksimal {logs.lines} baris terakhir.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
