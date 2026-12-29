import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { FolderInspect, Pm2AppInput, Pm2AppView, TerminalJob } from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { Pm2FileManager, Pm2FileUpload } from './Pm2FileTools';
import { FolderPicker } from './FolderPicker';
import { IconAlert, IconCheck, IconFolder, IconInfo, IconPackage, IconSearch } from './Icons';
import { Modal } from './Modal';

interface Pm2ModalProps {
  mode: 'create' | 'edit';
  app: Pm2AppView | null;
  onClose: () => void;
  onSubmit: (input: Pm2AppInput) => Promise<void>;
}

const EMPTY: Pm2AppInput = {
  name: '',
  cwd: '',
  script: '',
  args: '',
  interpreter: 'node',
  env: {},
  instances: 1,
  autorestart: true,
  watch: false,
  maxMemoryRestart: '',
  cronRestart: '',
  notes: '',
};

function envToText(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseEnvLines(text: string): { ok: true; env: Record<string, string> } | { ok: false; error: string } {
  const env: Record<string, string> = {};
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx === -1) return { ok: false, error: `Environment baris ${i + 1}: gunakan format KEY=nilai.` };
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      return { ok: false, error: `Environment baris ${i + 1}: nama variabel "${key}" tidak valid.` };
    }
    env[key] = value;
  }
  return { ok: true, env };
}

function applyDetectedPort(result: FolderInspect, current: string): string {
  const detected = result.detectedPort;
  if (!detected) return current;
  if (/^\s*PORT\s*=/m.test(current)) return current;
  const trimmed = current.trim();
  return trimmed ? `${trimmed}\nPORT=${detected.port}` : `PORT=${detected.port}`;
}

function stripAutoPort(text: string, port: number): string {
  const lines = text.split('\n');
  const target = `PORT=${port}`;
  const idx = lines.map((line) => line.trim()).lastIndexOf(target);
  if (idx === -1) return text;
  lines.splice(idx, 1);
  return lines.join('\n').trim();
}

function samePath(a: string, b: string): boolean {
  return a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');
}

