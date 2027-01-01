import { useCallback, useEffect, useState } from "react";
import type { MetaResponse } from "../../src/shared/types";
import { AdminApp } from "./AdminApp";
import { UserApp } from "./UserApp";
import { api } from "./api";

export function App() {
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    setError("");
    api<MetaResponse & { ok: true }>("/api/meta")
      .then((res) => setMeta(res))
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : "Gagal memuat halaman."),
      );
  }, []);

  useEffect(load, [load]);

  if (error) {
    return (
      <div className="login-wrap">
        <div className="card login-card">
          <h1 className="card__title">Halaman tidak bisa dibuka</h1>
          <p className="card__sub" style={{ marginTop: 8 }}>
            {error}
          </p>
          <div style={{ marginTop: 16 }}>
            <button type="button" className="btn btn--primary" onClick={load}>
              Coba lagi
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!meta) {
    return (
      <div className="shell">
        <div className="topbar">
          <div className="skeleton-row" style={{ width: 200, height: 40 }} />
        </div>
        <div className="hero">
          <div style={{ display: "grid", gap: 12 }}>
            <div
              className="skeleton-row"
              style={{ width: "70%", height: 44 }}
            />
            <div
              className="skeleton-row"
              style={{ width: "90%", height: 20 }}
            />
            <div
              className="skeleton-row"
              style={{ width: "80%", height: 20 }}
            />
          </div>
          <div className="skeleton-row" style={{ height: 360 }} />
        </div>
      </div>
    );
  }

  if (meta.mode === "admin") {
    return <AdminApp initialSettings={meta.settings} />;
  }

  if (import.meta.env.DEV) {
    return (
      <div className="dev-dual">
        <p className="dev-dual__note">
          Pratinjau lokal: web user dan panel admin ditampilkan di satu alamat.
          Di produksi keduanya dibuka di alamat yang berbeda.
        </p>
        <section aria-label="Web user">
          <UserApp meta={meta} />
        </section>
        <section aria-label="Panel admin">
          <AdminApp initialSettings={meta.settings} />
        </section>
      </div>
    );
  }

  return <UserApp meta={meta} />;
}
