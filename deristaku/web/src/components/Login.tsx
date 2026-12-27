import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { IconAlert, IconEye, IconEyeOff, LogoMark } from './Icons';

export function Login({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password) {
      setError('Masukkan password admin.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await api.login(password);
      onSuccess();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal masuk. Coba lagi.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <LogoMark size={42} />
          <div>
            <strong>Deristaku</strong>
            <span>Administrasi VPS</span>
          </div>
        </div>
        <span className="login-eyebrow">Panel Kontrol VPS</span>
        <h1>Kelola PM2, port, dan subdomain dari satu layar</h1>
        <p>Masuk dengan password admin untuk mengatur status layanan, pemetaan port, dan subdomain Cloudflare.</p>
        <form className="login-form" onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="login-password">Password admin</label>
            <div className="input-wrap">
              <input
                id="login-password"
                className={`input ${error ? 'invalid' : ''}`}
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Masukkan password"
                disabled={loading}
              />
              <button
                type="button"
                className="btn-icon"
                aria-label={show ? 'Sembunyikan password' : 'Tampilkan password'}
                onClick={() => setShow((v) => !v)}
              >
                {show ? <IconEyeOff size={18} /> : <IconEye size={18} />}
              </button>
            </div>
          </div>
          {error ? (
            <div className="banner error" role="alert">
              <IconAlert size={16} />
              <span>{error}</span>
            </div>
          ) : null}
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? <span className="spinner" /> : null}
            {loading ? 'Memeriksa…' : 'Masuk'}
          </button>
        </form>
        <div className="login-foot">Hanya untuk admin VPS Deristaku.</div>
      </div>
    </div>
  );
}
