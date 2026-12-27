import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { FsListing } from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { IconAlert, IconFolder, IconFileText } from './Icons';
import { Modal } from './Modal';

interface FolderPickerProps {
  title?: string;
  initialPath?: string;
  onClose: () => void;
  onSelect: (path: string) => void;
}

function formatSize(bytes?: number): string {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FolderPicker({ title = 'Pilih folder', initialPath, onClose, onSelect }: FolderPickerProps) {
  const [listing, setListing] = useState<FsListing | null>(null);
  const [pathInput, setPathInput] = useState(initialPath ?? '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (target?: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.fsList(target);
      setListing(data);
      setPathInput(data.path);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal membaca folder.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(initialPath);
  }, [load, initialPath]);

  function submitPath(e: FormEvent) {
    e.preventDefault();
    void load(pathInput.trim() || undefined);
  }

  return (
    <Modal
      title={title}
      subtitle="Pilih folder kerja bot/app di server. Klik folder untuk masuk."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Batal
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!listing || loading}
            onClick={() => {
              if (listing) onSelect(listing.path);
            }}
          >
            <IconFolder size={16} />
            Pilih folder ini
          </button>
        </>
      }
    >
      <div className="modal-body folder-picker">
        <form className="folder-path-bar" onSubmit={submitPath}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!listing?.parent || loading}
            onClick={() => listing?.parent && void load(listing.parent)}
            aria-label="Naik satu folder"
          >
            ↑ Naik
          </button>
          <input
            className="input mono"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            placeholder="/root"
            aria-label="Path folder"
          />
          <button type="submit" className="btn btn-ghost btn-sm" disabled={loading}>
            Buka
          </button>
        </form>

        {listing ? (
          <div className="chips folder-shortcuts">
            {listing.shortcuts.map((s) => (
              <button
                key={s.path}
                type="button"
                className={`chip ${s.path === listing.path ? 'accent' : ''}`}
                onClick={() => void load(s.path)}
                title={s.path}
              >
                {s.label}
              </button>
            ))}
          </div>
        ) : null}

        {error ? (
          <div className="banner error" role="alert">
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="folder-list" aria-busy={loading}>
          {loading && !listing ? (
            <div className="folder-empty">
              <span className="spinner" /> Membaca folder…
            </div>
          ) : null}
          {listing && !loading ? (
            <>
              {listing.dirs.length === 0 && listing.files.length === 0 ? (
                <div className="folder-empty">Folder ini kosong.</div>
              ) : null}
              {listing.dirs.map((d) => (
                <button key={d.path} type="button" className="folder-row dir" onClick={() => void load(d.path)}>
                  <IconFolder size={17} />
                  <span className="folder-name">{d.name}</span>
                </button>
              ))}
              {listing.files.map((f) => (
                <div key={f.path} className="folder-row file" title={f.path}>
                  <IconFileText size={16} />
                  <span className="folder-name">{f.name}</span>
                  <span className="folder-meta">{formatSize(f.size)}</span>
                </div>
              ))}
              {listing.truncated ? <div className="folder-empty">Daftar dipotong (terlalu banyak item).</div> : null}
            </>
          ) : null}
          {listing && loading ? (
            <div className="folder-empty">
              <span className="spinner" /> Membaca folder…
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
