import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { EntryView, ListeningPort, Pm2AppView, PortCheckResult } from '../../../src/shared/types';
import { api, ApiError } from '../api';
import { inferAppPort } from '../pm2-port-utils';
import { IconAlert, IconInfo, IconPlug, IconPlus, IconSearch, IconSync } from './Icons';

interface PortsViewProps {
  entries: EntryView[];
  simulate: boolean;
  onCreateMapping: (port: number) => void;
}

export function PortsView({ entries, simulate, onCreateMapping }: PortsViewProps) {
  const [ports, setPorts] = useState<ListeningPort[] | null>(null);
  const [pm2Apps, setPm2Apps] = useState<Pm2AppView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [portInput, setPortInput] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<PortCheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, pm2] = await Promise.all([api.ports(), api.pm2Overview().catch(() => null)]);
      setPorts(data.ports);
      setPm2Apps(pm2?.apps ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memuat daftar port.');
    } finally {
      setLoading(false);
    }
  }, []);

  const pm2ByPort = useMemo(() => {
    const map = new Map<number, Pm2AppView[]>();
    for (const app of pm2Apps) {
      const port = inferAppPort(app);
      if (port === null) continue;
      const list = map.get(port) ?? [];
      list.push(app);
      map.set(port, list);
    }
    return map;
  }, [pm2Apps]);

  useEffect(() => {
    void load();
  }, [load, entries.length]);

  async function checkNow(e: FormEvent) {
    e.preventDefault();
    const port = Number(portInput);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setCheckError('Masukkan nomor port 1 sampai 65535.');
      setCheckResult(null);
      return;
    }
    setChecking(true);
    setCheckError(null);
    setCheckResult(null);
    try {
      setCheckResult(await api.checkPort(port));
    } catch (err) {
      setCheckError(err instanceof ApiError ? err.message : 'Gagal mengecek port.');
    } finally {
      setChecking(false);
    }
  }

  const mappedPorts = new Set(entries.map((e) => e.port));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Port &amp; Status</h1>
          <p className="page-sub">
            Lihat port yang sedang listen di VPS dan cek apakah bot atau aplikasi benar-benar berjalan di port yang
            dipetakan.
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={loading}>
            {loading ? <span className="spinner" /> : <IconSync size={16} />}
            Muat ulang
          </button>
        </div>
      </div>

      <div className="stack" style={{ maxWidth: 820 }}>
        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Cek port</h2>
              <p className="card-desc">
                Panel mencoba konek ke 127.0.0.1:port dari dalam VPS, lalu menampilkan proses, PID, dan folder kerja
                aplikasi yang memakai port tersebut.
              </p>
            </div>
          </div>
          <div className="card-body">
            <form onSubmit={checkNow} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="input mono"
                type="number"
                inputMode="numeric"
                min={1}
                max={65535}
                value={portInput}
                onChange={(e) => {
                  setPortInput(e.target.value);
                  setCheckResult(null);
                  setCheckError(null);
                }}
                placeholder="Contoh: 3000"
                aria-label="Nomor port yang dicek"
                style={{ flex: '1 1 180px', maxWidth: 260 }}
              />
              <button type="submit" className="btn btn-primary" disabled={checking}>
                {checking ? <span className="spinner" /> : <IconSearch size={16} />}
                Cek sekarang
              </button>
            </form>
            {checkError ? (
              <div className="banner error" role="alert" style={{ marginTop: 12 }}>
                <IconAlert size={16} />
                <span>{checkError}</span>
              </div>
            ) : null}
            {checkResult ? (
              <div className={`banner ${checkResult.open ? 'success' : 'warn'}`} role="status" style={{ marginTop: 12 }}>
                {checkResult.open ? <IconPlug size={16} /> : <IconInfo size={16} />}
                <span>
                  {checkResult.open
                    ? `Port ${checkResult.port} terbuka — ada aplikasi yang listen (respons ${checkResult.latencyMs ?? 0} ms).`
                    : `Port ${checkResult.port} tertutup — belum ada aplikasi yang listen di 127.0.0.1:${checkResult.port}.`}
                  {checkResult.processes.length > 0
                    ? ` Proses: ${checkResult.processes
                        .map((p) => `${p.name} PID ${p.pid}${p.cwd ? ` di folder ${p.cwd}` : ''}`)
                        .join('; ')}.`
                    : ''}
                  {(pm2ByPort.get(checkResult.port) ?? []).length > 0
                    ? ` Aplikasi PM2 di port ini: ${(pm2ByPort.get(checkResult.port) ?? [])
                        .map((a) => `${a.name} (${a.process?.status ?? 'belum berjalan'})`)
                        .join(', ')}.`
                    : ''}
                </span>
              </div>
            ) : null}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Port yang listen di VPS</h2>
              <p className="card-desc">
                {ports ? `${ports.length} port terdeteksi${simulate ? ' (mode simulasi)' : ''}.` : 'Memuat…'}
              </p>
            </div>
          </div>
          {error ? (
            <div className="card-body">
              <div className="banner error" role="alert">
                <IconAlert size={16} />
                <span>{error}</span>
              </div>
            </div>
          ) : loading && !ports ? (
            <div className="card-body">
              <div className="skeleton" style={{ height: 96 }} />
            </div>
          ) : ports && ports.length > 0 ? (
            <div className="list" style={{ marginTop: 14 }}>
              {ports.map((p) => {
                const owners = entries.filter((e) => e.port === p.port);
                const pm2Owners = pm2ByPort.get(p.port) ?? [];
                return (
                  <div className="list-row" key={p.port}>
                    <span className="port-num">{p.port}</span>
                    <div className="port-info">
                      {owners.length > 0 ? (
                        <>
                          <strong>{owners.map((o) => o.name).join(', ')}</strong>
                          <span className="mono">{owners.map((o) => o.fqdn).join(', ')}</span>
                        </>
                      ) : pm2Owners.length > 0 ? (
                        <>
                          <strong>{pm2Owners.map((a) => a.name).join(', ')}</strong>
                          <span>Aplikasi PM2 — belum punya mapping subdomain.</span>
                        </>
                      ) : (
                        <>
                          <strong>Tanpa mapping</strong>
                          <span>Port ini dipakai layanan lain di VPS.</span>
                        </>
                      )}
                      {p.processes.length > 0 ? (
                        <span className="mono" title="Proses, PID, dan folder kerja pemilik port">
                          Proses: {p.processes
                            .map((proc) => `${proc.name} (PID ${proc.pid}${proc.cwd ? ` · ${proc.cwd}` : ''})`)
                            .join(' | ')}
                        </span>
                      ) : (
                        <span>Proses pemilik port tidak terlihat (butuh akses root untuk membaca PID/folder).</span>
                      )}
                      {pm2Owners.length > 0 ? (
                        <div className="chips" style={{ marginTop: 6 }}>
                          {pm2Owners.map((a) => (
                            <span key={a.name} className={`chip ${a.process?.status === 'online' ? 'ok' : 'warn'}`}>
                              PM2: {a.name} · {a.process?.status ?? 'belum berjalan'}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      {owners.length === 0 ? (
                        <div className="port-row-actions">
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onCreateMapping(p.port)}>
                            <IconPlus size={14} />
                            Buat mapping
                          </button>
                        </div>
                      ) : null}
                    </div>
                    <div className="addr-chips">
                      {p.addresses.map((a) => (
                        <span className="addr-chip" key={a}>
                          {a}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="card-body">
              <div className="banner info">
                <IconInfo size={16} />
                <span>Tidak ada port yang terdeteksi listen. Pastikan aplikasi (bot/panel) sudah berjalan.</span>
              </div>
            </div>
          )}
        </section>

        {entries.some((e) => !e.portListening) ? (
          <div className="banner warn">
            <IconAlert size={16} />
            <span>
              Ada {entries.filter((e) => !e.portListening).length} mapping yang port-nya belum listen:{' '}
              <span className="mono">
                {entries
                  .filter((e) => !e.portListening)
                  .map((e) => `${e.name} (:${e.port})`)
                  .join(', ')}
              </span>
              . Jalankan bot di port tersebut supaya subdomain bisa diakses.
            </span>
          </div>
        ) : null}

        {mappedPorts.size > 0 ? (
          <div className="banner info">
            <IconInfo size={16} />
            <span>
              Mapping tersimpan: <span className="mono">{mappedPorts.size}</span> port dipetakan ke subdomain. Ubah di menu
              Mapping.
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
