import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  MetaResponse,
  PublicLicenseResult,
  PublicLicenseStatus,
} from "../../src/shared/types";
import {
  EXPIRY_UNITS,
  EXPIRY_UNIT_LABELS,
  FREE_EXPIRY_DAYS,
  normalizeLicenseCode,
  sanitizeClientName,
  validateClientName,
  validateCustomFqdn,
  validateCustomNs,
  validateExpiryDuration,
  validateSubdomainLabel,
  type ExpiryUnit,
} from "../../src/shared/validation";
import { ApiRequestError, api, formatDate } from "./api";
import {
  IconActivity,
  IconCheck,
  IconRefresh,
  IconSearch,
  IconShield,
  IconTerminal,
  IconX,
} from "./icons";
import { Brand, Contacts, CopyButton, Footer, statusBadge } from "./ui";

interface LookupResponse {
  ok: true;
  license: PublicLicenseResult;
}

interface StatusResponse {
  ok: true;
  license: PublicLicenseStatus;
}

interface VipMeResponse {
  ok: true;
  license: PublicLicenseStatus;
}

type Plan = "free" | "vip";
type Method = "custom" | "managed";
type ExpiryKind = "duration" | "lifetime";

function expiryLabel(lic: {
  lifetime: boolean;
  expiresAt: string | null;
  expired: boolean;
}): string {
  if (lic.lifetime) return "Lifetime (seumur hidup)";
  if (!lic.expiresAt) return "Menunggu verifikasi admin";
  return `${formatDate(lic.expiresAt)}${lic.expired ? " — expired" : ""}`;
}

function planText(lic: { plan: Plan; subdomainMode: Method }): string {
  const plan = lic.plan === "vip" ? "VIP" : "Gratis";
  const mode =
    lic.subdomainMode === "custom" ? "subdomain sendiri" : "domain admin";
  return `${plan} · ${mode}`;
}

const FAQ_ITEMS: { q: string; a: ReactNode }[] = [
  {
    q: "Apa bedanya paket Gratis dan VIP?",
    a: (
      <>
        Paket <strong>Gratis</strong> aktif {FREE_EXPIRY_DAYS} hari dan memakai
        subdomain sendiri (kamu mengatur record DNS di domain kamu). Paket{" "}
        <strong>VIP</strong> berbayar: masa aktif bisa custom (menit, jam, hari,
        minggu, bulan, tahun) atau <strong>Lifetime</strong>, dan boleh memakai
        domain admin yang record A/NS-nya dibuat otomatis di Cloudflare.
        Pembayaran VIP dilakukan ke admin.
      </>
    ),
  },
  {
    q: "Apa yang dicek script saat menu dibuka?",
    a: (
      <>
        Semua menu autoscript-vip memeriksa <strong>izin IP</strong> dan{" "}
        <strong>masa aktif</strong> lisensi. Kalau lisensi sudah expired atau IP
        VPS tidak cocok, menu diblokir dan kamu harus menghubungi admin untuk
        perpanjang.
      </>
    ),
  },
  {
    q: "Kapan record DNS A dan NS dibuat?",
    a: (
      <>
        Untuk <strong>domain admin</strong>, record A dan NS otomatis dibuat
        saat setup di VPS memakai kode lisensi. Untuk{" "}
        <strong>subdomain sendiri</strong>, pasang sendiri record A{" "}
        <span className="mono">subdomain → IP VPS</span> dan NS{" "}
        <span className="mono">ns-subdomain → subdomain</span> di DNS kamu.
      </>
    ),
  },
  {
    q: "Kenapa NS SlowDNS diawali ns-?",
    a: (
      <>
        SlowDNS memakai pola <span className="mono">ns-&lt;subdomain&gt;</span>.
        Contoh: subdomain <span className="mono">sg.own.web.id</span> punya NS
        SlowDNS <span className="mono">ns-sg.own.web.id</span>.
      </>
    ),
  },
  {
    q: "Lupa kode lisensi atau mau perpanjang?",
    a: (
      <>
        Masukkan IP VPS di kolom <strong>Cek lisensi dari IP VPS</strong> untuk
        melihat kode lagi. Untuk perpanjang atau ubah masa aktif, hubungi admin.
        Pemilik lisensi VIP bisa masuk lewat panel <strong>Login VIP</strong> di
        bawah.
      </>
    ),
  },
];

