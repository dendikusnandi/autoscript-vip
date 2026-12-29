import type { ReactNode } from 'react';
import { IconGlobe, IconGrid, IconLogout, IconPlug, IconServer, IconSliders, IconTerminal, LogoMark } from './Icons';

export type Page = 'mapping' | 'subdomain' | 'pm2' | 'terminal' | 'ports' | 'settings';

interface LayoutProps {
  page: Page;
  onNavigate: (page: Page) => void;
  entryCount: number;
  activeCount: number;
  simulate: boolean;
  onLogout: () => void;
  children: ReactNode;
}

export function Layout({ page, onNavigate, entryCount, activeCount, simulate, onLogout, children }: LayoutProps) {
  const items: { key: Page; label: string; icon: ReactNode; badge?: number }[] = [
    { key: 'mapping', label: 'Mapping', icon: <IconGrid size={18} />, badge: entryCount },
    { key: 'subdomain', label: 'Subdomain', icon: <IconGlobe size={18} /> },
    { key: 'pm2', label: 'PM2 Apps', icon: <IconServer size={18} /> },
    { key: 'terminal', label: 'Terminal', icon: <IconTerminal size={18} /> },
    { key: 'ports', label: 'Port & Status', icon: <IconPlug size={18} /> },
    { key: 'settings', label: 'Pengaturan', icon: <IconSliders size={18} /> },
  ];

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <LogoMark size={36} />
          <div className="brand-text">
            <span className="brand-name">Deristaku</span>
            <span className="brand-sub">Panel Kontrol VPS</span>
          </div>
        </div>

        <nav className="nav" aria-label="Menu utama">
          <div className="nav-label">Menu</div>
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              className={`nav-item ${page === it.key ? 'active' : ''}`}
              aria-current={page === it.key ? 'page' : undefined}
              onClick={() => onNavigate(it.key)}
            >
              {it.icon}
              <span>{it.label}</span>
              {it.badge !== undefined && it.badge > 0 ? <span className="nav-badge">{it.badge}</span> : null}
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="mode-row" title={simulate ? 'Panel berjalan di mode simulasi' : 'Panel mengelola nginx langsung'}>
            <span className={`mode-dot ${simulate ? 'sim' : ''}`} />
            <span>
              {simulate ? 'Mode simulasi' : 'Mode live'}
              {activeCount > 0 ? ` · ${activeCount} aktif` : ''}
            </span>
          </div>
          <button type="button" className="btn-logout" onClick={onLogout}>
            <IconLogout size={16} />
            <span>Keluar</span>
          </button>
        </div>
      </aside>

      <main className="main">{children}</main>
    </div>
  );
}
