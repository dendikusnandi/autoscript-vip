import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { Pm2FileContent, Pm2FileEntry } from '../../../src/shared/types';
import { api, ApiError } from '../api';

const FILE_ACCEPT =
  '.js,.mjs,.cjs,.jsx,.ts,.mts,.cts,.tsx,.py,.json,.sh,.bash,.txt,.yml,.yaml,.toml,.ini,.conf,.cfg,.csv,.md';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : '');
    };
    reader.onerror = () => reject(new Error('Gagal membaca file dari perangkat.'));
    reader.readAsDataURL(file);
  });
}

interface UploadProps {
  cwd: string;
  onUploaded: (rel: string, detectedPort: number | null) => void;
}

export function Pm2FileUpload({ cwd, onUploaded }: UploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  async function handlePick(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;
    if (!cwd.trim()) {
      setMessage({ type: 'error', text: 'Isi/pilih folder tujuan dulu sebelum upload.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    let last: { rel: string; port: number | null } | null = null;
    try {
      for (const file of files) {
        const contentBase64 = await readFileAsBase64(file);
        const saved = await api.uploadPm2File({
          path: cwd.trim(),
          filename: file.name,
          contentBase64,
          overwrite,
        });
        last = { rel: saved.rel, port: saved.detectedPort };
      }
      if (last) {
        onUploaded(last.rel, last.port);
        setMessage({
          type: 'ok',
          text:
            `Berhasil upload ${files.length} file ke folder ini.` +
            (last.port ? ` Port terdeteksi dari ${last.rel}: ${last.port}.` : ''),
        });
      }
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Gagal upload file.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="file-upload-box">
      <input
        ref={inputRef}
        type="file"
        accept={FILE_ACCEPT}
        multiple
        hidden
        onChange={(e) => void handlePick(e)}
      />
      <div className="file-upload-row">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!cwd.trim() || busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? <span className="spinner" /> : null}
          Upload file ke folder ini
        </button>
        <label className="check-inline">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          Timpa jika sudah ada
        </label>
        <span className="field-hint">File .js/.ts/.py/.json/.sh/.env, maksimal 2 MB.</span>
      </div>
      {message ? (
        <div className={`banner ${message.type === 'ok' ? 'success' : 'error'}`} role={message.type === 'ok' ? 'status' : 'alert'}>
          <span>{message.text}</span>
        </div>
      ) : null}
    </div>
  );
}

interface ManagerProps {
  cwd: string;
  selectedScript: string;
  onPickScript: (rel: string) => void;
  onChanged: () => void;
}

interface EditorState {
  mode: 'create' | 'edit';
  rel: string;
  name: string;
  content: string;
  language: Pm2FileContent['language'] | 'text';
  detectedPort: number | null;
}

export function Pm2FileManager({ cwd, selectedScript, onPickScript, onChanged }: ManagerProps) {
  const [files, setFiles] = useState<Pm2FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const refresh = useCallback(async () => {
    if (!cwd.trim()) {
      setFiles([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await api.pm2Files(cwd.trim());
      setFiles(result.files);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memuat daftar file.');
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  function startCreate() {
    setSaveNote(null);
    setEditor({ mode: 'create', rel: '', name: '', content: '', language: 'text', detectedPort: null });
  }

  async function startEdit(name: string) {
    setSaveNote(null);
    setError(null);
    try {
      const file = await api.readPm2File(cwd.trim(), name);
      setEditor({
        mode: 'edit',
        rel: file.rel,
        name: file.name,
        content: file.content,
        language: file.language,
        detectedPort: file.detectedPort,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal membuka file.');
    }
  }

  async function handleSave(pickAfter: boolean) {
    if (!editor || !cwd.trim()) return;
    const rel = editor.rel.trim() || editor.name.trim();
    if (!rel) {
      setSaveNote({ type: 'error', text: 'Nama file wajib diisi (mis. index.js atau bot.py).' });
      return;
    }
    setSaving(true);
    setSaveNote(null);
    try {
      const saved =
        editor.mode === 'create'
          ? await api.createPm2File({ path: cwd.trim(), file: rel, content: editor.content })
          : await api.updatePm2File({ path: cwd.trim(), file: rel, content: editor.content });
      setSaveNote({
        type: 'ok',
        text: saved.detectedPort
          ? `Tersimpan: ${saved.rel} (${formatSize(saved.size)}). Port terdeteksi: ${saved.detectedPort}.`
          : `Tersimpan: ${saved.rel} (${formatSize(saved.size)}). Port belum terdeteksi otomatis.`,
      });
      await refresh();
      onChanged();
      if (pickAfter) {
        setEditor(null);
        onPickScript(saved.rel);
      } else {
        setEditor((prev) =>
          prev
            ? { ...prev, mode: 'edit', rel: saved.rel, name: saved.name, detectedPort: saved.detectedPort }
            : prev,
        );
      }
    } catch (err) {
      setSaveNote({ type: 'error', text: err instanceof ApiError ? err.message : 'Gagal menyimpan file.' });
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || !cwd.trim()) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deletePm2File(cwd.trim(), deleteTarget);
      if (editor?.rel === deleteTarget) setEditor(null);
      setDeleteTarget(null);
      await refresh();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menghapus file.');
    } finally {
      setDeleting(false);
    }
  }

  if (!cwd.trim()) return null;

  return (
    <div className="file-manager">
      <div className="file-manager-head">
        <div>
          <span className="field-label">Kelola file di folder ini (upload / buat / edit / hapus)</span>
          <p className="field-hint">
            Ubah port atau isi file langsung di sini, lalu simpan — deteksi port dan paket diperiksa ulang otomatis.
          </p>
        </div>
        <button type="button" className="btn btn-ghost" onClick={startCreate} disabled={saving}>
          + File baru
        </button>
      </div>

      {editor ? (
        <div className="file-editor">
          <div className="file-editor-head">
            {editor.mode === 'create' ? (
              <label className="field-inline">
                <span className="field-hint">Nama file</span>
                <input
                  className="input mono"
                  value={editor.rel}
                  onChange={(e) => setEditor({ ...editor, rel: e.target.value, name: e.target.value })}
                  placeholder="index.js"
                  autoComplete="off"
                />
              </label>
            ) : (
              <div>
                <strong className="mono">{editor.rel}</strong>
                <span className="field-hint">
                  {editor.language}
                  {editor.detectedPort ? ` · port terdeteksi: ${editor.detectedPort}` : ''}
                </span>
              </div>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditor(null)} disabled={saving}>
              Tutup
            </button>
          </div>
          <textarea
            className="textarea mono file-editor-text"
            value={editor.content}
            onChange={(e) => setEditor({ ...editor, content: e.target.value })}
            spellCheck={false}
            rows={14}
            aria-label="Isi file"
          />
          <div className="file-editor-actions">
            <button type="button" className="btn btn-primary" onClick={() => void handleSave(false)} disabled={saving}>
              {saving ? <span className="spinner" /> : null}
              Simpan
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void handleSave(true)} disabled={saving}>
              Simpan &amp; pakai file ini
            </button>
          </div>
          {saveNote ? (
            <div className={`banner ${saveNote.type === 'ok' ? 'success' : 'error'}`} role={saveNote.type === 'ok' ? 'status' : 'alert'}>
              <span>{saveNote.text}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="banner error" role="alert">
          <span>{error}</span>
        </div>
      ) : null}

      {deleteTarget ? (
        <div className="banner error file-delete-confirm" role="alert">
          <span>Hapus file {deleteTarget}? Tindakan ini tidak bisa dibatalkan.</span>
          <div className="file-actions">
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void confirmDelete()} disabled={deleting}>
              Ya, hapus
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              Batal
            </button>
          </div>
        </div>
      ) : null}

      <div className="file-list">
        {loading ? (
          <p className="field-hint">
            <span className="spinner" /> Memuat daftar file...
          </p>
        ) : files.length === 0 ? (
          <p className="field-hint">Belum ada file teks/script di folder ini. Upload atau buat file baru.</p>
        ) : (
          files.map((file) => (
            <div key={file.name} className={`file-row ${selectedScript === file.name ? 'selected' : ''}`}>
              <div className="file-meta">
                <strong className="mono">{file.name}</strong>
                <span className="field-hint">
                  {formatSize(file.size)} · {new Date(file.modifiedAt).toLocaleDateString('id-ID')}
                </span>
              </div>
              <div className="file-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPickScript(file.name)}>
                  Pakai
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void startEdit(file.name)}>
                  Edit
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeleteTarget(file.name)}>
                  Hapus
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
