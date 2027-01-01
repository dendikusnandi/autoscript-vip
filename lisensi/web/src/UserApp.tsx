import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  AccountInfo,
  LicenseInfo,
  MetaResponse,
  PaymentMethodInfo,
  PublicLicenseResult,
  PublicLicenseStatus,
  PublicSettings,
  TopupInfo,
} from "../../src/shared/types";
import {
  EXPIRY_UNITS,
  EXPIRY_UNIT_LABELS,
  computeVipPrice,
  isExpiredAt,
  nsFqdnFor,
  sanitizeClientName,
  validateClientName,
  validateCustomFqdn,
  validateCustomNs,
} from "../../src/shared/validation";
import type { ExpiryUnit } from "../../src/shared/validation";
import { ApiRequestError, api, formatDate } from "./api";
import {
  IconCheck,
  IconGlobe,
  IconLock,
  IconLogout,
  IconRefresh,
  IconTerminal,
  IconX,
} from "./icons";
import { Brand, Contacts, CopyButton, Footer, statusBadge } from "./ui";

interface LookupResponse {
  ok: true;
  license: PublicLicenseStatus;
}

interface AccountMeResponse {
  ok: true;
  account: AccountInfo;
  licenses: LicenseInfo[];
}

interface AuthResponse extends AccountMeResponse {
  ok: true;
}

interface TopupsResponse {
  ok: true;
  balance: number;
  topups: TopupInfo[];
}

const TOPUP_PRESETS = [20_000, 50_000, 100_000, 200_000];

