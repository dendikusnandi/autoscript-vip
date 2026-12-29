import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { Pm2FileContent, Pm2FileEntry } from '../../../src/shared/types';
import { api, ApiError } from '../api';

const FILE_ACCEPT =
  '.js,.mjs,.cjs,.jsx,.ts,.mts,.cts,.tsx,.vue,.svelte,.py,.rb,.php,.go,.rs,.java,.kt,.c,.h,.cpp,.hpp,.cs,.lua,.json,.jsonc,.sh,.bash,.zsh,.fish,.bat,.ps1,.txt,.md,.yml,.yaml,.toml,.ini,.conf,.cfg,.properties,.csv,.tsv,.html,.htm,.css,.scss,.sass,.less,.xml,.svg,.map,.log,.lock,.sql,.graphql,.gql,.proto,.prisma,.ejs,.hbs,.pug,.twig,.tpl,.service,.env,.example,.sample';

function joinRel(dir: string, rel: string): string {
  return dir ? `${dir}/${rel}` : rel;
}

function joinPath(base: string, rel: string): string {
  const clean = base.replace(/\/+$/, '');
  return rel ? `${clean}/${rel}` : clean;
}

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
  subdir?: string;
  resolveCwd?: () => string | null;
  onUploaded: (rel: string, detectedPort: number | null) => void;
}