export function UserApp({ meta }: { meta: MetaResponse }) {
  const settings = meta.settings;
  const domains = meta.domains.map((d) => d.name);

  const [clientName, setClientName] = useState("");
  const [ip, setIp] = useState("");
  const [plan, setPlan] = useState<Plan>("free");
  const [method, setMethod] = useState<Method>("custom");
  const [domain, setDomain] = useState(domains[0] ?? "");
  const [subdomain, setSubdomain] = useState("");
  const [fqdn, setFqdn] = useState("");
  const [nsFqdn, setNsFqdn] = useState("");
  const [nsTouched, setNsTouched] = useState(false);
  const [expiryKind, setExpiryKind] = useState<ExpiryKind>("duration");
  const [expiryValue, setExpiryValue] = useState("30");
  const [expiryUnit, setExpiryUnit] = useState<ExpiryUnit>("days");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{
    message: string;
    field?: string;
  } | null>(null);
  const [result, setResult] = useState<PublicLicenseResult | null>(null);
  const [lockedIp, setLockedIp] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [lookupIp, setLookupIp] = useState("");
  const [lookupMsg, setLookupMsg] = useState<{
    kind: "error" | "info";
    text: string;
  } | null>(null);
  const [statusInfo, setStatusInfo] = useState<PublicLicenseStatus | null>(
    null,
  );
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [openFaq, setOpenFaq] = useState<number | null>(null);

  const [vipCode, setVipCode] = useState("");
  const [vipBusy, setVipBusy] = useState(false);
  const [vipError, setVipError] = useState("");
  const [vipNotice, setVipNotice] = useState("");
  const [vipLicense, setVipLicense] = useState<PublicLicenseStatus | null>(
    null,
  );
  const [vipClientName, setVipClientName] = useState("");
  const [vipFqdn, setVipFqdn] = useState("");
  const [vipNs, setVipNs] = useState("");
  const [vipSaving, setVipSaving] = useState(false);

  useEffect(() => {
    if (!domains.includes(domain) && domains[0]) setDomain(domains[0]);
  }, [domains, domain]);

  useEffect(() => {
    let cancelled = false;
    api<VipMeResponse>("/api/public/vip/me")
      .then((res) => {
        if (!cancelled) setVipLicense(res.license);
      })
      .catch(() => {
        /* belum login VIP */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!vipLicense) return;
    setVipClientName(vipLicense.clientName);
    setVipFqdn(vipLicense.fqdn);
    setVipNs(vipLicense.nsFqdn);
  }, [vipLicense]);

  const activeDomain = useMemo(
    () => (domains.includes(domain) ? domain : (domains[0] ?? "")),
    [domain, domains],
  );

  const cleanSub = subdomain.trim().toLowerCase();
  const subError =
    method === "managed" && cleanSub ? validateSubdomainLabel(cleanSub) : null;
  const cleanFqdn = fqdn.trim().toLowerCase();
  const fqdnError =
    method === "custom" && cleanFqdn ? validateCustomFqdn(cleanFqdn) : null;
  const effectiveNs = nsTouched
    ? nsFqdn.trim().toLowerCase()
    : cleanFqdn
      ? `ns-${cleanFqdn}`
      : "";
  const nsError =
    method === "custom" && cleanFqdn && !fqdnError
      ? validateCustomNs(effectiveNs, cleanFqdn)
      : null;
  const clientError = clientName
    ? validateClientName(clientName)
    : "Nama klien wajib diisi.";
  const expiryValueNumber = Number(expiryValue);
  const expiryError =
    plan === "vip" && expiryKind === "duration"
      ? validateExpiryDuration(expiryValueNumber, expiryUnit)
      : null;

  const previewFqdn =
    method === "custom"
      ? cleanFqdn || "sg.domainanda.com"
      : cleanSub && !subError
        ? `${cleanSub}.${activeDomain}`
        : `${cleanSub || "sub"}.${activeDomain || "domain"}`;
  const previewNs =
    method === "custom"
      ? effectiveNs || `ns-${previewFqdn}`
      : `ns-${previewFqdn}`;
  const previewExpiry =
    plan === "free"
      ? `${FREE_EXPIRY_DAYS} hari (gratis)`
      : expiryKind === "lifetime"
        ? "Lifetime (seumur hidup)"
        : `${expiryValue || "0"} ${EXPIRY_UNIT_LABELS[expiryUnit].toLowerCase()}`;

  function applyResult(license: PublicLicenseResult) {
    setResult(license);
    setLockedIp(license.ip);
    setStatusInfo(null);
    setStatusError("");
  }

  async function checkIp(value: string) {
    const trimmed = value.trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed)) {
      setLockedIp(null);
      return;
    }
    if (trimmed === lockedIp) return;
    setChecking(true);
    try {
      const res = await api<LookupResponse>(
        `/api/public/licenses/lookup?ip=${encodeURIComponent(trimmed)}`,
      );
      setLockedIp(res.license.ip);
    } catch (err) {
      if (err instanceof ApiRequestError && err.isNotFound) setLockedIp(null);
    } finally {
      setChecking(false);
    }
  }

  async function checkStatus(targetIp: string) {
    setStatusBusy(true);
    setStatusError("");
    try {
      const res = await api<StatusResponse>(
        `/api/public/licenses/status?ip=${encodeURIComponent(targetIp)}`,
      );
      setStatusInfo(res.license);
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : "Gagal memeriksa status DNS.",
      );
    } finally {
      setStatusBusy(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (clientError) {
      setError({ message: clientError, field: "clientName" });
      return;
    }
    if (lockedIp && ip.trim() === lockedIp) {
      setError({
        message:
          "IP VPS ini sudah memiliki lisensi dan tidak bisa diubah lagi.",
        field: "ip",
      });
      return;
    }
    if (method === "custom") {
      const fqdnProblem = validateCustomFqdn(cleanFqdn);
      if (fqdnProblem) {
        setError({ message: fqdnProblem, field: "fqdn" });
        return;
      }
      const nsProblem = validateCustomNs(effectiveNs, cleanFqdn);
      if (nsProblem) {
        setError({ message: nsProblem, field: "nsFqdn" });
        return;
      }
    } else if (subError) {
      setError({ message: subError, field: "subdomain" });
      return;
    }
    if (plan === "vip" && expiryKind === "duration" && expiryError) {
      setError({ message: expiryError, field: "expiry" });
      return;
    }

    const body: Record<string, unknown> = {
      clientName,
      ip: ip.trim(),
      plan,
      method,
    };
    if (plan === "vip") {
      body.expiry =
        expiryKind === "lifetime"
          ? { kind: "lifetime" }
          : { kind: "duration", value: expiryValueNumber, unit: expiryUnit };
    }
    if (method === "custom") {
      body.fqdn = cleanFqdn;
      body.nsFqdn = effectiveNs;
    } else {
      body.domain = activeDomain;
      body.subdomain = cleanSub;
    }

    setSubmitting(true);
    try {
      const res = await api<{ ok: true; license: PublicLicenseResult }>(
        "/api/public/licenses",
        {
          method: "POST",
          body,
        },
      );
      applyResult(res.license);
    } catch (err) {
      if (err instanceof ApiRequestError)
        setError({ message: err.message, field: err.field });
      else setError({ message: "Gagal membuat lisensi." });
    } finally {
      setSubmitting(false);
    }
  }

  async function onSubmitLookup(e: React.FormEvent) {
    e.preventDefault();
    setLookupMsg(null);
    setChecking(true);
    try {
      const res = await api<LookupResponse>(
        `/api/public/licenses/lookup?ip=${encodeURIComponent(lookupIp.trim())}`,
      );
      applyResult(res.license);
      setIp(res.license.ip);
      setLookupMsg({
        kind: "info",
        text: "Lisensi ditemukan. Form dikunci untuk IP ini.",
      });
    } catch (err) {
      if (err instanceof ApiRequestError)
        setLookupMsg({ kind: "error", text: err.message });
      else setLookupMsg({ kind: "error", text: "Gagal mengecek lisensi." });
    } finally {
      setChecking(false);
    }
  }

  function resetForm() {
    setResult(null);
    setLockedIp(null);
    setIp("");
    setSubdomain("");
    setFqdn("");
    setNsFqdn("");
    setNsTouched(false);
    setClientName("");
    setError(null);
    setLookupMsg(null);
    setLookupIp("");
    setStatusInfo(null);
    setStatusError("");
  }

  async function onVipLogin(e: React.FormEvent) {
    e.preventDefault();
    setVipError("");
    setVipNotice("");
    setVipBusy(true);
    try {
      const res = await api<VipMeResponse>("/api/public/vip/login", {
        method: "POST",
        body: { code: vipCode },
      });
      setVipLicense(res.license);
      setVipCode("");
      setVipNotice("Berhasil masuk sebagai VIP.");
    } catch (err) {
      setVipError(
        err instanceof ApiRequestError ? err.message : "Gagal masuk VIP.",
      );
    } finally {
      setVipBusy(false);
    }
  }

  async function onVipLogout() {
    try {
      await api("/api/public/vip/logout", { method: "POST" });
    } catch {
      /* sesi tetap dibersihkan di sisi tampilan */
    }
    setVipLicense(null);
    setVipNotice("");
    setVipError("");
  }

  async function onVipSave(e: React.FormEvent) {
    e.preventDefault();
    if (!vipLicense) return;
    setVipError("");
    setVipNotice("");
    const nameProblem = validateClientName(vipClientName);
    if (nameProblem) {
      setVipError(nameProblem);
      return;
    }
    const body: Record<string, unknown> = { clientName: vipClientName };
    if (vipLicense.subdomainMode === "custom") {
      const cleanVipFqdn = vipFqdn.trim().toLowerCase();
      const fqdnProblem = validateCustomFqdn(cleanVipFqdn);
      if (fqdnProblem) {
        setVipError(fqdnProblem);
        return;
      }
      const cleanVipNs = vipNs.trim().toLowerCase() || `ns-${cleanVipFqdn}`;
      const nsProblem = validateCustomNs(cleanVipNs, cleanVipFqdn);
      if (nsProblem) {
        setVipError(nsProblem);
        return;
      }
      body.fqdn = cleanVipFqdn;
      body.nsFqdn = cleanVipNs;
    }
    setVipSaving(true);
    try {
      const res = await api<VipMeResponse>("/api/public/vip/license", {
        method: "PUT",
        body,
      });
      setVipLicense(res.license);
      setVipNotice("Data lisensi VIP berhasil diperbarui.");
    } catch (err) {
      setVipError(
        err instanceof ApiRequestError
          ? err.message
          : "Gagal menyimpan data lisensi.",
      );
    } finally {
      setVipSaving(false);
    }
  }

  const liveStatus = statusInfo?.dns ?? null;

  return (
    <div className="shell">
      <header className="topbar">
        <Brand title={settings.siteTitle} tag="license portal" />
        <Contacts settings={settings} />
      </header>

      <main>
        {settings.announcement ? (
          <div className="alert alert--info announcement" role="status">
            <strong>Pengumuman:</strong> {settings.announcement}
          </div>
        ) : null}

        <section className="hero">
          <div>
            <span className="hero__eyebrow">
              <IconTerminal width={14} height={14} /> SlowDNS · NS
              ns-&lt;subdomain&gt;
            </span>
            <h1 className="hero__title">
              Lisensi VPS untuk semua menu autoscript-vip.
            </h1>
            <p className="hero__lead">{settings.siteDescription}</p>
            <ol className="steps-mini">
              <li>
                Tulis <strong>nama klien</strong> (otomatis huruf kecil tanpa
                spasi), <strong>IP VPS</strong>, lalu pilih{" "}
                <strong>paket Gratis</strong> ({FREE_EXPIRY_DAYS} hari) atau{" "}
                <strong>VIP</strong> (masa aktif custom / Lifetime).
              </li>
              <li>
                Pilih subdomain: <strong>subdomain sendiri</strong> (isi
                subdomain + NS SlowDNS) atau <strong>domain admin</strong>{" "}
                (khusus VIP, record DNS dibuat otomatis).
              </li>
              <li>
                Saat setup di VPS cukup masukkan <strong>kode lisensi</strong>.
                Subdomain, NS, izin IP, dan masa aktif langsung dipasang dari
                lisensi ini.
              </li>
            </ol>
          </div>

          <div>
            {result ? (
              <div className="card result" aria-live="polite">
                <div className="card__head" style={{ marginBottom: 0 }}>
                  <div>
                    <h2 className="card__title">Lisensi kamu</h2>
                    <p className="card__sub">
                      {result.clientName || "-"} · IP {result.ip} · dibuat{" "}
                      {formatDate(result.createdAt)}
                    </p>
                  </div>
                  {statusBadge(result.expired ? "revoked" : result.status)}
                </div>

                <div className="code-box">
                  <span className="code-box__value" aria-label="Kode lisensi">
                    {normalizeLicenseCode(result.code)}
                  </span>
                  <CopyButton value={result.code} label="Salin kode" />
                </div>

                <div className="preview" aria-live="polite">
                  <div className="preview__row">
                    <span className="preview__key">Nama klien</span>
                    <span className="preview__val">
                      {result.clientName || "-"}
                    </span>
                  </div>
                  <div className="preview__row">
                    <span className="preview__key">Paket</span>
                    <span className="preview__val">{planText(result)}</span>
                  </div>
                  <div className="preview__row">
                    <span className="preview__key">Masa aktif</span>
                    <span className="preview__val">{expiryLabel(result)}</span>
                  </div>
                </div>

                {result.status === "revoked" ? (
                  <div className="alert alert--warn" role="alert">
                    <span>
                      Lisensi ini sudah dicabut oleh admin. Hubungi admin
                      {settings.contactNote
                        ? ` — ${settings.contactNote}`
                        : "."}
                    </span>
                  </div>
                ) : null}
                {result.plan === "vip" && !result.paid ? (
                  <div className="alert alert--warn" role="alert">
                    <span>
                      Lisensi VIP{" "}
                      <strong>menunggu verifikasi pembayaran admin</strong>.
                      Selesaikan pembayaran ke admin
                      {settings.contactNote ? ` (${settings.contactNote})` : ""}
                      ; setelah diverifikasi, kode ini bisa dipakai setup dan
                      masuk Login VIP.
                    </span>
                  </div>
                ) : null}
                {result.expired ? (
                  <div className="alert alert--error" role="alert">
                    <span>
                      Lisensi sudah expired. Hubungi admin untuk perpanjang masa
                      aktif.
                    </span>
                  </div>
                ) : null}

                <div className="records-wrap">
                  <table className="records">
                    <thead>
                      <tr>
                        <th>Record</th>
                        <th>Isi</th>
                        <th>
                          <span className="sr-only">Salin</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>
                          <span className="records__name">
                            <span className="badge badge--muted">A</span>
                            <span className="mono">{result.fqdn}</span>
                          </span>
                        </td>
                        <td className="mono">{result.ip}</td>
                        <td>
                          <CopyButton value={result.fqdn} label="" />
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <span className="records__name">
                            <span className="badge badge--muted">NS</span>
                            <span className="mono">{result.nsFqdn}</span>
                          </span>
                        </td>
                        <td className="mono">{result.fqdn}</td>
                        <td>
                          <CopyButton value={result.nsFqdn} label="" />
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <p className="cell-sub">
                  {result.subdomainMode === "custom"
                    ? "Subdomain sendiri: pasang record A dan NS di atas di DNS domain kamu."
                    : "Domain admin: record A dan NS dibuat otomatis di Cloudflare saat kode dipakai setup."}
                </p>

                <div className="status-box">
                  <div className="status-box__head">
                    <div>
                      <strong>Cek status DNS</strong>
                      <span className="cell-sub">
                        {result.subdomainMode === "custom"
                          ? "DNS subdomain sendiri dikelola di provider kamu."
                          : "Periksa record A dan NS langsung di Cloudflare."}
                      </span>
                    </div>
                    {result.subdomainMode === "managed" ? (
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => void checkStatus(result.ip)}
                        disabled={statusBusy}
                      >
                        <IconRefresh width={14} height={14} />
                        {statusBusy ? "Mengecek…" : "Cek sekarang"}
                      </button>
                    ) : null}
                  </div>
                  {statusError ? (
                    <div className="alert alert--error" role="alert">
                      {statusError}
                    </div>
                  ) : statusInfo?.dnsCheckError ? (
                    <div className="alert alert--warn" role="status">
                      Status DNS belum bisa diperiksa:{" "}
                      {statusInfo.dnsCheckError}
                    </div>
                  ) : liveStatus ? (
                    <ul className="status-list">
                      <li>
                        <span>
                          Record A <span className="mono">{result.fqdn}</span> →{" "}
                          <span className="mono">{result.ip}</span>
                        </span>
                        {liveStatus.a ? (
                          <span className="badge badge--ok">
                            <IconCheck width={12} height={12} /> aktif
                          </span>
                        ) : (
                          <span className="badge badge--warn">
                            <IconX width={12} height={12} /> belum ada
                          </span>
                        )}
                      </li>
                      <li>
                        <span>
                          Record NS{" "}
                          <span className="mono">{result.nsFqdn}</span> →{" "}
                          <span className="mono">{result.fqdn}</span>
                        </span>
                        {liveStatus.ns ? (
                          <span className="badge badge--ok">
                            <IconCheck width={12} height={12} /> aktif
                          </span>
                        ) : (
                          <span className="badge badge--warn">
                            <IconX width={12} height={12} /> belum ada
                          </span>
                        )}
                      </li>
                      <li className="status-list__meta">
                        Diperiksa {formatDate(liveStatus.checkedAt)}
                        {statusInfo?.activatedAt
                          ? ` · diaktivasi ${formatDate(statusInfo.activatedAt)}`
                          : ""}
                      </li>
                    </ul>
                  ) : (
                    <span className="cell-sub">
                      {result.subdomainMode === "custom"
                        ? "Tidak perlu cek otomatis — DNS milikmu sendiri."
                        : result.status === "active"
                          ? "DNS sudah aktif. Klik cek sekarang untuk memastikan record masih ada."
                          : "Record A dan NS dibuat otomatis saat kode dipakai di setup."}
                    </span>
                  )}
                </div>

                <ol className="ordered">
                  <li>Masuk ke VPS lalu jalankan setup autoscript-vip.</li>
                  <li>
                    Di setup, cukup masukkan <strong>kode lisensi</strong> di
                    atas.
                  </li>
                  <li>
                    Setelah selesai, buka menu — semua menu memeriksa izin IP
                    dan masa aktif lisensi ini.
                  </li>
                </ol>

                <div>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={resetForm}
                  >
                    Buat lisensi untuk IP lain
                  </button>
                </div>
              </div>
            ) : (
              <div className="card">
                <div className="card__head">
                  <div>
                    <h2 className="card__title">Buat kode lisensi</h2>
                    <p className="card__sub">
                      Isi data klien dan VPS. Setelah tersimpan, IP dan kode
                      tidak bisa diubah dari form ini.
                    </p>
                  </div>
                </div>

                {!settings.registrationOpen ? (
                  <div className="alert alert--warn" role="status">
                    Pendaftaran lisensi sedang ditutup. Kamu tetap bisa mengecek
                    lisensi lama dengan IP VPS.
                  </div>
                ) : null}

                <form className="form" onSubmit={onSubmit} noValidate>
                  {error ? (
                    <div className="alert alert--error" role="alert">
                      {error.message}
                    </div>
                  ) : null}

                  <div className="field">
                    <label className="field__label" htmlFor="client-name">
                      Nama klien
                    </label>
                    <input
                      id="client-name"
                      className="control mono"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="dendikusnandi"
                      value={clientName}
                      onChange={(e) => {
                        setClientName(sanitizeClientName(e.target.value));
                        setError(null);
                      }}
                      aria-invalid={
                        error?.field === "clientName" ? "true" : undefined
                      }
                      disabled={submitting}
                      required
                    />
                    {error?.field === "clientName" ? (
                      <span className="field__error">{error.message}</span>
                    ) : (
                      <span className="field__hint">
                        Otomatis huruf kecil &amp; tanpa spasi. Contoh: Dendi
                        Kusnandi → <span className="mono">dendikusnandi</span>.
                      </span>
                    )}
                  </div>

                  <div className="field">
                    <label className="field__label" htmlFor="ip">
                      IP VPS
                    </label>
                    <input
                      id="ip"
                      className="control mono"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="203.0.113.10"
                      value={ip}
                      onChange={(e) => setIp(e.target.value)}
                      onBlur={(e) => {
                        if (e.target.value.trim() !== lockedIp)
                          void checkIp(e.target.value);
                      }}
                      aria-invalid={error?.field === "ip" ? "true" : undefined}
                      disabled={submitting}
                      required
                    />
                    {lockedIp ? (
                      <span className="field__hint">
                        IP ini sudah punya lisensi — form dikunci agar tidak
                        dobel.
                      </span>
                    ) : (
                      <span className="field__hint">
                        {checking
                          ? "Mengecek IP…"
                          : "IP publik VPS (IPv4). Lisensi hanya jalan di IP ini."}
                      </span>
                    )}
                    {error?.field === "ip" ? (
                      <span className="field__error">{error.message}</span>
                    ) : null}
                  </div>

                  <div className="field">
                    <span className="field__label" id="plan-label">
                      Paket
                    </span>
                    <div
                      className="choice-grid"
                      role="radiogroup"
                      aria-labelledby="plan-label"
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={plan === "free"}
                        className={`choice${plan === "free" ? " choice--active" : ""}`}
                        onClick={() => {
                          setPlan("free");
                          setMethod("custom");
                          setError(null);
                        }}
                        disabled={submitting}
                      >
                        <span className="choice__title">Gratis</span>
                        <span className="choice__desc">
                          Aktif {FREE_EXPIRY_DAYS} hari · subdomain sendiri (DNS
                          diatur sendiri)
                        </span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={plan === "vip"}
                        className={`choice${plan === "vip" ? " choice--active" : ""}`}
                        onClick={() => {
                          setPlan("vip");
                          setError(null);
                        }}
                        disabled={submitting}
                      >
                        <span className="choice__title">
                          VIP <span className="badge badge--ok">berbayar</span>
                        </span>
                        <span className="choice__desc">
                          Masa aktif custom / Lifetime · subdomain sendiri atau
                          domain admin
                        </span>
                      </button>
                    </div>
                    {plan === "vip" ? (
                      <span className="field__hint">
                        VIP berbayar: buat lisensi, bayar ke admin
                        {settings.contactNote
                          ? ` (${settings.contactNote})`
                          : ""}
                        , lalu admin verifikasi. Setelah itu kode bisa dipakai
                        dan masuk Login VIP.
                      </span>
                    ) : null}
                  </div>

                  {plan === "vip" ? (
                    <div className="field">
                      <span className="field__label" id="expiry-label">
                        Masa aktif
                      </span>
                      <div
                        className="choice-grid"
                        role="radiogroup"
                        aria-labelledby="expiry-label"
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={expiryKind === "duration"}
                          className={`choice${expiryKind === "duration" ? " choice--active" : ""}`}
                          onClick={() => setExpiryKind("duration")}
                          disabled={submitting}
                        >
                          <span className="choice__title">Custom</span>
                          <span className="choice__desc">
                            Pilih angka + satuan waktu
                          </span>
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={expiryKind === "lifetime"}
                          className={`choice${expiryKind === "lifetime" ? " choice--active" : ""}`}
                          onClick={() => setExpiryKind("lifetime")}
                          disabled={submitting}
                        >
                          <span className="choice__title">Lifetime</span>
                          <span className="choice__desc">
                            Seumur hidup, tidak expired
                          </span>
                        </button>
                      </div>
                      {expiryKind === "duration" ? (
                        <div className="expiry-row">
                          <label htmlFor="expiry-value" className="sr-only">
                            Durasi masa aktif
                          </label>
                          <input
                            id="expiry-value"
                            className="control mono"
                            type="number"
                            min={1}
                            max={9999}
                            step={1}
                            inputMode="numeric"
                            value={expiryValue}
                            onChange={(e) => setExpiryValue(e.target.value)}
                            aria-invalid={
                              error?.field === "expiry" || expiryError
                                ? "true"
                                : undefined
                            }
                            disabled={submitting}
                          />
                          <label htmlFor="expiry-unit" className="sr-only">
                            Satuan waktu
                          </label>
                          <select
                            id="expiry-unit"
                            className="control"
                            value={expiryUnit}
                            onChange={(e) =>
                              setExpiryUnit(e.target.value as ExpiryUnit)
                            }
                            disabled={submitting}
                          >
                            {EXPIRY_UNITS.map((u) => (
                              <option key={u} value={u}>
                                {EXPIRY_UNIT_LABELS[u]}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : null}
                      {expiryError ? (
                        <span className="field__error">{expiryError}</span>
                      ) : null}
                      {error?.field === "expiry" ? (
                        <span className="field__error">{error.message}</span>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="field">
                    <span className="field__label" id="method-label">
                      Metode subdomain
                    </span>
                    <div
                      className="choice-grid"
                      role="radiogroup"
                      aria-labelledby="method-label"
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={method === "custom"}
                        className={`choice${method === "custom" ? " choice--active" : ""}`}
                        onClick={() => {
                          setMethod("custom");
                          setError(null);
                        }}
                        disabled={submitting}
                      >
                        <span className="choice__title">Subdomain sendiri</span>
                        <span className="choice__desc">
                          Isi subdomain + NS SlowDNS; DNS kamu atur sendiri
                        </span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={method === "managed"}
                        className={`choice${method === "managed" ? " choice--active" : ""}`}
                        onClick={() => {
                          setPlan("vip");
                          setMethod("managed");
                          setError(null);
                        }}
                        disabled={submitting || domains.length === 0}
                      >
                        <span className="choice__title">
                          Domain admin{" "}
                          <span className="badge badge--muted">khusus VIP</span>
                        </span>
                        <span className="choice__desc">
                          {domains.length
                            ? `${domains.length} domain tersedia · record A & NS otomatis`
                            : "Belum ada domain admin aktif"}
                        </span>
                      </button>
                    </div>
                  </div>

                  {method === "custom" ? (
                    <>
                      <div className="field">
                        <label className="field__label" htmlFor="fqdn">
                          Subdomain
                        </label>
                        <input
                          id="fqdn"
                          className="control mono"
                          autoComplete="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          placeholder="sg.domainanda.com"
                          value={fqdn}
                          onChange={(e) => {
                            setFqdn(
                              e.target.value.toLowerCase().replace(/\s+/g, ""),
                            );
                            setError(null);
                          }}
                          aria-invalid={
                            error?.field === "fqdn" || Boolean(fqdnError)
                              ? "true"
                              : undefined
                          }
                          disabled={submitting}
                          required
                        />
                        {fqdnError ? (
                          <span className="field__error">{fqdnError}</span>
                        ) : error?.field === "fqdn" ? (
                          <span className="field__error">{error.message}</span>
                        ) : (
                          <span className="field__hint">
                            Subdomain lengkap milikmu, contoh: sg.domainanda.com
                          </span>
                        )}
                      </div>
                      <div className="field">
                        <label className="field__label" htmlFor="ns-fqdn">
                          NS SlowDNS
                        </label>
                        <input
                          id="ns-fqdn"
                          className="control mono"
                          autoComplete="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          placeholder="ns-sg.domainanda.com"
                          value={effectiveNs}
                          onChange={(e) => {
                            setNsTouched(true);
                            setNsFqdn(
                              e.target.value.toLowerCase().replace(/\s+/g, ""),
                            );
                            setError(null);
                          }}
                          aria-invalid={
                            error?.field === "nsFqdn" || Boolean(nsError)
                              ? "true"
                              : undefined
                          }
                          disabled={submitting}
                          required
                        />
                        {nsError ? (
                          <span className="field__error">{nsError}</span>
                        ) : error?.field === "nsFqdn" ? (
                          <span className="field__error">{error.message}</span>
                        ) : (
                          <span className="field__hint">
                            Otomatis mengikuti pola ns-&lt;subdomain&gt;. Boleh
                            diubah.
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="field">
                        <label className="field__label" htmlFor="domain">
                          Domain admin
                        </label>
                        <select
                          id="domain"
                          className="control"
                          value={activeDomain}
                          onChange={(e) => setDomain(e.target.value)}
                          disabled={submitting || domains.length === 0}
                          aria-invalid={
                            error?.field === "domain" ? "true" : undefined
                          }
                        >
                          {domains.map((d) => (
                            <option key={d} value={d}>
                              {d}
                            </option>
                          ))}
                        </select>
                        {error?.field === "domain" ? (
                          <span className="field__error">{error.message}</span>
                        ) : null}
                      </div>

                      <div className="field">
                        <label className="field__label" htmlFor="subdomain">
                          Subdomain
                        </label>
                        <div className="input-group">
                          <input
                            id="subdomain"
                            className="control mono"
                            autoComplete="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            placeholder="sg"
                            maxLength={30}
                            value={subdomain}
                            onChange={(e) =>
                              setSubdomain(e.target.value.toLowerCase())
                            }
                            aria-invalid={
                              error?.field === "subdomain" || subError
                                ? "true"
                                : undefined
                            }
                            disabled={submitting}
                            required
                          />
                          <span className="input-group__suffix">
                            .{activeDomain}
                          </span>
                        </div>
                        {subError ? (
                          <span className="field__error">{subError}</span>
                        ) : error?.field === "subdomain" ? (
                          <span className="field__error">{error.message}</span>
                        ) : (
                          <span className="field__hint">
                            Satu label saja: huruf kecil, angka, tanda hubung.
                          </span>
                        )}
                      </div>
                    </>
                  )}

                  <div className="preview" aria-live="polite">
                    <div className="preview__row">
                      <span className="preview__key">Nama klien</span>
                      <span className="preview__val">{clientName || "-"}</span>
                    </div>
                    <div className="preview__row">
                      <span className="preview__key">Subdomain</span>
                      <span className="preview__val">{previewFqdn}</span>
                    </div>
                    <div className="preview__row">
                      <span className="preview__key">NS SlowDNS</span>
                      <span className="preview__val">{previewNs}</span>
                    </div>
                    <div className="preview__row">
                      <span className="preview__key">Masa aktif</span>
                      <span className="preview__val">{previewExpiry}</span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="btn btn--primary btn--block"
                    disabled={
                      submitting ||
                      !settings.registrationOpen ||
                      Boolean(clientError) ||
                      Boolean(subError) ||
                      Boolean(fqdnError) ||
                      Boolean(nsError) ||
                      Boolean(expiryError) ||
                      (lockedIp === ip.trim() && Boolean(lockedIp))
                    }
                  >
                    {submitting
                      ? "Membuat kode lisensi…"
                      : plan === "vip"
                        ? "Buat Kode Lisensi VIP"
                        : `Buat Kode Lisensi Gratis (${FREE_EXPIRY_DAYS} hari)`}
                  </button>
                </form>

                <div className="lookup">
                  <p className="card__sub">
                    Sudah pernah membuat dan lupa kodenya? Cek pakai IP VPS.
                  </p>
                  <form className="lookup__row" onSubmit={onSubmitLookup}>
                    <label htmlFor="lookup-ip" className="sr-only">
                      Cek lisensi dari IP VPS
                    </label>
                    <input
                      id="lookup-ip"
                      className="control mono"
                      placeholder="Cek lisensi dari IP VPS"
                      inputMode="decimal"
                      value={lookupIp}
                      onChange={(e) => setLookupIp(e.target.value)}
                      disabled={checking}
                    />
                    <button
                      type="submit"
                      className="btn"
                      disabled={checking || !lookupIp.trim()}
                    >
                      <IconSearch width={16} height={16} />
                      {checking ? "Mengecek…" : "Cek"}
                    </button>
                  </form>
                  {lookupMsg ? (
                    <div
                      className={`alert ${lookupMsg.kind === "error" ? "alert--error" : "alert--info"}`}
                      role="status"
                    >
                      {lookupMsg.text}
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="card vip-panel" aria-labelledby="vip-title">
          <div className="card__head">
            <div>
              <h2 id="vip-title" className="card__title">
                <IconShield
                  width={18}
                  height={18}
                  style={{ verticalAlign: "-3px", marginRight: 8 }}
                />
                Login VIP
              </h2>
              <p className="card__sub">
                Khusus lisensi paket VIP (berbayar). Masuk dengan kode lisensi
                untuk melihat masa aktif, status pembayaran, dan mengubah data
                lisensi.
              </p>
            </div>
            {vipLicense ? (
              <button
                type="button"
                className="btn btn--sm btn--ghost"
                onClick={() => void onVipLogout()}
              >
                Keluar VIP
              </button>
            ) : null}
          </div>

          {vipNotice ? (
            <div className="alert alert--info" role="status">
              {vipNotice}
            </div>
          ) : null}
          {vipError ? (
            <div className="alert alert--error" role="alert">
              {vipError}
            </div>
          ) : null}

          {!vipLicense ? (
            <form className="form" onSubmit={onVipLogin} noValidate>
              <div className="field">
                <label className="field__label" htmlFor="vip-code">
                  Kode lisensi VIP
                </label>
                <div className="lookup__row">
                  <input
                    id="vip-code"
                    className="control mono"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    placeholder="DRS-XXXX-XXXX-XXXX"
                    value={vipCode}
                    onChange={(e) => {
                      setVipCode(e.target.value.toUpperCase());
                      setVipError("");
                    }}
                    disabled={vipBusy}
                    required
                  />
                  <button
                    type="submit"
                    className="btn btn--primary"
                    disabled={vipBusy || !vipCode.trim()}
                  >
                    {vipBusy ? "Memeriksa…" : "Masuk VIP"}
                  </button>
                </div>
                <span className="field__hint">
                  Belum punya lisensi VIP? Buat lisensi dengan paket VIP, bayar
                  ke admin
                  {settings.contactNote ? ` (${settings.contactNote})` : ""},
                  lalu masuk di sini setelah admin verifikasi.
                </span>
              </div>
            </form>
          ) : (
            <div className="vip-body">
              <div className="code-box">
                <span className="code-box__value" aria-label="Kode lisensi VIP">
                  {normalizeLicenseCode(vipLicense.code)}
                </span>
                <CopyButton value={vipLicense.code} label="Salin kode" />
              </div>

              {vipLicense.status === "revoked" ? (
                <div className="alert alert--warn" role="alert">
                  Lisensi VIP ini sudah dicabut oleh admin. Hubungi admin untuk
                  info lanjut.
                </div>
              ) : null}
              {!vipLicense.paid ? (
                <div className="alert alert--warn" role="alert">
                  Pembayaran VIP belum diverifikasi admin. Hubungi admin untuk
                  menyelesaikan pembayaran.
                </div>
              ) : null}
              {vipLicense.expired ? (
                <div className="alert alert--error" role="alert">
                  Lisensi VIP sudah expired. Hubungi admin untuk perpanjang masa
                  aktif.
                </div>
              ) : null}

              <div className="preview" aria-live="polite">
                <div className="preview__row">
                  <span className="preview__key">Nama klien</span>
                  <span className="preview__val">
                    {vipLicense.clientName || "-"}
                  </span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">IP VPS</span>
                  <span className="preview__val">{vipLicense.ip}</span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">Paket</span>
                  <span className="preview__val">
                    {planText(vipLicense)}{" "}
                    {vipLicense.paid ? "· sudah bayar" : "· belum bayar"}
                  </span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">Masa aktif</span>
                  <span className="preview__val">
                    {expiryLabel(vipLicense)}
                  </span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">Subdomain</span>
                  <span className="preview__val">{vipLicense.fqdn}</span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">NS SlowDNS</span>
                  <span className="preview__val">{vipLicense.nsFqdn}</span>
                </div>
              </div>

              <form className="form" onSubmit={onVipSave} noValidate>
                <div className="field">
                  <label className="field__label" htmlFor="vip-client-name">
                    Ubah nama klien
                  </label>
                  <input
                    id="vip-client-name"
                    className="control mono"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={vipClientName}
                    onChange={(e) =>
                      setVipClientName(sanitizeClientName(e.target.value))
                    }
                    disabled={vipSaving}
                    required
                  />
                  <span className="field__hint">
                    Huruf kecil &amp; angka saja, tanpa spasi.
                  </span>
                </div>

                {vipLicense.subdomainMode === "custom" ? (
                  <>
                    <div className="field">
                      <label className="field__label" htmlFor="vip-fqdn">
                        Subdomain sendiri
                      </label>
                      <input
                        id="vip-fqdn"
                        className="control mono"
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={vipFqdn}
                        onChange={(e) =>
                          setVipFqdn(
                            e.target.value.toLowerCase().replace(/\s+/g, ""),
                          )
                        }
                        disabled={vipSaving}
                        required
                      />
                    </div>
                    <div className="field">
                      <label className="field__label" htmlFor="vip-ns">
                        NS SlowDNS
                      </label>
                      <input
                        id="vip-ns"
                        className="control mono"
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={vipNs}
                        onChange={(e) =>
                          setVipNs(
                            e.target.value.toLowerCase().replace(/\s+/g, ""),
                          )
                        }
                        disabled={vipSaving}
                        required
                      />
                    </div>
                  </>
                ) : (
                  <p className="field__hint">
                    Subdomain domain admin ({vipLicense.fqdn}, NS{" "}
                    {vipLicense.nsFqdn}) hanya bisa diubah oleh admin.
                  </p>
                )}

                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={vipSaving}
                >
                  {vipSaving ? "Menyimpan…" : "Simpan Perubahan VIP"}
                </button>
              </form>

              <p className="cell-sub">
                Mau perpanjang masa aktif atau ubah paket? Hubungi admin
                {settings.contactNote ? ` — ${settings.contactNote}` : "."}
              </p>
            </div>
          )}
        </section>

        <section className="card faq" aria-labelledby="faq-title">
          <div className="card__head">
            <div>
              <h2 id="faq-title" className="card__title">
                Pertanyaan umum
              </h2>
              <p className="card__sub">
                <IconActivity
                  width={14}
                  height={14}
                  style={{ verticalAlign: "-2px", marginRight: 6 }}
                />
                Hal yang sering ditanyakan sebelum dan sesudah membuat lisensi.
              </p>
            </div>
          </div>
          <div className="faq__list">
            {FAQ_ITEMS.map((item, index) => {
              const open = openFaq === index;
              return (
                <div
                  className={`faq__item${open ? " faq__item--open" : ""}`}
                  key={item.q}
                >
                  <button
                    type="button"
                    className="faq__q"
                    aria-expanded={open}
                    aria-controls={`faq-answer-${index}`}
                    onClick={() => setOpenFaq(open ? null : index)}
                  >
                    <span className="faq__icon" aria-hidden="true">
                      {open ? "−" : "+"}
                    </span>
                    {item.q}
                  </button>
                  {open ? (
                    <p className="faq__a" id={`faq-answer-${index}`}>
                      {item.a}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      </main>

      <Footer settings={settings} />
    </div>
  );
}