function TopupPanel({
  methods,
  onDone,
}: {
  methods: PaymentMethodInfo[];
  onDone: (message: string) => void;
}) {
  const [balance, setBalance] = useState<number | null>(null);
  const [topups, setTopups] = useState<TopupInfo[]>([]);
  const [amount, setAmount] = useState("50000");
  const [methodId, setMethodId] = useState<number | "">(
    methods.find((m) => m.active)?.id ?? "",
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await api<TopupsResponse>("/api/public/topups");
      setBalance(res.balance);
      setTopups(res.topups);
    } catch {
      setError("Gagal memuat saldo.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const n = Math.trunc(Number(amount));
    if (!Number.isFinite(n) || n < 10_000) {
      setError("Top up minimal Rp10.000.");
      return;
    }
    setBusy(true);
    try {
      await api("/api/public/topups", {
        method: "POST",
        body: {
          amount: n,
          methodId: methodId === "" ? null : methodId,
          note,
        },
      });
      setNote("");
      await load();
      onDone(
        "Permintaan top up terkirim. Bayar sesuai nominal lewat metode yang dipilih, lalu admin memverifikasi (saldo masuk otomatis).",
      );
    } catch (err) {
      setError(
        err instanceof ApiRequestError ? err.message : "Gagal mengirim top up.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="topup">
      <div className="topup__balance">
        <span className="topup__label">Saldo kamu</span>
        <strong className="topup__amount">
          {balance === null ? "…" : formatRupiah(balance)}
        </strong>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={() => void load()}
        >
          <IconRefresh width={14} height={14} /> Muat ulang
        </button>
      </div>
      <form className="form" onSubmit={submit} noValidate>
        {error ? (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        ) : null}
        <div className="field">
          <span className="field__label">Nominal top up</span>
          <div className="choice-grid" role="group" aria-label="Nominal cepat">
            {TOPUP_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                role="radio"
                aria-checked={Number(amount) === preset}
                className={`choice${Number(amount) === preset ? " choice--active" : ""}`}
                onClick={() => setAmount(String(preset))}
              >
                <span className="choice__title">{formatRupiah(preset)}</span>
              </button>
            ))}
          </div>
          <label className="field__label" htmlFor="topup-amount">
            Nominal lain (Rp)
          </label>
          <input
            id="topup-amount"
            className="control mono"
            type="number"
            min={10_000}
            step={1000}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            disabled={busy}
            required
          />
          <span className="field__hint">Minimal Rp10.000 per top up.</span>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="topup-method">
            Bayar lewat
          </label>
          <select
            id="topup-method"
            className="control"
            value={methodId}
            onChange={(e) =>
              setMethodId(e.target.value === "" ? "" : Number(e.target.value))
            }
            disabled={busy}
          >
            <option value="">Pilih metode…</option>
            {methods
              .filter((m) => m.active)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {m.type}
                </option>
              ))}
          </select>
          <span className="field__hint">
            Transfer sesuai nominal ke metode yang dipilih.
          </span>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="topup-note">
            Keterangan (opsional)
          </label>
          <input
            id="topup-note"
            className="control"
            placeholder="Contoh: sudah transfer ke QRIS"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={busy}
            maxLength={300}
          />
        </div>
        <button
          type="submit"
          className="btn btn--primary btn--block"
          disabled={busy}
        >
          {busy ? "Mengirim…" : "Ajukan top up"}
        </button>
      </form>
      {topups.length ? (
        <div className="topup__history">
          <h3 className="side-panel__title">Riwayat top up</h3>
          <div className="preview">
            {topups.slice(0, 8).map((t) => (
              <div className="preview__row" key={t.id}>
                <span className="preview__key">
                  {formatDate(t.createdAt)}
                  {t.methodName ? ` · ${t.methodName}` : ""}
                </span>
                <span className="preview__val">
                  {formatRupiah(t.amount)}{" "}
                  {t.status === "approved"
                    ? "· masuk"
                    : t.status === "rejected"
                      ? "· ditolak"
                      : "· menunggu admin"}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

type AuthTab = "login" | "register";
type Method = "custom" | "managed";
type ExpiryKind = "duration" | "lifetime";

function formatRupiah(amount: number): string {
  const n = Math.max(0, Math.trunc(amount));
  return `Rp${n.toLocaleString("id-ID")}`;
}

function expiryLabel(lic: {
  lifetime: boolean;
  expiresAt: string | null;
  expiryValue?: number | null;
  expiryUnit?: ExpiryUnit | null;
}): string {
  if (lic.lifetime) return "Lifetime";
  if (!lic.expiresAt) return "Belum aktif";
  const when = formatDate(lic.expiresAt);
  if (isExpiredAt(lic.expiresAt, false)) return `Expired (${when})`;
  return when;
}

function planText(lic: {
  plan: "free" | "vip";
  subdomainMode: Method;
}): string {
  const plan = lic.plan === "vip" ? "VIP" : "Gratis";
  const mode =
    lic.subdomainMode === "custom" ? "subdomain sendiri" : "domain admin";
  return `${plan} · ${mode}`;
}

function remainingLabel(lic: LicenseInfo): string {
  if (lic.lifetime) return "Seumur hidup";
  if (!lic.expiresAt) return "Menunggu aktivasi";
  const diff = Date.parse(lic.expiresAt) - Date.now();
  if (Number.isNaN(diff)) return "-";
  if (diff <= 0) return "Sudah habis";
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  if (days > 0) return `${days} hari ${hours} jam lagi`;
  const minutes = Math.max(1, Math.floor((diff % 3600000) / 60000));
  return `${hours} jam ${minutes} menit lagi`;
}

function PaymentMethodsView({
  methods,
  settings,
}: {
  methods: PaymentMethodInfo[];
  settings: PublicSettings;
}) {
  const groups: {
    type: PaymentMethodInfo["type"];
    title: string;
    hint: string;
  }[] = [
    {
      type: "qris",
      title: "QRIS",
      hint: "Scan dengan e-wallet atau mobile banking apa pun.",
    },
    {
      type: "ewallet",
      title: "E-Wallet",
      hint: "Transfer ke nomor e-wallet berikut.",
    },
    {
      type: "bank",
      title: "Transfer Bank",
      hint: "Transfer ke rekening bank berikut.",
    },
  ];
  const active = methods.filter((m) => m.active);
  if (active.length === 0) {
    return (
      <div className="alert alert--warn" role="status">
        Belum ada metode pembayaran aktif. Hubungi admin
        {settings.contactNote ? ` — ${settings.contactNote}` : "."}
      </div>
    );
  }
  return (
    <div className="pay-methods">
      {groups.map((g) => {
        const items = active.filter((m) => m.type === g.type);
        if (items.length === 0) return null;
        return (
          <section key={g.type} className="pay-group" aria-label={g.title}>
            <h3 className="pay-group__title">{g.title}</h3>
            <p className="cell-sub">{g.hint}</p>
            <div className="pay-grid">
              {items.map((m) => (
                <article key={m.id} className="pay-card">
                  <div className="pay-card__head">
                    <strong>{m.name}</strong>
                    <span className="badge badge--muted">{g.title}</span>
                  </div>
                  {m.type === "qris" && m.imageUrl ? (
                    <img
                      className="pay-qr"
                      src={m.imageUrl}
                      alt={`Kode QRIS ${m.name}${m.accountName ? ` a.n ${m.accountName}` : ""}`}
                      loading="lazy"
                    />
                  ) : null}
                  {m.accountNumber ? (
                    <div className="pay-row">
                      <span className="pay-row__key">
                        {m.type === "qris"
                          ? "NMID"
                          : m.type === "bank"
                            ? "No. rekening"
                            : "No. e-wallet"}
                      </span>
                      <span className="pay-row__val mono">
                        {m.accountNumber}
                      </span>
                      <CopyButton value={m.accountNumber} label="" />
                    </div>
                  ) : null}
                  {m.accountName ? (
                    <div className="pay-row">
                      <span className="pay-row__key">Atas nama</span>
                      <span className="pay-row__val">{m.accountName}</span>
                    </div>
                  ) : null}
                  {m.instructions ? (
                    <p className="cell-sub">{m.instructions}</p>
                  ) : null}
                </article>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function ResultCard({
  result,
  onReset,
}: {
  result: PublicLicenseResult;
  onReset: () => void;
}) {
  return (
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
          {result.code}
        </span>
        <CopyButton value={result.code} />
      </div>

      <div className="preview">
        <div className="preview__row">
          <span className="preview__key">Paket</span>
          <span className="preview__val">{planText(result)}</span>
        </div>
        <div className="preview__row">
          <span className="preview__key">Masa aktif</span>
          <span className="preview__val">{expiryLabel(result)}</span>
        </div>
      </div>

      {result.plan === "vip" && !result.paid ? (
        <div className="alert alert--warn" role="alert">
          <span>
            Lisensi VIP <strong>menunggu verifikasi pembayaran admin</strong>.
            Selesaikan pembayaran lewat menu pembayaran di akun kamu, lalu admin
            akan memverifikasi.
          </span>
        </div>
      ) : null}
      {result.expired ? (
        <div className="alert alert--error" role="alert">
          <span>
            Lisensi sudah expired. Perpanjang lewat akun kamu atau hubungi
            admin.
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

      <ol className="ordered">
        <li>Masuk ke VPS lalu jalankan setup autoscript-vip.</li>
        <li>
          Di setup, cukup masukkan <strong>kode lisensi</strong> di atas.
        </li>
        <li>
          Setelah selesai, buka menu — semua menu memeriksa izin IP dan masa
          aktif lisensi ini.
        </li>
      </ol>

      <div>
        <button type="button" className="btn btn--ghost" onClick={onReset}>
          Buat lisensi lain
        </button>
      </div>
    </div>
  );
}

function PaymentPanel({
  license,
  mode,
  settings,
  methods,
  onClose,
  onDone,
}: {
  license: LicenseInfo;
  mode: "pay" | "renew";
  settings: PublicSettings;
  methods: PaymentMethodInfo[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const active = methods.filter((m) => m.active);
  const [methodId, setMethodId] = useState<string>(String(active[0]?.id ?? ""));
  const [paymentRef, setPaymentRef] = useState(license.paymentRef || "");
  const [expiryKind, setExpiryKind] = useState<ExpiryKind>(
    license.renewal?.lifetime ? "lifetime" : "duration",
  );
  const [expiryValue, setExpiryValue] = useState(
    String(license.renewal?.value ?? settings.freeExpiryValue),
  );
  const [expiryUnit, setExpiryUnit] = useState<ExpiryUnit>(
    license.renewal?.unit ?? settings.freeExpiryUnit,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [balance, setBalance] = useState<number | null>(null);
  const [payKind, setPayKind] = useState<"transfer" | "balance">("transfer");

  const renewAmount = useMemo(() => {
    if (mode !== "renew") return license.paidAmount;
    if (expiryKind === "lifetime") {
      return computeVipPrice(
        { kind: "lifetime" },
        settings.vipPrices.prices,
        settings.vipPrices.lifetime,
      );
    }
    const value = Number(expiryValue);
    if (!Number.isFinite(value) || value < 1) return 0;
    return computeVipPrice(
      { kind: "duration", value: Math.trunc(value), unit: expiryUnit },
      settings.vipPrices.prices,
      settings.vipPrices.lifetime,
    );
  }, [
    mode,
    license.paidAmount,
    expiryKind,
    expiryValue,
    expiryUnit,
    settings.vipPrices,
  ]);

  useEffect(() => {
    if (mode !== "renew") return;
    let alive = true;
    api<TopupsResponse>("/api/public/topups")
      .then((res) => {
        if (alive) setBalance(res.balance);
      })
      .catch(() => {
        if (alive) setBalance(null);
      });
    return () => {
      alive = false;
    };
  }, [mode]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (mode === "renew" && payKind === "balance") {
      if (balance !== null && balance < renewAmount) {
        setError(
          `Saldo tidak cukup (${formatRupiah(balance)}). Isi saldo dulu di tab Saldo.`,
        );
        return;
      }
      if (expiryKind === "duration") {
        const n = Number(expiryValue);
        if (!Number.isFinite(n) || n < 1 || !Number.isInteger(n)) {
          setError("Durasi perpanjangan harus angka bulat minimal 1.");
          return;
        }
      }
      setBusy(true);
      try {
        const res = await api<{
          ok: true;
          balance: number;
          license: PublicLicenseResult;
        }>("/api/public/vip/pay-balance", {
          method: "POST",
          body: {
            expiry:
              expiryKind === "lifetime"
                ? { kind: "lifetime" }
                : {
                    kind: "duration",
                    value: Number(expiryValue),
                    unit: expiryUnit,
                  },
          },
        });
        setBalance(res.balance);
        onDone(
          expiryKind === "lifetime"
            ? "Terbayar pakai saldo. Lisensi sekarang Lifetime."
            : "Terbayar pakai saldo. Masa aktif langsung bertambah tanpa menunggu admin.",
        );
      } catch (err) {
        setError(
          err instanceof ApiRequestError
            ? err.message
            : "Gagal membayar pakai saldo.",
        );
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!methodId) {
      setError("Pilih metode pembayaran dulu.");
      return;
    }
    if (mode === "renew" && expiryKind === "duration") {
      const n = Number(expiryValue);
      if (!Number.isFinite(n) || n < 1 || !Number.isInteger(n)) {
        setError("Durasi perpanjangan harus angka bulat minimal 1.");
        return;
      }
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        paymentMethodId: Number(methodId),
        paymentRef,
      };
      if (mode === "renew") {
        body.expiry =
          expiryKind === "lifetime"
            ? { kind: "lifetime" }
            : {
                kind: "duration",
                value: Number(expiryValue),
                unit: expiryUnit,
              };
      }
      await api(`/api/public/account/licenses/${license.id}/payment`, {
        method: "POST",
        body,
      });
      onDone(
        mode === "renew"
          ? "Permintaan perpanjangan terkirim. Admin akan memverifikasi pembayaran lalu masa aktif bertambah."
          : "Konfirmasi pembayaran terkirim. Admin akan memverifikasi dan mengaktifkan lisensi.",
      );
    } catch (err) {
      setError(
        err instanceof ApiRequestError
          ? err.message
          : "Gagal mengirim pembayaran.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pay-panel" aria-live="polite">
      <div className="card__head" style={{ marginBottom: 0 }}>
        <div>
          <h3 className="card__title">
            {mode === "renew" ? "Perpanjang lisensi" : "Selesaikan pembayaran"}
          </h3>
          <p className="card__sub">
            <span className="mono">{license.code}</span> · {license.fqdn}
          </p>
        </div>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={onClose}
        >
          Tutup
        </button>
      </div>

      <div className="pay-amount">
        <span>Total pembayaran</span>
        <strong>{formatRupiah(renewAmount)}</strong>
      </div>

      {mode === "renew" && balance !== null ? (
        <div className="field">
          <span className="field__label">Cara bayar</span>
          <div
            className="choice-grid"
            role="radiogroup"
            aria-label="Cara bayar"
          >
            <button
              type="button"
              role="radio"
              aria-checked={payKind === "transfer"}
              className={`choice${payKind === "transfer" ? " choice--active" : ""}`}
              onClick={() => setPayKind("transfer")}
              disabled={busy}
            >
              <span className="choice__title">Transfer</span>
              <span className="choice__desc">
                QRIS / e-wallet / bank, verifikasi admin
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={payKind === "balance"}
              className={`choice${payKind === "balance" ? " choice--active" : ""}`}
              onClick={() => setPayKind("balance")}
              disabled={busy}
            >
              <span className="choice__title">Saldo</span>
              <span className="choice__desc">
                Langsung aktif · saldo kamu {formatRupiah(balance)}
              </span>
            </button>
          </div>
        </div>
      ) : null}

      {mode === "renew" && payKind === "balance" ? (
        <div className="alert alert--info" role="status">
          Perpanjangan dipotong langsung dari saldo dan aktif seketika. Saldo
          belum cukup? Buka tab <strong>Saldo</strong> di bagian akun untuk top
          up.
        </div>
      ) : (
        <>
          <PaymentMethodsView methods={active} settings={settings} />

          <form className="form" onSubmit={submit} noValidate>
            {error ? (
              <div className="alert alert--error" role="alert">
                {error}
              </div>
            ) : null}
            {mode === "renew" ? (
              <div className="field">
                <span
                  className="field__label"
                  id={`renew-expiry-${license.id}`}
                >
                  Durasi perpanjangan
                </span>
                <div
                  className="choice-grid"
                  role="radiogroup"
                  aria-labelledby={`renew-expiry-${license.id}`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={expiryKind === "duration"}
                    className={`choice${expiryKind === "duration" ? " choice--active" : ""}`}
                    onClick={() => setExpiryKind("duration")}
                    disabled={busy}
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
                    disabled={busy}
                  >
                    <span className="choice__title">Lifetime</span>
                    <span className="choice__desc">
                      Seumur hidup, tidak expired
                    </span>
                  </button>
                </div>
                {expiryKind === "duration" ? (
                  <div className="expiry-row">
                    <label
                      htmlFor={`renew-value-${license.id}`}
                      className="sr-only"
                    >
                      Durasi perpanjangan
                    </label>
                    <input
                      id={`renew-value-${license.id}`}
                      className="control mono"
                      type="number"
                      min={1}
                      max={9999}
                      step={1}
                      inputMode="numeric"
                      value={expiryValue}
                      onChange={(e) => setExpiryValue(e.target.value)}
                      disabled={busy}
                    />
                    <label
                      htmlFor={`renew-unit-${license.id}`}
                      className="sr-only"
                    >
                      Satuan waktu
                    </label>
                    <select
                      id={`renew-unit-${license.id}`}
                      className="control"
                      value={expiryUnit}
                      onChange={(e) =>
                        setExpiryUnit(e.target.value as ExpiryUnit)
                      }
                      disabled={busy}
                    >
                      {EXPIRY_UNITS.map((u) => (
                        <option key={u} value={u}>
                          {EXPIRY_UNIT_LABELS[u]}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="field">
              <label
                className="field__label"
                htmlFor={`pay-method-${license.id}`}
              >
                Metode yang kamu pakai
              </label>
              <select
                id={`pay-method-${license.id}`}
                className="control"
                value={methodId}
                onChange={(e) => setMethodId(e.target.value)}
                disabled={busy}
                required
              >
                <option value="">Pilih metode…</option>
                {active.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.type === "qris"
                      ? "QRIS"
                      : m.type === "bank"
                        ? "Bank"
                        : "E-Wallet"}{" "}
                    · {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field__label" htmlFor={`pay-ref-${license.id}`}>
                Keterangan pembayaran (opsional)
              </label>
              <input
                id={`pay-ref-${license.id}`}
                className="control"
                placeholder="Contoh: DANA 0812xxxx a.n nama kamu"
                value={paymentRef}
                maxLength={300}
                onChange={(e) => setPaymentRef(e.target.value)}
                disabled={busy}
              />
              <span className="field__hint">
                Tulis nama pengirim / jam transfer agar admin mudah mencocokkan
                pembayaran.
              </span>
            </div>
            <button type="submit" className="btn btn--primary" disabled={busy}>
              {busy
                ? "Mengirim…"
                : mode === "renew" && payKind === "balance"
                  ? "Bayar pakai saldo"
                  : mode === "renew"
                    ? "Kirim permintaan perpanjangan"
                    : "Saya sudah bayar"}
            </button>
          </form>
        </>
      )}
    </div>
  );
}

export function UserApp({ meta }: { meta: MetaResponse }) {
  const { settings, paymentMethods } = meta;
  const domains = meta.domains;

  const [account, setAccount] = useState<AccountInfo | null>(meta.account);
  const [licenses, setLicenses] = useState<LicenseInfo[]>([]);
  const [loadingMe, setLoadingMe] = useState(Boolean(meta.account));

  const [authTab, setAuthTab] = useState<AuthTab>("login");
  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authConfirm, setAuthConfirm] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authNotice, setAuthNotice] = useState("");

  const [freeClientName, setFreeClientName] = useState("");
  const [freeIp, setFreeIp] = useState("");
  const [freeFqdn, setFreeFqdn] = useState("");
  const [freeNs, setFreeNs] = useState("");
  const [freeBusy, setFreeBusy] = useState(false);
  const [freeError, setFreeError] = useState("");
  const [freeResult, setFreeResult] = useState<PublicLicenseResult | null>(
    null,
  );

  const [vipClientName, setVipClientName] = useState(
    meta.account?.username ?? "",
  );
  const [vipIp, setVipIp] = useState("");
  const [vipMethod, setVipMethod] = useState<Method>("custom");
  const [vipDomain, setVipDomain] = useState(domains[0]?.name ?? "");
  const [vipSubdomain, setVipSubdomain] = useState("");
  const [vipFqdn, setVipFqdn] = useState("");
  const [vipNs, setVipNs] = useState("");
  const [vipExpiryKind, setVipExpiryKind] = useState<ExpiryKind>("duration");
  const [vipExpiryValue, setVipExpiryValue] = useState("30");
  const [vipExpiryUnit, setVipExpiryUnit] = useState<ExpiryUnit>("days");
  const [vipBusy, setVipBusy] = useState(false);
  const [vipError, setVipError] = useState("");
  const [vipResult, setVipResult] = useState<PublicLicenseResult | null>(null);

  const [payTarget, setPayTarget] = useState<{
    id: number;
    mode: "pay" | "renew";
  } | null>(null);
  const [notice, setNotice] = useState("");

  const [lookupIp, setLookupIp] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [lookupResult, setLookupResult] = useState<PublicLicenseStatus | null>(
    null,
  );

  const [faqOpen, setFaqOpen] = useState<number | null>(0);

  const refreshMe = useCallback(async () => {
    setLoadingMe(true);
    try {
      const res = await api<AccountMeResponse>("/api/public/account/me");
      setAccount(res.account);
      setLicenses(res.licenses);
    } catch {
      setAccount(null);
      setLicenses([]);
    } finally {
      setLoadingMe(false);
    }
  }, []);

  useEffect(() => {
    if (meta.account) void refreshMe();
  }, [meta.account, refreshMe]);

  // Status lisensi disegarkan otomatis tiap 30 detik supaya perubahan dari
  // admin (masa aktif, paket, persetujuan pembayaran) tampil realtime.
  useEffect(() => {
    if (!meta.account) return;
    const t = setInterval(() => void refreshMe(), 30_000);
    return () => clearInterval(t);
  }, [meta.account, refreshMe]);

  const vipPricePreview = useMemo(() => {
    if (vipExpiryKind === "lifetime") {
      return computeVipPrice(
        { kind: "lifetime" },
        settings.vipPrices.prices,
        settings.vipPrices.lifetime,
      );
    }
    const n = Number(vipExpiryValue);
    if (!Number.isFinite(n) || n < 1) return 0;
    return computeVipPrice(
      { kind: "duration", value: Math.trunc(n), unit: vipExpiryUnit },
      settings.vipPrices.prices,
      settings.vipPrices.lifetime,
    );
  }, [vipExpiryKind, vipExpiryValue, vipExpiryUnit, settings.vipPrices]);

  async function onAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    setAuthNotice("");
    const username = sanitizeClientName(authUsername);
    if (authTab === "register") {
      const nameProblem = validateClientName(authUsername);
      if (nameProblem) {
        setAuthError(nameProblem);
        return;
      }
      if (authPassword.length < 8) {
        setAuthError("Password minimal 8 karakter.");
        return;
      }
      if (authPassword !== authConfirm) {
        setAuthError("Konfirmasi password tidak sama.");
        return;
      }
    } else if (!username || !authPassword) {
      setAuthError("Nama klien dan password wajib diisi.");
      return;
    }
    setAuthBusy(true);
    try {
      const res = await api<AuthResponse>(
        authTab === "register"
          ? "/api/public/account/register"
          : "/api/public/account/login",
        {
          method: "POST",
          body: { username, password: authPassword },
        },
      );
      setAccount(res.account);
      setLicenses(res.licenses);
      setVipClientName(res.account.username);
      setAuthPassword("");
      setAuthConfirm("");
      setAuthNotice(
        authTab === "register"
          ? "Akun aktif. Sekarang kamu bisa membuat lisensi VIP dan mengelolanya di sini."
          : "Berhasil masuk.",
      );
    } catch (err) {
      setAuthError(
        err instanceof ApiRequestError ? err.message : "Gagal memproses akun.",
      );
    } finally {
      setAuthBusy(false);
    }
  }

  async function onLogout() {
    try {
      await api("/api/public/account/logout", { method: "POST" });
    } catch {
      // abaikan; sesi lokal tetap dibersihkan
    }
    setAccount(null);
    setLicenses([]);
    setPayTarget(null);
    setVipResult(null);
    setNotice("");
  }

  async function onCreateFree(e: React.FormEvent) {
    e.preventDefault();
    setFreeError("");
    const nameProblem = validateClientName(freeClientName);
    if (nameProblem) {
      setFreeError(nameProblem);
      return;
    }
    const fqdn = freeFqdn.trim().toLowerCase();
    const fqdnProblem = validateCustomFqdn(fqdn);
    if (fqdnProblem) {
      setFreeError(fqdnProblem);
      return;
    }
    const ns = freeNs.trim().toLowerCase() || `ns-${fqdn}`;
    const nsProblem = validateCustomNs(ns, fqdn);
    if (nsProblem) {
      setFreeError(nsProblem);
      return;
    }
    setFreeBusy(true);
    try {
      const res = await api<{ ok: true; license: PublicLicenseResult }>(
        "/api/public/licenses",
        {
          method: "POST",
          body: {
            clientName: freeClientName,
            ip: freeIp.trim(),
            plan: "free",
            method: "custom",
            fqdn,
            nsFqdn: ns,
          },
        },
      );
      setFreeResult(res.license);
      if (account) void refreshMe();
    } catch (err) {
      setFreeError(
        err instanceof ApiRequestError
          ? err.message
          : "Gagal membuat lisensi gratis.",
      );
    } finally {
      setFreeBusy(false);
    }
  }

  async function onCreateVip(e: React.FormEvent) {
    e.preventDefault();
    if (!account) return;
    setVipError("");
    const nameProblem = validateClientName(vipClientName || account.username);
    if (nameProblem) {
      setVipError(nameProblem);
      return;
    }
    const body: Record<string, unknown> = {
      clientName: vipClientName || account.username,
      ip: vipIp.trim(),
      plan: "vip",
      method: vipMethod,
      expiry:
        vipExpiryKind === "lifetime"
          ? { kind: "lifetime" }
          : {
              kind: "duration",
              value: Number(vipExpiryValue),
              unit: vipExpiryUnit,
            },
    };
    if (vipExpiryKind === "duration") {
      const n = Number(vipExpiryValue);
      if (!Number.isFinite(n) || n < 1 || !Number.isInteger(n)) {
        setVipError("Durasi harus angka bulat minimal 1.");
        return;
      }
    }
    if (vipMethod === "managed") {
      if (!vipDomain) {
        setVipError("Pilih domain admin.");
        return;
      }
      body.domain = vipDomain;
      body.subdomain = vipSubdomain.trim().toLowerCase();
    } else {
      const fqdn = vipFqdn.trim().toLowerCase();
      const fqdnProblem = validateCustomFqdn(fqdn);
      if (fqdnProblem) {
        setVipError(fqdnProblem);
        return;
      }
      const ns = vipNs.trim().toLowerCase() || `ns-${fqdn}`;
      const nsProblem = validateCustomNs(ns, fqdn);
      if (nsProblem) {
        setVipError(nsProblem);
        return;
      }
      body.fqdn = fqdn;
      body.nsFqdn = ns;
    }
    setVipBusy(true);
    try {
      const res = await api<{ ok: true; license: PublicLicenseResult }>(
        "/api/public/licenses",
        {
          method: "POST",
          body,
        },
      );
      setVipResult(res.license);
      const me = await api<AccountMeResponse>("/api/public/account/me");
      setLicenses(me.licenses);
      const created = me.licenses.find((l) => l.code === res.license.code);
      if (created) setPayTarget({ id: created.id, mode: "pay" });
      setVipIp("");
      setVipSubdomain("");
      setVipFqdn("");
      setVipNs("");
    } catch (err) {
      setVipError(
        err instanceof ApiRequestError
          ? err.message
          : "Gagal membuat lisensi VIP.",
      );
    } finally {
      setVipBusy(false);
    }
  }

  async function onLookup(e: React.FormEvent) {
    e.preventDefault();
    setLookupError("");
    setLookupResult(null);
    if (!lookupIp.trim()) {
      setLookupError("Isi IP VPS dulu.");
      return;
    }
    setLookupBusy(true);
    try {
      const res = await api<LookupResponse>(
        `/api/public/licenses/lookup?ip=${encodeURIComponent(lookupIp.trim())}`,
      );
      setLookupResult(res.license);
    } catch (err) {
      setLookupError(
        err instanceof ApiRequestError
          ? err.message
          : "Gagal mengecek lisensi.",
      );
    } finally {
      setLookupBusy(false);
    }
  }

  const payLicense = payTarget
    ? (licenses.find((l) => l.id === payTarget.id) ?? null)
    : null;

  const faqItems: { q: string; a: ReactNode }[] = [
    {
      q: "Apa bedanya paket Gratis dan VIP?",
      a: (
        <>
          Paket <strong>Gratis</strong> aktif {settings.freeExpiryValue}{" "}
          {EXPIRY_UNIT_LABELS[settings.freeExpiryUnit]} dan memakai subdomain
          sendiri, bisa dibuat tanpa login. Paket <strong>VIP</strong> berbayar
          dengan masa aktif custom (menit sampai tahun) atau Lifetime, bisa
          memakai subdomain sendiri atau domain admin, dan wajib punya akun.
        </>
      ),
    },
    {
      q: "Bagaimana cara masuk ke web lisensi?",
      a: "Daftar akun dengan nama klien dan password, lalu masuk lewat form login. Akun langsung aktif setelah daftar; lisensi VIP baru aktif setelah pembayaran diverifikasi admin.",
    },
    {
      q: "Bagaimana cara membayar VIP?",
      a: "Setelah membuat lisensi VIP, pilih metode pembayaran yang tersedia (QRIS, e-wallet, atau transfer bank), bayar sesuai nominal, lalu isi keterangan pembayaran dan tekan Saya sudah bayar. Admin akan memverifikasi.",
    },
    {
      q: "Bagaimana NS untuk subdomain sendiri?",
      a: (
        <>
          NS mengikuti pola <span className="mono">ns-&lt;subdomain&gt;</span>.
          Contoh: subdomain <span className="mono">sg.domainanda.com</span>{" "}
          memakai NS <span className="mono">ns-sg.domainanda.com</span>. Pasang
          record A dan NS di DNS domain kamu.
        </>
      ),
    },
    {
      q: "Apa yang terjadi kalau masa aktif habis?",
      a: "Semua menu autoscript-vip diblokir dan koneksi akun SSH/Xray diputus sampai lisensi diperpanjang. Setelah diperpanjang, menu dan koneksi aktif lagi otomatis.",
    },
  ];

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

        <section className="hero hero--intro">
          <div>
            <span className="hero__eyebrow">
              <IconTerminal width={14} height={14} /> autoscript-vip · lisensi
              VPS
            </span>
            <h1 className="hero__title">
              Lisensi VPS untuk semua menu autoscript-vip.
            </h1>
            <p className="hero__lead">{settings.siteDescription}</p>
            <div className="hero__actions">
              <a className="btn btn--primary" href="#gratis">
                Buat lisensi gratis
              </a>
              <a className="btn" href={account ? "#lisensi" : "#masuk"}>
                {account ? "Lisensi di akun" : "Masuk / daftar akun"}
              </a>
              <a className="btn btn--ghost" href="#vip">
                Paket VIP
              </a>
            </div>
            <div className="hero__stats">
              <div className="hero__stat">
                <span className="hero__stat-label">Gratis</span>
                <strong>
                  {settings.freeExpiryValue}{" "}
                  {EXPIRY_UNIT_LABELS[settings.freeExpiryUnit]}
                </strong>
              </div>
              <div className="hero__stat">
                <span className="hero__stat-label">VIP</span>
                <strong>Custom · Lifetime</strong>
              </div>
              <div className="hero__stat">
                <span className="hero__stat-label">Pembayaran</span>
                <strong>
                  {paymentMethods.filter((m) => m.active).length} metode
                </strong>
              </div>
            </div>
          </div>
          <div className="card hero__card">
            <div className="card__head">
              <div>
                <h2 className="card__title">Alur singkat</h2>
                <p className="card__sub">
                  Pilih paket, buat lisensi, lalu pasang di VPS.
                </p>
              </div>
            </div>
            <ol className="steps-mini">
              <li>
                <strong>Gratis</strong> langsung dibuat tanpa login lewat form
                gratis: isi nama klien, IP VPS, subdomain, dan NS (pola{" "}
                <span className="mono">ns-&lt;subdomain&gt;</span>).
              </li>
              <li>
                <strong>VIP</strong> butuh akun: masuk atau daftar dulu di form
                akun, pilih masa aktif custom atau Lifetime, lalu bayar.
              </li>
              <li>
                Di VPS cukup masukkan <strong>kode lisensi</strong>; IP, masa
                aktif, dan izin menu mengikuti lisensi itu.
              </li>
            </ol>
            <div className="row-actions" style={{ marginTop: 16 }}>
              <a className="btn btn--sm" href="#gratis">
                Isi form gratis
              </a>
              <a className="btn btn--sm btn--ghost" href="#masuk">
                {account ? "Akun saya" : "Login / daftar"}
              </a>
            </div>
          </div>
        </section>

        <section
          id="gratis"
          className="card section-card"
          aria-labelledby="gratis-title"
        >
          <div className="card__head">
            <div>
              <span className="section-tag">Form 1 · Tanpa login</span>
              <h2 className="card__title" id="gratis-title">
                Lisensi Gratis
              </h2>
              <p className="card__sub">
                Tanpa login · aktif {settings.freeExpiryValue}{" "}
                {EXPIRY_UNIT_LABELS[settings.freeExpiryUnit]} · subdomain
                sendiri
              </p>
            </div>
            <span className="badge badge--ok">Gratis</span>
          </div>

          {freeResult ? (
            <ResultCard
              result={freeResult}
              onReset={() => setFreeResult(null)}
            />
          ) : !settings.freeEnabled ? (
            <div className="alert alert--warn" role="status">
              Paket gratis sedang dinonaktifkan admin. Silakan daftar akun untuk
              paket VIP.
            </div>
          ) : !settings.registrationOpen ? (
            <div className="alert alert--warn" role="status">
              Pendaftaran lisensi sedang ditutup. Kamu tetap bisa mengecek
              lisensi lama dengan IP VPS.
            </div>
          ) : (
            <div className="split">
              <form className="form" onSubmit={onCreateFree} noValidate>
                {freeError ? (
                  <div className="alert alert--error" role="alert">
                    {freeError}
                  </div>
                ) : null}
                <div className="field">
                  <label className="field__label" htmlFor="free-client">
                    Nama klien
                  </label>
                  <input
                    id="free-client"
                    className="control mono"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="dendikusnandi"
                    value={freeClientName}
                    onChange={(e) => setFreeClientName(e.target.value)}
                    disabled={freeBusy}
                    required
                  />
                  <span className="field__hint">
                    Otomatis huruf kecil tanpa spasi. Contoh: Dendi Kusnandi →{" "}
                    <span className="mono">
                      {sanitizeClientName(freeClientName) || "dendikusnandi"}
                    </span>
                    .
                  </span>
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="free-ip">
                    IP VPS
                  </label>
                  <input
                    id="free-ip"
                    className="control mono"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="203.0.113.10"
                    value={freeIp}
                    onChange={(e) => setFreeIp(e.target.value)}
                    disabled={freeBusy}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="free-fqdn">
                    Subdomain
                  </label>
                  <input
                    id="free-fqdn"
                    className="control mono"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="sg.domainanda.com"
                    value={freeFqdn}
                    onChange={(e) => setFreeFqdn(e.target.value)}
                    disabled={freeBusy}
                    required
                  />
                  <span className="field__hint">
                    Subdomain penuh yang sudah kamu arahkan di Cloudflare.
                  </span>
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="free-ns">
                    Nameserver (NS)
                  </label>
                  <input
                    id="free-ns"
                    className="control mono"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="ns-sg.domainanda.com"
                    value={freeNs}
                    onChange={(e) => setFreeNs(e.target.value)}
                    disabled={freeBusy}
                  />
                  <span className="field__hint">
                    Pola <span className="mono">ns-&lt;subdomain&gt;</span>.
                    Kosongkan untuk memakai pola otomatis.
                  </span>
                </div>
                <button
                  type="submit"
                  className="btn btn--primary btn--block"
                  disabled={freeBusy}
                >
                  {freeBusy ? "Membuat…" : "Buat lisensi gratis"}
                </button>
              </form>
              <aside
                className="side-panel"
                aria-label="Ringkasan lisensi gratis"
              >
                <h3 className="side-panel__title">Ringkasan</h3>
                <div className="preview">
                  <div className="preview__row">
                    <span className="preview__key">Nama klien</span>
                    <span className="preview__val mono">
                      {sanitizeClientName(freeClientName) || "—"}
                    </span>
                  </div>
                  <div className="preview__row">
                    <span className="preview__key">IP VPS</span>
                    <span className="preview__val mono">
                      {freeIp.trim() || "—"}
                    </span>
                  </div>
                  <div className="preview__row">
                    <span className="preview__key">Subdomain</span>
                    <span className="preview__val mono">
                      {freeFqdn.trim().toLowerCase() || "—"}
                    </span>
                  </div>
                  <div className="preview__row">
                    <span className="preview__key">NS SlowDNS</span>
                    <span className="preview__val mono">
                      {freeNs.trim().toLowerCase() ||
                        (freeFqdn.trim() ? nsFqdnFor(freeFqdn) : "—")}
                    </span>
                  </div>
                  <div className="preview__row">
                    <span className="preview__key">Masa aktif</span>
                    <span className="preview__val">
                      {settings.freeExpiryValue}{" "}
                      {EXPIRY_UNIT_LABELS[settings.freeExpiryUnit]}
                    </span>
                  </div>
                </div>
                <p className="cell-sub">
                  Kode lisensi muncul setelah form dikirim. Simpan kode itu
                  untuk dipasang di VPS.
                </p>
              </aside>
            </div>
          )}
        </section>

        <section
          id="masuk"
          className="card section-card"
          aria-labelledby="masuk-title"
        >
          {account ? (
            <>
              <div className="card__head">
                <div>
                  <span className="section-tag">Akun</span>
                  <h2 className="card__title" id="masuk-title">
                    Akun {account.username}
                  </h2>
                  <p className="card__sub">
                    Status akun: <span className="badge badge--ok">aktif</span>{" "}
                    · daftar {formatDate(account.createdAt)}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() => void onLogout()}
                >
                  <IconLogout width={14} height={14} /> Keluar
                </button>
              </div>
              {authNotice ? (
                <div className="alert alert--info" role="status">
                  {authNotice}
                </div>
              ) : null}
              {notice ? (
                <div className="alert alert--info" role="status">
                  {notice}
                </div>
              ) : null}
              <div className="stats">
                <div className="stat">
                  <div className="stat__value">{licenses.length}</div>
                  <div className="stat__label">Total lisensi</div>
                </div>
                <div className="stat">
                  <div className="stat__value">
                    {licenses.filter((l) => l.status === "active").length}
                  </div>
                  <div className="stat__label">Aktif</div>
                </div>
                <div className="stat">
                  <div className="stat__value">
                    {
                      licenses.filter(
                        (l) =>
                          l.plan === "vip" && !l.paid && l.status !== "revoked",
                      ).length
                    }
                  </div>
                  <div className="stat__label">Menunggu bayar</div>
                </div>
              </div>
              <p className="cell-sub">
                Kelola lisensi VIP dan perpanjangan dari sini. Lisensi gratis
                juga tercatat di akun bila dibuat saat kamu sedang masuk.
              </p>
            </>
          ) : (
            <div className="split">
              <div>
                <div className="card__head">
                  <div>
                    <span className="section-tag">Form 2 · Akun</span>
                    <h2 className="card__title" id="masuk-title">
                      Masuk / Daftar Akun
                    </h2>
                    <p className="card__sub">
                      {authTab === "login"
                        ? "Masuk dengan nama klien dan password untuk membeli dan mengelola paket VIP."
                        : "Akun langsung aktif setelah daftar. Pembayaran VIP diverifikasi admin."}
                    </p>
                  </div>
                </div>

                <div className="tabs" role="tablist" aria-label="Mode akun">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={authTab === "login"}
                    className={`tab${authTab === "login" ? " tab--active" : ""}`}
                    onClick={() => {
                      setAuthTab("login");
                      setAuthError("");
                    }}
                  >
                    Masuk
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={authTab === "register"}
                    className={`tab${authTab === "register" ? " tab--active" : ""}`}
                    onClick={() => {
                      setAuthTab("register");
                      setAuthError("");
                    }}
                  >
                    Daftar
                  </button>
                </div>

                <form className="form" onSubmit={onAuthSubmit} noValidate>
                  {authError ? (
                    <div className="alert alert--error" role="alert">
                      {authError}
                    </div>
                  ) : null}
                  <div className="field">
                    <label className="field__label" htmlFor="auth-username">
                      Nama klien
                    </label>
                    <input
                      id="auth-username"
                      className="control mono"
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="dendikusnandi"
                      value={authUsername}
                      onChange={(e) => setAuthUsername(e.target.value)}
                      disabled={authBusy}
                      required
                    />
                    <span className="field__hint">
                      Huruf kecil dan angka tanpa spasi. Contoh: Dendi Kusnandi
                      → <span className="mono">dendikusnandi</span>.
                    </span>
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="auth-password">
                      Password
                    </label>
                    <input
                      id="auth-password"
                      className="control"
                      type="password"
                      autoComplete={
                        authTab === "login"
                          ? "current-password"
                          : "new-password"
                      }
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      disabled={authBusy}
                      required
                    />
                    {authTab === "register" ? (
                      <span className="field__hint">Minimal 8 karakter.</span>
                    ) : null}
                  </div>
                  {authTab === "register" ? (
                    <div className="field">
                      <label className="field__label" htmlFor="auth-confirm">
                        Ulangi password
                      </label>
                      <input
                        id="auth-confirm"
                        className="control"
                        type="password"
                        autoComplete="new-password"
                        value={authConfirm}
                        onChange={(e) => setAuthConfirm(e.target.value)}
                        disabled={authBusy}
                        required
                      />
                    </div>
                  ) : null}
                  <button
                    type="submit"
                    className="btn btn--primary btn--block"
                    disabled={authBusy}
                  >
                    <IconLock width={15} height={15} />
                    {authBusy
                      ? "Memproses…"
                      : authTab === "login"
                        ? "Masuk"
                        : "Daftar sekarang"}
                  </button>
                </form>
              </div>
              <aside className="side-panel">
                <h3 className="side-panel__title">Keuntungan punya akun</h3>
                <ul className="check-list">
                  <li>
                    <IconCheck width={14} height={14} /> Beli paket VIP dengan
                    masa aktif custom atau Lifetime.
                  </li>
                  <li>
                    <IconCheck width={14} height={14} /> Riwayat lisensi, status
                    pembayaran, dan perpanjangan di satu tempat.
                  </li>
                  <li>
                    <IconCheck width={14} height={14} /> Bayar lewat QRIS,
                    e-wallet, atau transfer bank.
                  </li>
                </ul>
                <p className="cell-sub">
                  Paket gratis tetap bisa dibuat tanpa akun di form atas.
                </p>
              </aside>
            </div>
          )}
        </section>

        <section
          id="vip"
          className="card section-card"
          aria-labelledby="vip-title"
        >
          <div className="card__head">
            <div>
              <span className="section-tag">Form 3 · Paket berbayar</span>
              <h2 className="card__title" id="vip-title">
                Paket VIP
              </h2>
              <p className="card__sub">
                Wajib punya akun · masa aktif custom atau Lifetime · QRIS,
                e-wallet, bank
              </p>
            </div>
          </div>
          {!account ? (
            <div className="alert alert--info" role="status">
              <span>
                <strong>Masuk atau daftar dulu</strong> untuk membeli paket VIP.{" "}
                <a href="#masuk">Buka form login / daftar</a>. Paket gratis
                tetap bisa dibuat tanpa login di form atas.
              </span>
            </div>
          ) : vipResult && payLicense ? (
            <PaymentPanel
              key={`${payLicense.id}-pay`}
              license={payLicense}
              mode="pay"
              settings={settings}
              methods={paymentMethods}
              onClose={() => setPayTarget(null)}
              onDone={(message) => {
                setPayTarget(null);
                setNotice(message);
                void refreshMe();
              }}
            />
          ) : (
            <form className="form" onSubmit={onCreateVip} noValidate>
              {vipError ? (
                <div className="alert alert--error" role="alert">
                  {vipError}
                </div>
              ) : null}
              <div className="field">
                <label className="field__label" htmlFor="vip-client">
                  Nama klien
                </label>
                <input
                  id="vip-client"
                  className="control mono"
                  value={vipClientName}
                  onChange={(e) => setVipClientName(e.target.value)}
                  disabled={vipBusy}
                  required
                />
              </div>
              <div className="field">
                <label className="field__label" htmlFor="vip-ip">
                  IP VPS
                </label>
                <input
                  id="vip-ip"
                  className="control mono"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="203.0.113.10"
                  value={vipIp}
                  onChange={(e) => setVipIp(e.target.value)}
                  disabled={vipBusy}
                  required
                />
              </div>

              <div className="field">
                <span className="field__label" id="vip-expiry-label">
                  Masa aktif
                </span>
                <div
                  className="choice-grid"
                  role="radiogroup"
                  aria-labelledby="vip-expiry-label"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={vipExpiryKind === "duration"}
                    className={`choice${vipExpiryKind === "duration" ? " choice--active" : ""}`}
                    onClick={() => setVipExpiryKind("duration")}
                    disabled={vipBusy}
                  >
                    <span className="choice__title">Custom</span>
                    <span className="choice__desc">
                      Pilih angka + satuan waktu
                    </span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={vipExpiryKind === "lifetime"}
                    className={`choice${vipExpiryKind === "lifetime" ? " choice--active" : ""}`}
                    onClick={() => setVipExpiryKind("lifetime")}
                    disabled={vipBusy}
                  >
                    <span className="choice__title">Lifetime</span>
                    <span className="choice__desc">
                      Seumur hidup, tidak expired
                    </span>
                  </button>
                </div>
                {vipExpiryKind === "duration" ? (
                  <div className="expiry-row">
                    <label htmlFor="vip-expiry-value" className="sr-only">
                      Durasi masa aktif
                    </label>
                    <input
                      id="vip-expiry-value"
                      className="control mono"
                      type="number"
                      min={1}
                      max={9999}
                      step={1}
                      inputMode="numeric"
                      value={vipExpiryValue}
                      onChange={(e) => setVipExpiryValue(e.target.value)}
                      disabled={vipBusy}
                    />
                    <label htmlFor="vip-expiry-unit" className="sr-only">
                      Satuan waktu
                    </label>
                    <select
                      id="vip-expiry-unit"
                      className="control"
                      value={vipExpiryUnit}
                      onChange={(e) =>
                        setVipExpiryUnit(e.target.value as ExpiryUnit)
                      }
                      disabled={vipBusy}
                    >
                      {EXPIRY_UNITS.map((u) => (
                        <option key={u} value={u}>
                          {EXPIRY_UNIT_LABELS[u]}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <span className="field__hint">
                  Total: <strong>{formatRupiah(vipPricePreview)}</strong> (harga
                  diatur admin)
                </span>
              </div>

              <div className="field">
                <span className="field__label" id="vip-method-label">
                  Metode subdomain
                </span>
                <div
                  className="choice-grid"
                  role="radiogroup"
                  aria-labelledby="vip-method-label"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={vipMethod === "custom"}
                    className={`choice${vipMethod === "custom" ? " choice--active" : ""}`}
                    onClick={() => setVipMethod("custom")}
                    disabled={vipBusy}
                  >
                    <span className="choice__title">Subdomain sendiri</span>
                    <span className="choice__desc">
                      Isi subdomain + NS; DNS kamu atur sendiri
                    </span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={vipMethod === "managed"}
                    className={`choice${vipMethod === "managed" ? " choice--active" : ""}`}
                    onClick={() => setVipMethod("managed")}
                    disabled={vipBusy || domains.length === 0}
                  >
                    <span className="choice__title">Domain admin</span>
                    <span className="choice__desc">
                      {domains.length
                        ? `${domains.length} domain tersedia · record A & NS otomatis`
                        : "Belum ada domain admin aktif"}
                    </span>
                  </button>
                </div>
              </div>

              {vipMethod === "custom" ? (
                <>
                  <div className="field">
                    <label className="field__label" htmlFor="vip-fqdn">
                      Subdomain
                    </label>
                    <input
                      id="vip-fqdn"
                      className="control mono"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="sg.domainanda.com"
                      value={vipFqdn}
                      onChange={(e) => setVipFqdn(e.target.value)}
                      disabled={vipBusy}
                      required
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="vip-ns">
                      Nameserver (NS)
                    </label>
                    <input
                      id="vip-ns"
                      className="control mono"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="ns-sg.domainanda.com"
                      value={vipNs}
                      onChange={(e) => setVipNs(e.target.value)}
                      disabled={vipBusy}
                    />
                    <span className="field__hint">
                      Pola <span className="mono">ns-&lt;subdomain&gt;</span>.
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div className="field">
                    <label className="field__label" htmlFor="vip-domain">
                      Domain admin
                    </label>
                    <select
                      id="vip-domain"
                      className="control"
                      value={vipDomain}
                      onChange={(e) => setVipDomain(e.target.value)}
                      disabled={vipBusy}
                    >
                      {domains.map((d) => (
                        <option key={d.name} value={d.name}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="vip-subdomain">
                      Subdomain
                    </label>
                    <input
                      id="vip-subdomain"
                      className="control mono"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="sg"
                      value={vipSubdomain}
                      onChange={(e) => setVipSubdomain(e.target.value)}
                      disabled={vipBusy}
                      required
                    />
                    <span className="field__hint">
                      {vipSubdomain.trim()
                        ? `${vipSubdomain.trim().toLowerCase()}.${vipDomain} · NS ns-${vipSubdomain.trim().toLowerCase()}.${vipDomain}`
                        : "Record A dan NS dibuat otomatis di Cloudflare saat kode dipakai setup."}
                    </span>
                  </div>
                </>
              )}

              <button
                type="submit"
                className="btn btn--primary btn--block"
                disabled={vipBusy}
              >
                {vipBusy ? "Membuat…" : "Buat lisensi VIP"}
              </button>
            </form>
          )}
        </section>

        {account ? (
          <section
            id="lisensi"
            className="card section-card"
            aria-labelledby="lisensi-title"
          >
            <div className="card__head">
              <div>
                <span className="section-tag">Dashboard</span>
                <h2 className="card__title" id="lisensi-title">
                  Lisensi di akun kamu
                </h2>
                <p className="card__sub">
                  Pantau status, bayar lisensi VIP, dan ajukan perpanjangan.
                </p>
              </div>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => void refreshMe()}
                disabled={loadingMe}
              >
                <IconRefresh width={14} height={14} />{" "}
                {loadingMe ? "Memuat…" : "Muat ulang"}
              </button>
            </div>

            {licenses.length === 0 ? (
              <p className="empty">
                Belum ada lisensi di akun ini. Buat paket VIP di atas untuk
                mulai.
              </p>
            ) : (
              <div className="lic-list">
                {licenses.map((lic) => {
                  const isPayOpen = payTarget?.id === lic.id;
                  return (
                    <article key={lic.id} className="lic-item">
                      <div className="lic-item__head">
                        <div>
                          <strong className="mono">{lic.code}</strong>
                          <span className="cell-sub">
                            {" "}
                            · {lic.fqdn} · IP {lic.ip}
                          </span>
                        </div>
                        <div className="lic-item__badges">
                          {lic.status === "revoked" ? (
                            <span className="badge badge--danger">dicabut</span>
                          ) : lic.plan === "vip" && !lic.paid ? (
                            <span className="badge badge--warn">
                              menunggu pembayaran
                            </span>
                          ) : lic.expired ? (
                            <span className="badge badge--danger">expired</span>
                          ) : (
                            <span className="badge badge--ok">
                              <IconCheck width={12} height={12} /> aktif
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="preview">
                        <div className="preview__row">
                          <span className="preview__key">Paket</span>
                          <span className="preview__val">{planText(lic)}</span>
                        </div>
                        <div className="preview__row">
                          <span className="preview__key">Masa aktif</span>
                          <span className="preview__val">
                            {expiryLabel(lic)} · {remainingLabel(lic)}
                          </span>
                        </div>
                        <div className="preview__row">
                          <span className="preview__key">Pembayaran</span>
                          <span className="preview__val">
                            {lic.plan === "free"
                              ? "Gratis"
                              : lic.paid
                                ? `Lunas ${formatRupiah(lic.paidAmount)}`
                                : `Belum bayar · ${formatRupiah(lic.paidAmount)}`}
                          </span>
                        </div>
                        {lic.renewal ? (
                          <div className="preview__row">
                            <span className="preview__key">Perpanjangan</span>
                            <span className="preview__val">
                              Menunggu verifikasi admin ·{" "}
                              {lic.renewal.lifetime
                                ? "Lifetime"
                                : `${lic.renewal.value} ${EXPIRY_UNIT_LABELS[lic.renewal.unit ?? "days"]}`}{" "}
                              · {formatRupiah(lic.renewal.amount)}
                            </span>
                          </div>
                        ) : null}
                      </div>

                      {lic.status !== "revoked" &&
                      (!lic.paid || lic.plan === "vip") ? (
                        <div className="row-actions">
                          {!lic.paid ? (
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              onClick={() =>
                                setPayTarget({ id: lic.id, mode: "pay" })
                              }
                            >
                              Bayar sekarang
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn--sm"
                              onClick={() =>
                                setPayTarget({ id: lic.id, mode: "renew" })
                              }
                              disabled={Boolean(lic.renewal)}
                            >
                              {lic.renewal
                                ? "Menunggu verifikasi perpanjangan"
                                : "Perpanjang"}
                            </button>
                          )}
                          {lic.subdomainMode === "custom" && !lic.paid ? (
                            <span className="cell-sub">
                              Bayar sesuai nominal lalu admin verifikasi
                              pembayaran.
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {isPayOpen ? (
                        <PaymentPanel
                          key={`${lic.id}-${payTarget?.mode}`}
                          license={lic}
                          mode={payTarget?.mode ?? "pay"}
                          settings={settings}
                          methods={paymentMethods}
                          onClose={() => setPayTarget(null)}
                          onDone={(message) => {
                            setPayTarget(null);
                            setNotice(message);
                            void refreshMe();
                          }}
                        />
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ) : null}

        {account ? (
          <section
            id="saldo"
            className="card section-card"
            aria-labelledby="saldo-title"
          >
            <div className="card__head">
              <div>
                <span className="section-tag">Akun</span>
                <h2 className="card__title" id="saldo-title">
                  Saldo &amp; top up
                </h2>
                <p className="card__sub">
                  Isi saldo sekali, lalu perpanjang lisensi VIP kapan saja tanpa
                  menunggu verifikasi admin.
                </p>
              </div>
            </div>
            <TopupPanel
              methods={paymentMethods}
              onDone={(message) => {
                setNotice(message);
                void refreshMe();
              }}
            />
          </section>
        ) : null}

        <section
          id="pembayaran"
          className="card section-card"
          aria-labelledby="pembayaran-title"
        >
          <div className="card__head">
            <div>
              <span className="section-tag">Info</span>
              <h2 className="card__title" id="pembayaran-title">
                Metode pembayaran
              </h2>
              <p className="card__sub">
                QRIS, e-wallet, dan transfer bank yang diterima. Diatur langsung
                oleh admin.
              </p>
            </div>
          </div>
          <PaymentMethodsView methods={paymentMethods} settings={settings} />
        </section>

        <section
          id="cek"
          className="card section-card"
          aria-labelledby="cek-title"
        >
          <div className="card__head">
            <div>
              <span className="section-tag">Tanpa login</span>
              <h2 className="card__title" id="cek-title">
                Cek status lisensi
              </h2>
              <p className="card__sub">
                Masukkan IP VPS untuk melihat status lisensi tanpa login.
              </p>
            </div>
          </div>
          <form className="lookup" onSubmit={onLookup} noValidate>
            <div className="field">
              <label className="field__label" htmlFor="lookup-ip">
                IP VPS
              </label>
              <input
                id="lookup-ip"
                className="control mono"
                inputMode="decimal"
                placeholder="203.0.113.10"
                value={lookupIp}
                onChange={(e) => setLookupIp(e.target.value)}
                disabled={lookupBusy}
              />
            </div>
            <button type="submit" className="btn" disabled={lookupBusy}>
              <IconGlobe width={14} height={14} />{" "}
              {lookupBusy ? "Mengecek…" : "Cek lisensi"}
            </button>
          </form>
          {lookupError ? (
            <div className="alert alert--error" role="alert">
              {lookupError}
            </div>
          ) : null}
          {lookupResult ? (
            <div className="status-box">
              <div className="status-box__head">
                <div>
                  <strong className="mono">{lookupResult.code}</strong>
                  <span className="cell-sub">
                    {" "}
                    · {lookupResult.fqdn} · {planText(lookupResult)}
                  </span>
                </div>
                {statusBadge(
                  lookupResult.expired ? "revoked" : lookupResult.status,
                )}
              </div>
              <div className="preview">
                <div className="preview__row">
                  <span className="preview__key">Klien</span>
                  <span className="preview__val">
                    {lookupResult.clientName || "-"}
                  </span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">Masa aktif</span>
                  <span className="preview__val">
                    {expiryLabel(lookupResult)}
                  </span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">Pembayaran</span>
                  <span className="preview__val">
                    {lookupResult.plan === "free"
                      ? "Gratis"
                      : lookupResult.paid
                        ? "Lunas"
                        : "Belum diverifikasi"}
                  </span>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        <section
          id="faq"
          className="card section-card"
          aria-labelledby="faq-title"
        >
          <div className="card__head">
            <div>
              <span className="section-tag">FAQ</span>
              <h2 className="card__title" id="faq-title">
                Pertanyaan umum
              </h2>
              <p className="card__sub">
                Hal yang paling sering ditanyakan tentang lisensi
                autoscript-vip.
              </p>
            </div>
          </div>
          <div className="faq__list">
            {faqItems.map((item, idx) => {
              const open = faqOpen === idx;
              return (
                <div
                  key={item.q}
                  className={`faq__item${open ? " faq__item--open" : ""}`}
                >
                  <button
                    type="button"
                    className="faq__q"
                    aria-expanded={open}
                    onClick={() => setFaqOpen(open ? null : idx)}
                  >
                    {item.q}
                    <span className="faq__icon" aria-hidden="true">
                      {open ? <IconX width={14} height={14} /> : "+"}
                    </span>
                  </button>
                  {open ? <div className="faq__a">{item.a}</div> : null}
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
