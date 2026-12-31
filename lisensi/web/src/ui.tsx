import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicSettings } from "../../src/shared/types";
import { IconCheck, IconCopy, IconShield } from "./icons";

export function Brand({ title, tag }: { title: string; tag: string }) {
  return (
    <div className="brand">
      <span className="brand__mark" aria-hidden="true">
        <IconShield width={22} height={22} />
      </span>
      <span style={{ minWidth: 0 }}>
        <span className="brand__name">{title}</span>
        <span className="brand__tag">{tag}</span>
      </span>
    </div>
  );
}

export function Contacts({ settings }: { settings: PublicSettings }) {
  const wa = settings.contactWhatsapp.replace(/[^\d]/g, "");
  const tg = settings.contactTelegram
    .replace(/^@/, "")
    .replace(/^https?:\/\/t\.me\//, "");
  if (!wa && !tg) return null;
  return (
    <nav className="contacts" aria-label="Kontak">
      {wa ? (
        <a
          className="contact-link"
          href={`https://wa.me/${wa}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          WhatsApp
        </a>
      ) : null}
      {tg ? (
        <a
          className="contact-link"
          href={`https://t.me/${tg}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Telegram{" "}
          {settings.contactTelegram.startsWith("@")
            ? settings.contactTelegram
            : `@${tg}`}
        </a>
      ) : null}
    </nav>
  );
}

export function Footer({ settings }: { settings: PublicSettings }) {
  return (
    <footer className="footer">
      <span>
        {settings.contactNote ||
          `© ${new Date().getFullYear()} ${settings.siteTitle}`}
      </span>
      <span className="mono">autoscript-vip · NS ns-&lt;subdomain&gt;</span>
    </footer>
  );
}

export function CopyButton({
  value,
  label = "Salin",
}: {
  value: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <button
      type="button"
      className="btn btn--sm"
      onClick={copy}
      aria-label={`${label} ${value}`}
    >
      {copied ? (
        <IconCheck width={16} height={16} />
      ) : (
        <IconCopy width={16} height={16} />
      )}
      {copied ? "Tersalin" : label}
    </button>
  );
}

export interface ToastState {
  id: number;
  message: string;
  kind: "ok" | "error";
}

export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timer = useRef<number | null>(null);
  const show = useCallback((message: string, kind: "ok" | "error" = "ok") => {
    setToast({ id: Date.now(), message, kind });
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  const node = toast ? (
    <div
      className={`toast ${toast.kind === "ok" ? "toast--ok" : "toast--error"}`}
      role="status"
    >
      {toast.message}
    </div>
  ) : null;
  return { show, node };
}

export function statusBadge(status: string) {
  if (status === "active")
    return <span className="badge badge--ok">aktif</span>;
  if (status === "revoked")
    return <span className="badge badge--danger">dicabut</span>;
  return <span className="badge badge--warn">menunggu</span>;
}
