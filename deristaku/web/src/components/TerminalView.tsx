import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { SystemTool, TerminalJob } from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { FolderPicker } from './FolderPicker';
import { SystemToolsCard } from './SystemToolsCard';
import { IconFolder, IconStop, IconTerminal, IconTrash } from './Icons';

interface TermEntry {
  id: string;
  command: string;
  cwd: string;
  output: string;
  status: TerminalJob['status'];
  exitCode: number | null;
  durationMs: number | null;
  truncated: boolean;
}

const QUICK_COMMANDS: { label: string; command: string }[] = [
  { label: 'npm install', command: 'npm install' },
  { label: 'npm install -g pm2', command: 'npm install -g pm2' },
  { label: 'pip install requirements', command: 'pip3 install -r requirements.txt' },
  { label: 'git pull', command: 'git pull' },
  { label: 'ls -la', command: 'ls -la' },
  { label: 'cek disk', command: 'df -h' },
  { label: 'cek RAM', command: 'free -h' },
];

const HISTORY_KEY = 'deristaku-terminal-history';

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(-40) : [];
  } catch {
    return [];
  }
}

function saveHistory(items: string[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(-40)));
  } catch {
    // Abaikan bila storage tidak tersedia.
  }
}

export function TerminalView() {
  const [cwd, setCwd] = useState('');
  const [input, setInput] = useState('');
  const [entries, setEntries] = useState<TermEntry[]>([]);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [histIndex, setHistIndex] = useState(-1);
  const [tools, setTools] = useState<SystemTool[]>([]);
  const [toolsLoading, setToolsLoading] = useState(true);
  const outputRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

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
    void loadTools();
  }, [loadTools]);

  useEffect(() => {
    if (outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [entries]);

  function updateEntry(id: string, patch: Partial<TermEntry>) {
    setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }

  async function pollJob(job: TerminalJob, entryId: string) {
    let current = job;
    while (current.status === 'running') {
      await new Promise((resolve) => window.setTimeout(resolve, 650));
      try {
        current = await api.terminalJob(job.id);
      } catch (err) {
        updateEntry(entryId, {
          status: 'error',
          output: `${current.output}\n${err instanceof ApiError ? err.message : 'Koneksi ke panel terputus.'}`,
        });
        setRunningId(null);
        return;
      }
      updateEntry(entryId, {
        output: current.output,
        status: current.status,
        exitCode: current.exitCode,
        durationMs: current.durationMs,
        truncated: current.truncated,
      });
    }
    setRunningId(null);
    void loadTools();
  }

  async function runCommand(rawCommand: string) {
    const command = rawCommand.trim();
    if (!command || runningId) return;
    const nextHistory = [...history.filter((h) => h !== command), command].slice(-40);
    setHistory(nextHistory);
    saveHistory(nextHistory);
    setHistIndex(-1);
    setInput('');

    const tempId = `local-${Date.now()}`;
    setEntries((prev) => [
      ...prev.slice(-29),
      {
        id: tempId,
        command,
        cwd: cwd || '',
        output: '',
        status: 'running',
        exitCode: null,
        durationMs: null,
        truncated: false,
      },
    ]);
    setRunningId(tempId);
    try {
      const job = await api.runTerminal(command, cwd || undefined);
      setEntries((prev) => prev.map((e) => (e.id === tempId ? { ...e, id: job.id, cwd: job.cwd, output: job.output } : e)));
      setRunningId(job.id);
      if (!cwd) setCwd(job.cwd);
      await pollJob(job, job.id);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Gagal menjalankan perintah.';
      updateEntry(tempId, { status: 'error', output: message });
      setRunningId(null);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void runCommand(input);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowUp') {
      if (history.length === 0) return;
      e.preventDefault();
      const nextIdx = histIndex === -1 ? history.length - 1 : Math.max(0, histIndex - 1);
      setHistIndex(nextIdx);
      setInput(history[nextIdx] ?? '');
    } else if (e.key === 'ArrowDown') {
      if (histIndex === -1) return;
      e.preventDefault();
      const nextIdx = histIndex + 1;
      if (nextIdx >= history.length) {
        setHistIndex(-1);
        setInput('');
      } else {
        setHistIndex(nextIdx);
        setInput(history[nextIdx] ?? '');
      }
    }
  }

  async function cancelRunning() {
    if (!runningId) return;
    try {
      await api.cancelTerminalJob(runningId);
    } catch {
      // Job mungkin sudah selesai.
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Terminal</h1>
          <p className="page-sub">
            Jalankan perintah shell langsung di VPS lewat browser: pasang paket, clone repositori, cek log, dan lainnya.
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setPickerOpen(true)} disabled={Boolean(runningId)}>
            <IconFolder size={16} />
            {cwd ? 'Ubah Folder' : 'Pilih Folder'}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setEntries([])}
            disabled={Boolean(runningId) || entries.length === 0}
          >
            <IconTrash size={16} />
            Bersihkan Layar
          </button>
        </div>
      </div>

      <section className="terminal-shell">
        <div className="terminal-bar">
          <div className="terminal-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="terminal-title">
            <IconTerminal size={15} />
            <span>deristaku@vps</span>
            <span className="terminal-cwd mono">{cwd || 'folder default server'}</span>
          </div>
        </div>

        <div className="terminal-output" ref={outputRef}>
          {entries.length === 0 ? (
            <div className="terminal-welcome">
              <div className="terminal-ascii">Deristaku Terminal</div>
              <p>
                Ketik perintah lalu tekan Enter. Contoh: <span className="mono">npm install</span> di folder bot, atau pilih
                perintah cepat di bawah. Folder bisa dipilih lewat tombol <em>Pilih Folder</em>.
              </p>
              <p className="terminal-dim">
                Perintah yang mengubah/menghapus sistem secara berbahaya (rm -rf /, reboot, mkfs) diblokir otomatis.
              </p>
            </div>
          ) : null}
          {entries.map((entry) => (
            <div key={entry.id} className={`term-entry ${entry.status}`}>
              <div className="term-cmdline">
                <span className="term-prompt">$</span>
                <span className="term-command">{entry.command}</span>
                {entry.cwd ? <span className="term-cwd-chip mono">{entry.cwd}</span> : null}
              </div>
              {entry.output ? <pre className="term-output">{entry.output}</pre> : null}
              <div className="term-foot">
                {entry.status === 'running' ? (
                  <span className="term-running">
                    <span className="spinner" /> Menjalankan…
                  </span>
                ) : entry.status === 'timeout' ? (
                  <span className="term-fail">Waktu habis</span>
                ) : entry.status === 'error' ? (
                  <span className="term-fail">Gagal dijalankan</span>
                ) : entry.exitCode === 0 ? (
                  <span className="term-ok">
                    Selesai (exit 0{entry.durationMs !== null ? ` · ${(entry.durationMs / 1000).toFixed(1)}s` : ''})
                  </span>
                ) : (
                  <span className="term-fail">
                    Gagal (exit {entry.exitCode ?? '?'}
                    {entry.durationMs !== null ? ` · ${(entry.durationMs / 1000).toFixed(1)}s` : ''})
                  </span>
                )}
                {entry.truncated ? <span className="term-fail">Output dipotong</span> : null}
              </div>
            </div>
          ))}
        </div>

        <form className="terminal-input-bar" onSubmit={submit}>
          <span className="term-prompt">$</span>
          <input
            ref={inputRef}
            className="terminal-input mono"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={runningId ? 'Perintah sedang berjalan…' : 'Ketik perintah, contoh: npm install'}
            autoComplete="off"
            spellCheck={false}
            aria-label="Perintah terminal"
            disabled={Boolean(runningId)}
          />
          {runningId ? (
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void cancelRunning()}>
              <IconStop size={14} />
              Hentikan
            </button>
          ) : (
            <button type="submit" className="btn btn-primary btn-sm" disabled={!input.trim()}>
              Jalankan
            </button>
          )}
        </form>
      </section>

      <div className="quick-cmds">
        <span className="quick-label">Perintah cepat:</span>
        {QUICK_COMMANDS.map((q) => (
          <button
            key={q.command}
            type="button"
            className="chip mono"
            disabled={Boolean(runningId)}
            onClick={() => {
              setInput(q.command);
              inputRef.current?.focus();
            }}
            title={q.command}
          >
            {q.label}
          </button>
        ))}
      </div>

      <SystemToolsCard tools={tools} loading={toolsLoading} simulate={false} onRefresh={() => void loadTools()} />

      {pickerOpen ? (
        <FolderPicker
          title="Pilih folder terminal"
          initialPath={cwd || undefined}
          onClose={() => setPickerOpen(false)}
          onSelect={(picked) => {
            setPickerOpen(false);
            setCwd(picked);
          }}
        />
      ) : null}
    </div>
  );
}