async function waitTerminalJob(id: string, onUpdate: (job: TerminalJob) => void): Promise<TerminalJob> {
  for (;;) {
    const job = await api.terminalJob(id);
    onUpdate(job);
    if (job.status !== 'running') return job;
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
}

export function Pm2Modal({ mode, app, onClose, onSubmit }: Pm2ModalProps) {
  const initial = app?.config ?? EMPTY;
  const [name, setName] = useState(initial.name);
  const [cwd, setCwd] = useState(initial.cwd ?? '');
  const [script, setScript] = useState(initial.script);
  const [args, setArgs] = useState(initial.args);
  const [interpreter, setInterpreter] = useState(initial.interpreter || 'node');
  const [instances, setInstances] = useState(String(initial.instances || 1));
  const [autorestart, setAutorestart] = useState(initial.autorestart);
  const [watch, setWatch] = useState(initial.watch);
  const [maxMemory, setMaxMemory] = useState(initial.maxMemoryRestart);
  const [cron, setCron] = useState(initial.cronRestart);
  const [envText, setEnvText] = useState(envToText(initial.env ?? {}));
  const [notes, setNotes] = useState(initial.notes);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [inspect, setInspect] = useState<FolderInspect | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installOutput, setInstallOutput] = useState('');
  const [autoInstall, setAutoInstall] = useState(true);
  const [manualMode, setManualMode] = useState(mode === 'edit');
  const autoPortRef = useRef<number | null>(null);
  const inspectSeq = useRef(0);

  const syncDetectedPort = useCallback((result: FolderInspect) => {
    const nextPort = result.detectedPort?.port ?? null;
    const prevPort = autoPortRef.current;
    autoPortRef.current = nextPort;
    setEnvText((current) => {
      let text = current;
      if (prevPort !== null) text = stripAutoPort(text, prevPort);
      if (nextPort !== null && !/^\s*PORT\s*=/m.test(text)) {
        const trimmed = text.trim();
        text = trimmed ? `${trimmed}\nPORT=${nextPort}` : `PORT=${nextPort}`;
      }
      return text;
    });
  }, []);

  const runInspect = useCallback(
    async (target: string, action: 'reset' | 'selected' | 'keep', scriptOverride?: string) => {
      const raw = target.trim();
      if (!raw) return;
      const seq = ++inspectSeq.current;
      setInspecting(true);
      setInspectError(null);
      try {
        const result = await api.inspectFolder(raw, scriptOverride);
        if (seq !== inspectSeq.current) return;
        setInspect(result);
        const s = result.suggested;
        if (action === 'reset') {
          const needsPick =
            result.candidates.length > 1 &&
            Boolean(s && s.interpreter !== 'none' && result.candidates.includes(s.script));
          if (s) setName((prev) => (!prev.trim() || prev === initial.name ? s.name : prev));
          if (needsPick || !s) {
            setScript('');
            setArgs('');
            setInterpreter('node');
            setManualMode(!s);
          } else {
            setScript(s.script);
            setArgs(s.args);
            setInterpreter(s.interpreter);
            setManualMode(!result.candidates.includes(s.script));
          }
        } else if (action === 'selected') {
          if (s && s.script === scriptOverride) {
            setScript(s.script);
            setArgs(s.args);
            setInterpreter(s.interpreter);
          }
        } else if (s && s.interpreter.includes('/bin/python')) {
          setInterpreter((prev) => (prev === 'python3' ? s.interpreter : prev));
        }
        syncDetectedPort(result);
      } catch (err) {
        if (seq !== inspectSeq.current) return;
        setInspect(null);
        setInspectError(err instanceof ApiError ? err.message : 'Gagal memeriksa folder.');
      } finally {
        if (seq === inspectSeq.current) setInspecting(false);
      }
    },
    [initial.name, syncDetectedPort],
  );

  async function installDeps(target: string, scriptName?: string): Promise<FolderInspect | null> {
    setInstalling(true);
    setInstallOutput('');
    setError(null);
    try {
      const job = await api.pm2InstallDeps(target, scriptName);
      const finalJob = await waitTerminalJob(job.id, (current) => setInstallOutput(current.output));
      setInstallOutput(finalJob.output);
      if (finalJob.status !== 'done' || finalJob.exitCode !== 0) {
        const reason = finalJob.status === 'timeout' ? 'waktu habis' : `kode keluar ${finalJob.exitCode ?? '-'}`;
        setError(`Pemasangan paket gagal (${reason}). Lihat output pemasangan di bawah.`);
        return null;
      }
      const refreshed = await api.inspectFolder(target, scriptName);
      setInspect(refreshed);
      setInspectError(null);
      syncDetectedPort(refreshed);
      const venvInterp = refreshed.suggested?.interpreter;
      if (venvInterp && venvInterp.includes('/bin/python')) {
        setInterpreter((prev) => (prev === 'python3' ? venvInterp : prev));
      }
      return refreshed;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memasang paket.');
      return null;
    } finally {
      setInstalling(false);
    }
  }

  useEffect(() => {
    if (initial.cwd) void runInspect(initial.cwd, 'keep', initial.script || undefined);
    // Hanya saat modal dibuka.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applySuggestion() {
    if (!inspect?.suggested) return;
    const s = inspect.suggested;
    if (!name.trim() || name === initial.name) setName(s.name);
    setCwd(s.cwd);
    setScript(s.script);
    setArgs(s.args);
    setInterpreter(s.interpreter);
    setManualMode(false);
    syncDetectedPort(inspect);
  }

  function selectScriptFile(value: string) {
    if (!value) return;
    setScript(value);
    setManualMode(false);
    setError(null);
    if (value.endsWith('.py')) setInterpreter(venvInterpreter ?? 'python3');
    else if (value.endsWith('.ts') || value.endsWith('.tsx')) setInterpreter('tsx');
    else if (value.endsWith('.sh')) setInterpreter('bash');
    else if (value.endsWith('.js') || value.endsWith('.cjs') || value.endsWith('.mjs')) setInterpreter('node');
    if (cwd.trim()) void runInspect(cwd.trim(), 'selected', value);
  }

  function startNewFolder(nextCwd: string) {
    const prevAuto = autoPortRef.current;
    autoPortRef.current = null;
    if (prevAuto !== null) setEnvText((current) => stripAutoPort(current, prevAuto));
    inspectSeq.current++;
    setCwd(nextCwd);
    setInspect(null);
    setInspectError(null);
    setInstallOutput('');
    setError(null);
    setScript('');
    setArgs('');
    setInterpreter('node');
    setManualMode(false);
    void runInspect(nextCwd, 'reset');
  }

  function handleInspectClick() {
    if (!cwd.trim()) return;
    if (mode === 'create') startNewFolder(cwd.trim());
    else void runInspect(cwd.trim(), 'keep', script.trim() || undefined);
  }

  function ensureUploadFolder(): string | null {
    const cur = cwd.trim();
    if (cur) return cur;
    const base =
      name
        .trim()
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^[-.]+|[-.]+$/g, '') || 'app';
    const next = `/root/${base}`;
    setCwd(next);
    return next;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Nama aplikasi wajib diisi.');
      return;
    }
    if (!cwd.trim()) {
      setError('Pilih folder aplikasi dulu.');
      return;
    }
    if (!script.trim()) {
      setError('Isi file atau command skrip.');
      return;
    }
    setBusy(true);
    let submitInterpreter = interpreter;
    let submitEnvText = envText;
    const chosenScript = script.trim();
    let currentInspect: FolderInspect | null = null;
    try {
      currentInspect = await api.inspectFolder(cwd.trim(), chosenScript);
      setInspect(currentInspect);
      setInspectError(null);
      submitEnvText = applyDetectedPort(currentInspect, submitEnvText);
    } catch {
      currentInspect = inspect && samePath(inspect.path, cwd) ? inspect : null;
    }
    if (currentInspect && currentInspect.installSteps.length > 0 && autoInstall) {
      const refreshed = await installDeps(cwd.trim(), chosenScript);
      if (!refreshed) {
        setBusy(false);
        return;
      }
      if (interpreter === 'python3' && refreshed.suggested?.interpreter.includes('/bin/python')) {
        submitInterpreter = refreshed.suggested.interpreter;
      }
      submitEnvText = applyDetectedPort(refreshed, submitEnvText);
      if (refreshed.installSteps.length > 0) {
        setError('Masih ada paket yang belum terpasang. Periksa output pemasangan lalu coba lagi.');
        setBusy(false);
        return;
      }
    }
    const parsedEnv = parseEnvLines(submitEnvText);
    if (!parsedEnv.ok) {
      setError(parsedEnv.error);
      setBusy(false);
      return;
    }
    const input: Pm2AppInput = {
      name: name.trim(),
      cwd: cwd.trim(),
      script: script.trim(),
      args: args.trim(),
      interpreter: submitInterpreter,
      env: parsedEnv.env,
      instances: submitInterpreter === 'node' ? Math.max(1, Math.min(16, Number(instances) || 1)) : 1,
      autorestart,
      watch,
      maxMemoryRestart: maxMemory.trim(),
      cronRestart: cron.trim(),
      notes: notes.trim(),
    };
    try {
      await onSubmit(input);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menyimpan aplikasi.');
      setBusy(false);
    }
  }

  const venvInterpreter = inspect?.pythonEnv
    ? `${inspect.pythonEnv}/bin/python`
    : interpreter.includes('/bin/python')
      ? interpreter
      : null;

  const candidateDetails = inspect?.candidateInfo ?? [];
  const showFileStep = Boolean(inspect && inspect.candidates.length > 0);
  const showDetails =
    mode === 'edit' || manualMode || !inspect || inspect.candidates.length <= 1 || Boolean(script.trim());
  const submitDisabled = busy || (mode === 'create' && !script.trim());

  if (pickerOpen) {
    return (
      <FolderPicker
        title="Pilih folder aplikasi"
        initialPath={cwd || undefined}
        onClose={() => setPickerOpen(false)}
        onSelect={(picked) => {
          setPickerOpen(false);
          startNewFolder(picked);
        }}
      />
    );
  }

  return (
    <>
      <Modal
        title={mode === 'create' ? 'Tambah aplikasi PM2' : `Edit aplikasi: ${initial.name}`}
        subtitle="Pilih folder bot, pilih file yang dijalankan, lalu sesuaikan perintah, environment, dan batas resource."
        onClose={onClose}
        busy={busy}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
              Batal
            </button>
            <button type="submit" form="pm2-form" className="btn btn-primary" disabled={submitDisabled}>
              {busy ? <span className="spinner" /> : null}
              {busy
                ? installing
                  ? 'Memasang paket…'
                  : mode === 'create'
                    ? 'Menjalankan…'
                    : 'Menyimpan…'
                : mode === 'create'
                  ? 'Simpan & Jalankan'
                  : 'Simpan & Restart'}
            </button>
          </>
        }
      >
        <form id="pm2-form" onSubmit={(e) => void submit(e)}>
          <div className="modal-body pm2-form">
            {error ? (
              <div className="banner error" role="alert">
                <IconAlert size={16} />
                <span>{error}</span>
              </div>
            ) : null}

            {mode === 'edit' ? (
              <div className="field">
                <label htmlFor="pm2-name">Nama aplikasi</label>
                <input
                  id="pm2-name"
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="bot-telegram"
                  autoComplete="off"
                />
                <p className="field-hint">Huruf, angka, titik, garis bawah, atau tanda hubung. Contoh: bot-telegram.</p>
              </div>
            ) : null}

            <div className="field">
              <label htmlFor="pm2-cwd">{mode === 'create' ? '1. Pilih folder aplikasi' : 'Folder aplikasi'}</label>
              <div className="folder-field">
                <input
                  id="pm2-cwd"
                  className="input mono"
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  placeholder="/root/bot-telegram"
                  autoComplete="off"
                />
                <button type="button" className="btn btn-ghost" onClick={() => setPickerOpen(true)}>
                  <IconFolder size={16} />
                  Pilih Folder
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={handleInspectClick}
                  disabled={!cwd.trim() || inspecting}
                >
                  {inspecting ? <span className="spinner" /> : <IconSearch size={16} />}
                  Periksa
                </button>
              </div>
              {mode === 'create' ? (
                <p className="field-hint">
                  Pilih folder bot dulu, atau langsung upload file: kalau folder masih kosong, otomatis dipakai{' '}
                  <span className="mono">/root/&lt;nama aplikasi&gt;</span> dan foldernya dibuat saat upload. Setelah itu
                  pilih file yang mau dijalankan; argumen, port, dan paket menyesuaikan file yang dipilih.
                </p>
              ) : null}
              <Pm2FileUpload cwd={cwd} resolveCwd={ensureUploadFolder} onUploaded={(rel) => selectScriptFile(rel)} />
            </div>

            {inspectError ? (
              <div className="banner error" role="alert">
                <IconAlert size={16} />
                <span>{inspectError}</span>
              </div>
            ) : null}

            {showFileStep ? (
              <div className="field script-step">
                <span className="field-label" id="pm2-script-step-label">
                  {mode === 'create' ? '2. Pilih file yang dijalankan' : 'File skrip di folder (pilih yang dijalankan)'}
                </span>
                <div className="script-picker" role="radiogroup" aria-labelledby="pm2-script-step-label">
                  {candidateDetails.length > 0
                    ? candidateDetails.map((c) => (
                        <label key={c.path} className={`script-option ${script === c.path ? 'selected' : ''}`}>
                          <input
                            type="radio"
                            name="pm2-script-pick"
                            value={c.path}
                            checked={script === c.path}
                            disabled={busy || installing}
                            onChange={() => selectScriptFile(c.path)}
                          />
                          <span className="script-option-name mono">{c.path}</span>
                          <span className="chips">
                            <span className="chip">{c.interpreter}</span>
                            {c.recommended ? <span className="chip accent">disarankan</span> : null}
                          </span>
                        </label>
                      ))
                    : (inspect?.candidates ?? []).map((c) => (
                        <label key={c} className={`script-option ${script === c ? 'selected' : ''}`}>
                          <input
                            type="radio"
                            name="pm2-script-pick"
                            value={c}
                            checked={script === c}
                            disabled={busy || installing}
                            onChange={() => selectScriptFile(c)}
                          />
                          <span className="script-option-name mono">{c}</span>
                        </label>
                      ))}
                </div>
                {inspecting ? (
                  <p className="field-hint step-loading">
                    <span className="spinner" /> Memeriksa file yang dipilih…
                  </p>
                ) : mode === 'create' && !script.trim() && !manualMode ? (
                  <p className="field-hint">Pilih salah satu file untuk menampilkan detail, port, dan paket yang dibutuhkan.</p>
                ) : (
                  <p className="field-hint">Port, paket, argumen, dan interpreter di bawah mengikuti file yang dipilih.</p>
                )}
                {mode === 'create' && !manualMode && !script.trim() ? (
                  <div>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setManualMode(true)}>
                      Isi command manual (mis. npm run start)
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            <Pm2FileManager
              cwd={cwd}
              selectedScript={script}
              onPickScript={selectScriptFile}
              onChanged={() => {
                if (cwd.trim()) void runInspect(cwd.trim(), 'keep', script.trim() || undefined);
              }}
            />

            {inspect ? (
              <div className="inspect-card">
                <div className="inspect-head">
                  <div>
                    <strong>Hasil deteksi folder</strong>
                    <div className="inspect-meta mono">{inspect.path}</div>
                  </div>
                  {inspect.suggested ? (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={applySuggestion}>
                      <IconCheck size={14} />
                      Terapkan saran
                    </button>
                  ) : null}
                </div>
                <div className="chips">
                  {inspect.packageJson ? <span className="chip ok">package.json</span> : <span className="chip">tanpa package.json</span>}
                  {inspect.packageJson ? (
                    inspect.missingNodePackages.length > 0 ? (
                      <span className="chip danger">{inspect.missingNodePackages.length} paket Node belum ada</span>
                    ) : inspect.hasNodeModules ? (
                      <span className="chip ok">node_modules terpasang</span>
                    ) : (
                      <span className="chip warn">node_modules belum ada</span>
                    )
                  ) : null}
                  {inspect.packageManager ? <span className="chip accent">{inspect.packageManager}</span> : null}
                  {inspect.hasRequirements ? <span className="chip ok">requirements.txt</span> : null}
                  {inspect.pythonEnv ? <span className="chip ok">venv {inspect.pythonEnv}</span> : null}
                  {inspect.missingPythonPackages.length > 0 ? (
                    <span className="chip danger">{inspect.missingPythonPackages.length} paket Python belum ada</span>
                  ) : null}
                  {inspect.detectedPort ? (
                    <span className="chip accent">Port {inspect.detectedPort.port}</span>
                  ) : inspect.portReferenced ? (
                    <span className="chip warn">PORT dipakai · isi manual</span>
                  ) : null}
                  {inspect.runtimeTool && !inspect.runtimeAvailable ? (
                    <span className="chip danger">runtime {inspect.runtimeTool} belum ada</span>
                  ) : null}
                  {inspect.readyForRun ? <span className="chip ok">siap dijalankan</span> : null}
                  {inspect.hasGit ? <span className="chip ok">git</span> : null}
                </div>
                {inspect.issues.length > 0 ? (
                  <div className="banner warn inspect-issues">
                    <IconAlert size={16} />
                    <div>
                      {inspect.issues.map((issue) => (
                        <div key={issue}>{issue}</div>
                      ))}
                    </div>
                  </div>
                ) : null}
                {inspect.detectedPort ? (
                  <p className="field-hint">
                    Port terdeteksi <span className="mono">PORT={inspect.detectedPort.port}</span> dari{' '}
                    <span className="mono">{inspect.detectedPort.source}</span> dan otomatis diisikan ke Environment.
                  </p>
                ) : inspect.portReferenced ? (
                  <p className="field-hint">
                    Kode memakai variabel <span className="mono">PORT</span> (<span className="mono">{inspect.portReferenced}</span>)
                    tetapi nilai default belum ditemukan. Isi misalnya <span className="mono">PORT=3000</span> di bagian Environment.
                  </p>
                ) : null}
                {inspect.imports.length > 0 ? (
                  <div className="inspect-imports">
                    <span className="field-label">
                      Paket yang dibutuhkan {inspect.analyzedScript ? <span className="mono">{inspect.analyzedScript}</span> : null}
                    </span>
                    <div className="chips">
                      {inspect.imports.map((imp) => (
                        <span
                          key={`${imp.ecosystem}:${imp.name}`}
                          className={`chip mono ${imp.installed ? 'ok' : 'danger'}`}
                        >
                          {imp.name}
                          {imp.installed ? '' : ' · belum ada'}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : inspect.analyzedScript ? (
                  <p className="field-hint">
                    File <span className="mono">{inspect.analyzedScript}</span> tidak memakai paket eksternal (hanya modul
                    bawaan atau file lokal).
                  </p>
                ) : null}
                {inspect.installSteps.length > 0 ? (
                  <div className="inspect-install">
                    <div className="inspect-install-head">
                      <strong>Paket yang perlu dipasang</strong>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void installDeps(cwd.trim(), script.trim() || undefined)}
                        disabled={installing || !cwd.trim() || busy}
                      >
                        {installing ? <span className="spinner" /> : <IconPackage size={14} />}
                        {installing ? 'Memasang…' : 'Pasang Paket Sekarang'}
                      </button>
                    </div>
                    <div className="inspect-install-list">
                      {inspect.installSteps.map((step) => (
                        <div key={step.command} className="inspect-install-step">
                          <span>{step.label}</span>
                          <code className="mono">{step.command}</code>
                        </div>
                      ))}
                    </div>
                    <label className="check-row inspect-autofix">
                      <div>
                        <strong>Pasang otomatis saat Simpan</strong>
                        <p>Paket yang belum ada dipasang dulu, lalu aplikasi dijalankan.</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={autoInstall}
                        onChange={(e) => setAutoInstall(e.target.checked)}
                      />
                    </label>
                  </div>
                ) : null}
                {installOutput ? (
                  <div className="inspect-install-output">
                    <div className="inspect-install-output-head">
                      <span>Output pemasangan</span>
                      {installing ? <span className="chip accent">berjalan…</span> : null}
                    </div>
                    <pre className="mono">{installOutput.slice(-2400)}</pre>
                  </div>
                ) : null}
                {inspect.suggested ? (
                  <p className="field-hint">
                    Saran: jalankan <span className="mono">{inspect.suggested.interpreter === 'none' ? inspect.suggested.script : `${inspect.suggested.interpreter} ${inspect.suggested.script}`}</span>
                    {inspect.suggested.args ? <> dengan argumen <span className="mono">{inspect.suggested.args}</span></> : null}.
                  </p>
                ) : (
                  <p className="field-hint">Belum bisa menentukan skrip otomatis. Pilih file skrip secara manual di bawah.</p>
                )}
                {inspect.suggestions.length > 0 ? (
                  <div className="inspect-suggestions">
                    {inspect.suggestions.map((s) => (
                      <span key={s.command} className="suggestion-pill" title={s.command}>
                        {s.label}: <code>{s.command}</code>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {showDetails ? (
              <div className="pm2-details">
                {mode === 'create' ? <div className="step-title">3. Detail aplikasi</div> : null}
                {mode === 'create' ? (
                  <div className="field">
                    <label htmlFor="pm2-name">Nama aplikasi</label>
                    <input
                      id="pm2-name"
                      className="input"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="bot-telegram"
                      autoComplete="off"
                    />
                    <p className="field-hint">Huruf, angka, titik, garis bawah, atau tanda hubung. Contoh: bot-telegram.</p>
                  </div>
                ) : null}
                <div className="row">
                  <div className="field">
                    <label htmlFor="pm2-script">File / command skrip</label>
                    <input
                      id="pm2-script"
                      className="input mono"
                      value={script}
                      onChange={(e) => setScript(e.target.value)}
                      onBlur={() => {
                        const value = script.trim();
                        if (!value || !cwd.trim()) return;
                        if (inspect?.analyzedScript === value || inspect?.suggested?.script === value) return;
                        void runInspect(cwd.trim(), 'selected', value);
                      }}
                      placeholder="index.js atau npm"
                      autoComplete="off"
                    />
                    <p className="field-hint">Mengubah file lalu keluar dari kolom akan memeriksa ulang port dan paket.</p>
                  </div>
                  <div className="field">
                    <label htmlFor="pm2-interp">Interpreter</label>
                <select
                  id="pm2-interp"
                  className="select"
                  value={interpreter}
                  onChange={(e) => setInterpreter(e.target.value)}
                >
                  <option value="node">Node.js (.js)</option>
                  <option value="python3">Python 3 (.py)</option>
                  {venvInterpreter ? (
                    <option value={venvInterpreter}>Python 3 (virtualenv {venvInterpreter.split('/')[0]})</option>
                  ) : null}
                  <option value="bun">Bun</option>
                  <option value="tsx">tsx (TypeScript)</option>
                  <option value="bash">Bash (.sh)</option>
                  <option value="sh">sh (.sh)</option>
                  <option value="none">Command langsung (npm, dll)</option>
                </select>
              </div>
            </div>

            <div className="row">
              <div className="field">
                <label htmlFor="pm2-args">Argumen</label>
                <input
                  id="pm2-args"
                  className="input mono"
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                  placeholder="run start atau --port 3000"
                  autoComplete="off"
                />
                <p className="field-hint">Opsional. Untuk skrip npm isi <span className="mono">run start</span>.</p>
              </div>
              <div className="field">
                <label htmlFor="pm2-instances">Jumlah instance</label>
                <input
                  id="pm2-instances"
                  className="input"
                  type="number"
                  min={1}
                  max={16}
                  value={interpreter === 'node' ? instances : '1'}
                  disabled={interpreter !== 'node'}
                  onChange={(e) => setInstances(e.target.value)}
                />
                <p className="field-hint">Khusus Node.js. Bot biasanya cukup 1.</p>
              </div>
            </div>

            <div className="row">
              <div className="field">
                <label htmlFor="pm2-mem">Batas memori (restart otomatis)</label>
                <input
                  id="pm2-mem"
                  className="input mono"
                  value={maxMemory}
                  onChange={(e) => setMaxMemory(e.target.value)}
                  placeholder="300M"
                  autoComplete="off"
                />
                <p className="field-hint">Contoh: 300M, 1G. Kosongkan bila tidak perlu.</p>
              </div>
              <div className="field">
                <label htmlFor="pm2-cron">Jadwal restart (cron)</label>
                <input
                  id="pm2-cron"
                  className="input mono"
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                  placeholder="0 4 * * *"
                  autoComplete="off"
                />
                <p className="field-hint">Opsional. Contoh <span className="mono">0 4 * * *</span> = tiap jam 04.00.</p>
              </div>
            </div>

            <div className="row">
              <label className="check-row">
                <div>
                  <strong>Restart otomatis</strong>
                  <p>PM2 menyalakan ulang aplikasi bila crash atau berhenti.</p>
                </div>
                <input type="checkbox" checked={autorestart} onChange={(e) => setAutorestart(e.target.checked)} />
              </label>
              <label className="check-row">
                <div>
                  <strong>Watch file</strong>
                  <p>Restart otomatis saat file di folder berubah.</p>
                </div>
                <input type="checkbox" checked={watch} onChange={(e) => setWatch(e.target.checked)} />
              </label>
            </div>

            <div className="field">
              <label htmlFor="pm2-env">Environment variables</label>
              <textarea
                id="pm2-env"
                className="textarea mono"
                rows={4}
                value={envText}
                onChange={(e) => setEnvText(e.target.value)}
                placeholder={'KUNCI=nilai\nPORT=3000'}
                spellCheck={false}
              />
              <p className="field-hint">
                Satu variabel per baris dengan format <span className="mono">KEY=nilai</span>. Baris diawali # diabaikan.
                PORT yang terdeteksi dari folder terisi otomatis di sini.
              </p>
            </div>

            <div className="field">
              <label htmlFor="pm2-notes">Catatan</label>
              <input
                id="pm2-notes"
                className="input"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Contoh: Bot Telegram penjualan"
                autoComplete="off"
              />
            </div>
              </div>
            ) : null}

            <div className="banner info">
              <IconInfo size={16} />
              <span>
                Setelah disimpan, PM2 otomatis <span className="mono">pm2 save</span> agar aplikasi tetap jalan setelah VPS reboot.
                Aktifkan tombol Auto-Start di halaman PM2 bila belum.
              </span>
            </div>
          </div>
        </form>
      </Modal>
    </>
  );
}