export function Pm2FileUpload({ cwd, subdir = '', resolveCwd, onUploaded }: UploadProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const el = folderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  async function uploadMany(items: { file: File; rel: string }[]) {
    if (items.length === 0) return;
    const target = cwd.trim() || (resolveCwd?.() ?? '').trim();
    if (!target) {
      setMessage({ type: 'error', text: 'Isi/pilih folder tujuan dulu sebelum upload.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    let ok = 0;
    let last: { rel: string; port: number | null } | null = null;
    const failures: string[] = [];
    try {
      for (const [i, item] of items.entries()) {
        setProgress(`Upload ${i + 1}/${items.length}: ${item.rel}`);
        try {
          const contentBase64 = await readFileAsBase64(item.file);
          const saved = await api.uploadPm2File({
            path: target,
            filename: joinRel(subdir, item.rel),
            contentBase64,
            overwrite,
          });
          ok += 1;
          last = { rel: saved.rel, port: saved.detectedPort };
        } catch (err) {
          failures.push(`${item.rel}: ${err instanceof ApiError ? err.message : 'gagal'}`);
        }
      }
      if (last) onUploaded(last.rel, last.port);
      if (ok > 0 && failures.length === 0) {
        setMessage({
          type: 'ok',
          text:
            `Berhasil upload ${ok} file ke ${subdir ? `folder ${subdir}` : 'folder ini'}.` +
            (last?.port ? ` Port terdeteksi dari ${last.rel}: ${last.port}.` : ''),
        });
      } else if (ok > 0) {
        setMessage({
          type: 'error',
          text: `${ok} file berhasil, ${failures.length} gagal. Contoh: ${failures.slice(0, 3).join('; ')}`,
        });
      } else {
        setMessage({ type: 'error', text: `Gagal upload: ${failures.slice(0, 3).join('; ')}` });
      }
    } finally {
      setBusy(false);
      setProgress('');
    }
  }

  function handlePick(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void uploadMany(files.map((file) => ({ file, rel: file.name })));
  }

  function handlePickFolder(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void uploadMany(
      files.map((file) => {
        const raw = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
        return { file, rel: raw };
      }),
    );
  }

  return (
    <div className="file-upload-box">
      <input ref={fileInputRef} type="file" accept={FILE_ACCEPT} multiple hidden onChange={handlePick} />
      <input ref={folderInputRef} type="file" multiple hidden onChange={handlePickFolder} />
      <div className="file-upload-row">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
        >
          {busy ? <span className="spinner" /> : null}
          {subdir ? `Upload file ke ${subdir}` : 'Upload file ke folder ini'}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => folderInputRef.current?.click()}
        >
          Upload folder dari perangkat
        </button>
        <label className="check-inline">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          Timpa jika sudah ada
        </label>
        <span className="field-hint">File teks/script, maks. 2 MB per file.</span>
      </div>
      {busy && progress ? <p className="field-hint">{progress}</p> : null}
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
  const [subRel, setSubRel] = useState('');
  const [files, setFiles] = useState<Pm2FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);

  const baseCwd = cwd.trim();

  useEffect(() => {
    setSubRel('');
    setEditor(null);
    setDeleteTarget(null);
    setFolderName(null);
    setSaveNote(null);
  }, [baseCwd]);

  const refresh = useCallback(async () => {
    if (!baseCwd) {
      setFiles([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await api.pm2Files(subRel ? joinPath(baseCwd, subRel) : baseCwd);
      setFiles(result.files);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memuat daftar file.');
    } finally {
      setLoading(false);
    }
  }, [baseCwd, subRel]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  function relOf(name: string): string {
    return subRel ? `${subRel}/${name}` : name;
  }

  function openFolder(name: string) {
    setEditor(null);
    setDeleteTarget(null);
    setFolderName(null);
    setSaveNote(null);
    setError(null);
    setSubRel((prev) => (prev ? `${prev}/${name}` : name));
  }

  function goToBreadcrumb(index: number) {
    const parts = subRel.split('/').filter(Boolean);
    setEditor(null);
    setDeleteTarget(null);
    setFolderName(null);
    setSaveNote(null);
    setError(null);
    setSubRel(parts.slice(0, index).join('/'));
  }

  function startCreate() {
    setSaveNote(null);
    setFolderName(null);
    setEditor({
      mode: 'create',
      rel: subRel ? `${subRel}/` : '',
      name: '',
      content: '',
      language: 'text',
      detectedPort: null,
    });
  }

  async function startEdit(name: string) {
    setSaveNote(null);
    setError(null);
    try {
      const file = await api.readPm2File(baseCwd, relOf(name));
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

  async function handleCreateFolder() {
    const name = (folderName ?? '').trim();
    if (!baseCwd) return;
    if (!name) {
      setError('Nama folder wajib diisi.');
      return;
    }
    if (name.includes('/') || name.includes('\\')) {
      setError('Nama folder tidak boleh mengandung / atau \\');
      return;
    }
    setCreatingFolder(true);
    setError(null);
    try {
      await api.createPm2Folder(baseCwd, relOf(name));
      setFolderName(null);
      await refresh();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal membuat folder.');
    } finally {
      setCreatingFolder(false);
    }
  }

  async function handleSave(pickAfter: boolean) {
    if (!editor || !baseCwd) return;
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
          ? await api.createPm2File({ path: baseCwd, file: rel, content: editor.content })
          : await api.updatePm2File({ path: baseCwd, file: rel, content: editor.content });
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
    if (!deleteTarget || !baseCwd) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deletePm2File(baseCwd, deleteTarget);
      if (editor?.rel === deleteTarget) setEditor(null);
      setDeleteTarget(null);
      await refresh();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menghapus.');
    } finally {
      setDeleting(false);
    }
  }

  if (!baseCwd) return null;

  const crumbs = subRel.split('/').filter(Boolean);
  const rootName = baseCwd.split('/').filter(Boolean).pop() ?? '/';

  return (
    <div className="file-manager">
      <div className="file-manager-head">
        <div>
          <span className="field-label">Kelola file di folder ini (upload file/folder, buat folder/file, edit, hapus)</span>
          <p className="field-hint">
            Ubah port atau isi file langsung di sini, lalu simpan — deteksi port dan paket diperiksa ulang otomatis.
          </p>
        </div>
        <div className="file-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setEditor(null);
              setSaveNote(null);
              setFolderName((prev) => (prev === null ? '' : null));
            }}
            disabled={creatingFolder || saving}
          >
            + Folder baru
          </button>
          <button type="button" className="btn btn-ghost" onClick={startCreate} disabled={saving}>
            + File baru
          </button>
        </div>
      </div>

      {folderName !== null ? (
        <div className="file-editor-head">
          <label className="field-inline">
            <span className="field-hint">Nama folder{subRel ? ` di ${subRel}` : ''}</span>
            <input
              className="input mono"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              placeholder="assets"
              autoComplete="off"
            />
          </label>
          <div className="file-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void handleCreateFolder()}
              disabled={creatingFolder}
            >
              {creatingFolder ? <span className="spinner" /> : null}
              Buat folder
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFolderName(null)} disabled={creatingFolder}>
              Batal
            </button>
          </div>
        </div>
      ) : null}

      <div className="file-breadcrumb">
        <button type="button" className="btn btn-ghost btn-sm mono" onClick={() => goToBreadcrumb(0)} disabled={crumbs.length === 0}>
          {rootName}
        </button>
        {crumbs.map((part, idx) => (
          <span key={`${part}-${idx}`} className="file-breadcrumb-part">
            <span className="field-hint">/</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm mono"
              onClick={() => goToBreadcrumb(idx + 1)}
              disabled={idx === crumbs.length - 1}
            >
              {part}
            </button>
          </span>
        ))}
      </div>

      <Pm2FileUpload
        cwd={baseCwd}
        subdir={subRel}
        onUploaded={() => {
          void refresh();
          onChanged();
        }}
      />

      {editor ? (
        <div className="file-editor">
          <div className="file-editor-head">
            {editor.mode === 'create' ? (
              <label className="field-inline">
                <span className="field-hint">Nama file (boleh dengan subfolder, mis. src/index.js)</span>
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
          <span>Hapus {deleteTarget}? Folder hanya bisa dihapus bila kosong. Tindakan ini tidak bisa dibatalkan.</span>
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
          <p className="field-hint">Belum ada file/folder di folder ini. Upload atau buat folder/file baru.</p>
        ) : (
          files.map((file) => {
            const rel = relOf(file.name);
            return (
              <div key={rel} className={`file-row ${selectedScript === rel ? 'selected' : ''}`}>
                <div className="file-meta">
                  <strong className="mono">{file.kind === 'dir' ? `${file.name}/` : file.name}</strong>
                  <span className="field-hint">
                    {file.kind === 'dir'
                      ? 'Folder'
                      : `${formatSize(file.size)} · ${new Date(file.modifiedAt).toLocaleDateString('id-ID')}`}
                  </span>
                </div>
                <div className="file-actions">
                  {file.kind === 'dir' ? (
                    <>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => openFolder(file.name)}>
                        Buka
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeleteTarget(rel)}>
                        Hapus
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPickScript(rel)}>
                        Pakai
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => void startEdit(file.name)}>
                        Edit
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeleteTarget(rel)}>
                        Hapus
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
