import { useState } from 'react';
import type { EntryView } from '../../../src/shared/types';
import { ApiError } from '../api';
import { IconAlert } from './Icons';
import { Modal } from './Modal';

interface ConfirmDeleteProps {
  entry: EntryView;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function ConfirmDelete({ entry, onClose, onConfirm }: ConfirmDeleteProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menghapus mapping.');
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Hapus mapping?"
      subtitle={`Mapping "${entry.name}" akan dihapus permanen.`}
      onClose={onClose}
      busy={busy}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Batal
          </button>
          <button type="button" className="btn btn-danger" onClick={() => void confirm()} disabled={busy}>
            {busy ? <span className="spinner" /> : null}
            {busy ? 'Menghapus…' : 'Hapus'}
          </button>
        </>
      }
    >
      <div className="modal-body">
        {error ? (
          <div className="banner error" role="alert">
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}
        <div className="banner warn">
          <IconAlert size={16} />
          <span>
            Record DNS <span className="mono">{entry.fqdn}</span> di Cloudflare dan route nginx untuk port{' '}
            <span className="mono">{entry.port}</span> akan ikut dihapus. Aplikasi bot di VPS tidak ikut dimatikan.
          </span>
        </div>
      </div>
    </Modal>
  );
}
