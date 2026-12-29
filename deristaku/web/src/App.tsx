import { useCallback, useEffect, useState } from 'react';
import type { EntryInput, EntryView, PublicSettings, ThemeColors, ZoneInfo } from '../../src/shared/types';
import { DEFAULT_THEME, mergeTheme } from '../../src/shared/theme';
import { applyTheme, readCachedTheme } from './theme';
import { api, ApiError } from './api';
import { ConfirmDelete } from './components/ConfirmDialog';
import { EntriesView } from './components/EntriesView';
import { EntryModal } from './components/EntryModal';
import { Layout, type Page } from './components/Layout';
import { Login } from './components/Login';
import { Pm2View } from './components/Pm2View';
import { PortsView } from './components/PortsView';
import { SettingsView } from './components/SettingsView';
import { SubdomainView } from './components/SubdomainView';
import { TerminalView } from './components/TerminalView';
import { useToast } from './components/Toast';

type AuthStatus = 'loading' | 'authed' | 'guest';
type ModalState = { mode: 'create'; initialPort?: number } | { mode: 'edit'; entry: EntryView } | null;

function toInput(entry: EntryView): EntryInput {
  return {
    name: entry.name,
    zone: entry.zone,
    subdomain: entry.subdomain,
    port: entry.port,
    proxied: entry.proxied,
    ttl: entry.ttl,
    enabled: entry.enabled,
    notes: entry.notes,
  };
}

export function App() {
  const toast = useToast();
  const [auth, setAuth] = useState<AuthStatus>('loading');
  const [simulate, setSimulate] = useState(false);
  const [page, setPage] = useState<Page>('mapping');
  const [entries, setEntries] = useState<EntryView[]>([]);
  const [entriesLoading, setEntriesLoading] = useState(true);
  const [entriesError, setEntriesError] = useState<string | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [zones, setZones] = useState<ZoneInfo[]>([]);
  const [modal, setModal] = useState<ModalState>(null);
  const [deleteTarget, setDeleteTarget] = useState<EntryView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeColors>(() => readCachedTheme() ?? DEFAULT_THEME);
  const [themePreview, setThemePreview] = useState<ThemeColors | null>(null);
  const appliedTheme = themePreview ?? theme;

  useEffect(() => {
    applyTheme(appliedTheme);
  }, [appliedTheme]);

  const previewTheme = useCallback((next: ThemeColors | null) => {
    setThemePreview(next);
  }, []);

  const loadEntries = useCallback(async () => {
    setEntriesLoading(true);
    try {
      const data = await api.entries();
      setEntries(data);
      setEntriesError(null);
    } catch (err) {
      setEntriesError(err instanceof ApiError ? err.message : 'Gagal memuat mapping.');
    } finally {
      setEntriesLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const data = await api.settings();
      setSettings(data);
      setSimulate(data.simulate);
      setTheme(mergeTheme(data.theme));
    } catch {
      // Biarkan null; halaman Pengaturan menampilkan status memuat.
    }
  }, []);

  const loadZones = useCallback(async () => {
    try {
      setZones(await api.zones());
    } catch {
      setZones([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const me = await api.me();
        if (!active) return;
        setSimulate(me.simulate);
        setTheme(mergeTheme(me.theme));
        setAuth(me.authenticated ? 'authed' : 'guest');
      } catch {
        if (active) setAuth('guest');
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (auth !== 'authed') return;
    void loadEntries();
    void loadSettings();
    void loadZones();
  }, [auth, loadEntries, loadSettings, loadZones]);

  useEffect(() => {
    const onRequestFailed = () => {
      void (async () => {
        try {
          const me = await api.me();
          if (!me.authenticated) {
            setAuth('guest');
            setEntries([]);
            setSettings(null);
          }
        } catch {
          // Server tidak terjangkau; biarkan pesan error dari aksi aslinya tampil.
        }
      })();
    };
    window.addEventListener('deristaku:request-failed', onRequestFailed);
    return () => window.removeEventListener('deristaku:request-failed', onRequestFailed);
  }, []);

  function flushWarnings(warnings: string[]) {
    for (const w of warnings) toast.warn(w);
  }

  async function logout() {
    try {
      await api.logout();
    } catch {
      // Sesi lokal tetap dibersihkan meski request gagal.
    }
    setAuth('guest');
    setEntries([]);
    setSettings(null);
    setPage('mapping');
  }

  async function submitEntry(input: EntryInput) {
    const isEdit = modal?.mode === 'edit';
    const result = isEdit && modal.mode === 'edit' ? await api.updateEntry(modal.entry.id, input) : await api.createEntry(input);
    toast.success(isEdit ? 'Mapping diperbarui.' : 'Mapping ditambahkan.');
    flushWarnings(result.warnings);
    setModal(null);
    await loadEntries();
    await loadZones();
  }

  async function toggleEntry(entry: EntryView) {
    setBusyId(entry.id);
    try {
      const result = await api.updateEntry(entry.id, { ...toInput(entry), enabled: !entry.enabled });
      toast.success(entry.enabled ? `Mapping "${entry.name}" dinonaktifkan.` : `Mapping "${entry.name}" diaktifkan.`);
      flushWarnings(result.warnings);
      await loadEntries();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Gagal mengubah status mapping.');
    } finally {
      setBusyId(null);
    }
  }

  async function syncEntry(entry: EntryView) {
    setBusyId(entry.id);
    try {
      const result = await api.syncEntry(entry.id);
      toast.success(`"${entry.name}" disinkronkan ulang.`);
      flushWarnings(result.warnings);
      await loadEntries();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Gagal menyinkronkan mapping.');
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const result = await api.deleteEntry(target.id);
    toast.success(`Mapping "${target.name}" dihapus.`);
    flushWarnings(result.warnings);
    setDeleteTarget(null);
    await loadEntries();
  }

  if (auth === 'loading') {
    return (
      <div className="center-loading">
        <div className="box">
          <span className="spinner" />
          Memuat panel Deristaku…
        </div>
      </div>
    );
  }

  if (auth === 'guest') {
    return (
      <Login
        onSuccess={() => {
          setAuth('authed');
        }}
      />
    );
  }

  const activeCount = entries.filter((e) => e.enabled).length;

  return (
    <Layout
      page={page}
      onNavigate={setPage}
      entryCount={entries.length}
      activeCount={activeCount}
      simulate={simulate}
      onLogout={() => void logout()}
    >
      {page === 'mapping' ? (
        <EntriesView
          entries={entries}
          loading={entriesLoading}
          error={entriesError}
          busyId={busyId}
          onRetry={() => void loadEntries()}
          onCreate={() => setModal({ mode: 'create' })}
          onEdit={(entry) => setModal({ mode: 'edit', entry })}
          onDelete={(entry) => setDeleteTarget(entry)}
          onSync={(entry) => void syncEntry(entry)}
          onToggle={(entry) => void toggleEntry(entry)}
          cfEnabled={settings?.cfConfigured ?? false}
        />
      ) : null}

      {page === 'subdomain' ? <SubdomainView /> : null}

      {page === 'pm2' ? (
        <Pm2View onCreateMapping={(port) => setModal({ mode: 'create', initialPort: port })} />
      ) : null}
      {page === 'terminal' ? <TerminalView /> : null}
      {page === 'ports' ? (
        <PortsView
          entries={entries}
          simulate={simulate}
          onCreateMapping={(port) => setModal({ mode: 'create', initialPort: port })}
        />
      ) : null}

      {page === 'settings' ? (
        settings ? (
          <SettingsView
            settings={settings}
            onPreviewTheme={previewTheme}
            onSettingsChange={(next) => {
              setSettings(next);
              setSimulate(next.simulate);
              setTheme(mergeTheme(next.theme));
              setThemePreview(null);
              void loadZones();
            }}
          />
        ) : (
          <div className="page">
            <div className="skeleton" style={{ height: 220, maxWidth: 760 }} />
          </div>
        )
      ) : null}

      {modal ? (
        <EntryModal
          mode={modal.mode}
          entry={modal.mode === 'edit' ? modal.entry : null}
          initialPort={modal.mode === 'create' ? modal.initialPort : undefined}
          defaultZone={settings?.defaultZone ?? ''}
          cfEnabled={settings?.cfConfigured ?? false}
          zones={zones}
          onClose={() => setModal(null)}
          onSubmit={submitEntry}
        />
      ) : null}

      {deleteTarget ? (
        <ConfirmDelete entry={deleteTarget} onClose={() => setDeleteTarget(null)} onConfirm={confirmDelete} />
      ) : null}
    </Layout>
  );
}
