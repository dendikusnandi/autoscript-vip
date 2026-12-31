import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AdminSettings,
  AdminStats,
  DomainInfo,
  EventInfo,
  LicenseDetail,
  LicenseInfo,
  PublicSettings,
} from "../../src/shared/types";
import {
  EXPIRY_UNITS,
  EXPIRY_UNIT_LABELS,
  sanitizeClientName,
  type ExpiryUnit,
} from "../../src/shared/validation";
import { ApiRequestError, api, formatDate } from "./api";
import {
  IconActivity,
  IconEdit,
  IconGlobe,
  IconLock,
  IconLogout,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconShield,
  IconTrash,
  IconX,
} from "./icons";
import { Brand, CopyButton, Footer, statusBadge, useToast } from "./ui";

type Tab = "overview" | "licenses" | "domains" | "settings" | "events";

interface LicenseForm {
  ip: string;
  clientName: string;
  plan: "free" | "vip";
  method: "custom" | "managed";
  domain: string;
  subdomain: string;
  fqdn: string;
  nsFqdn: string;
  notes: string;
  status: "issued" | "active" | "revoked";
  skipDnsCheck: boolean;
  expiryKind: "duration" | "lifetime";
  expiryValue: string;
  expiryUnit: ExpiryUnit;
  paid: boolean;
  paidAmount: string;
}

const EMPTY_FORM: LicenseForm = {
  ip: "",
  clientName: "",
  plan: "vip",
  method: "managed",
  domain: "",
  subdomain: "",
  fqdn: "",
  nsFqdn: "",
  notes: "",
  status: "issued",
  skipDnsCheck: false,
  expiryKind: "lifetime",
  expiryValue: "30",
  expiryUnit: "days",
  paid: true,
  paidAmount: "0",
};

type ExpiryInput =
  | { kind: "lifetime" }
  | {
      kind: "duration";
      value: number;
      unit: ExpiryUnit;
    };

function expiryPayload(form: LicenseForm): ExpiryInput {
  if (form.expiryKind === "lifetime") return { kind: "lifetime" };
  return {
    kind: "duration",
    value: Number(form.expiryValue) || 0,
    unit: form.expiryUnit,
  };
}

function PlanBadge({ lic }: { lic: LicenseInfo }) {
  return lic.plan === "vip" ? (
    <span className="badge badge--ok">VIP</span>
  ) : (
    <span className="badge badge--muted">Gratis</span>
  );
}

function ExpiryCell({ lic }: { lic: LicenseInfo }) {
  return (
    <>
      <span className="mono">
        {lic.lifetime ? "Lifetime" : expiryText(lic)}
      </span>
      {lic.expired ? (
        <span className="cell-sub">
          <span className="badge badge--danger">kedaluwarsa</span>
        </span>
      ) : null}
      {lic.plan === "vip" ? (
        <span className="cell-sub">
          <span className={`badge ${lic.paid ? "badge--ok" : "badge--warn"}`}>
            {lic.paid ? "lunas" : "belum bayar"}
          </span>
        </span>
      ) : null}
    </>
  );
}

function expiryText(lic: LicenseInfo): string {
  if (lic.lifetime) return "Lifetime";
  if (lic.expiresAt) return formatDate(lic.expiresAt);
  if (lic.expiryValue && lic.expiryUnit) {
    return `${lic.expiryValue} ${EXPIRY_UNIT_LABELS[lic.expiryUnit]} (menunggu verifikasi)`;
  }
  return "Menunggu verifikasi";
}

function subOnly(fqdn: string, domain: string): string {
  const suffix = `.${domain}`;
  return fqdn.endsWith(suffix) ? fqdn.slice(0, -suffix.length) : fqdn;
}

export function AdminApp({
  initialSettings,
}: {
  initialSettings: PublicSettings;
}) {
  const [auth, setAuth] = useState<"checking" | "login" | "authed">("checking");
  const [tab, setTab] = useState<Tab>("overview");
  const [password, setPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState("");
  const { show, node: toastNode } = useToast();

  const [licenses, setLicenses] = useState<LicenseInfo[] | null>(null);
  const [domains, setDomains] = useState<DomainInfo[] | null>(null);
  const [events, setEvents] = useState<EventInfo[] | null>(null);
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [eventType, setEventType] = useState("");
  const [eventLimit, setEventLimit] = useState(150);
  const [domainFilter, setDomainFilter] = useState("");
  const [detail, setDetail] = useState<LicenseDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [syncAllBusy, setSyncAllBusy] = useState(false);
  const [cfTest, setCfTest] = useState<{
    busy: boolean;
    ok: boolean;
    message: string;
  } | null>(null);

  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [planFilter, setPlanFilter] = useState("");
  const [extendTarget, setExtendTarget] = useState<LicenseInfo | null>(null);
  const [extendForm, setExtendForm] = useState<{
    kind: "duration" | "lifetime";
    value: string;
    unit: ExpiryUnit;
  }>({ kind: "duration", value: "30", unit: "days" });
  const [extendSaving, setExtendSaving] = useState(false);
  const [modal, setModal] = useState<
    { mode: "create" } | { mode: "edit"; license: LicenseInfo } | null
  >(null);
  const [deleteTarget, setDeleteTarget] = useState<LicenseInfo | null>(null);
  const [form, setForm] = useState<LicenseForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<{
    message: string;
    field?: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const [newDomain, setNewDomain] = useState("");
  const [domainError, setDomainError] = useState("");
  const [siteForm, setSiteForm] = useState<PublicSettings>(initialSettings);
  const [passForm, setPassForm] = useState({
    current: "",
    next: "",
    confirm: "",
  });
  const [passError, setPassError] = useState("");

  const handleAuthError = useCallback((err: unknown) => {
    if (err instanceof ApiRequestError && err.isUnauthorized) {
      setAuth("login");
      return true;
    }
    return false;
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [lic, dom, ev, st, sts] = await Promise.all([
        api<{ ok: true; licenses: LicenseInfo[] }>("/api/admin/licenses"),
        api<{ ok: true; domains: DomainInfo[] }>("/api/admin/domains"),
        api<{ ok: true; events: EventInfo[]; types: string[] }>(
          "/api/admin/events?limit=150",
        ),
        api<{ ok: true; settings: AdminSettings }>("/api/admin/settings"),
        api<{ ok: true; stats: AdminStats }>("/api/admin/stats"),
      ]);
      setLicenses(lic.licenses);
      setDomains(dom.domains);
      setEvents(ev.events);
      setEventTypes(ev.types ?? []);
      setSettings(st.settings);
      setStats(sts.stats);
      setSiteForm({
        siteTitle: st.settings.siteTitle,
        siteDescription: st.settings.siteDescription,
        contactWhatsapp: st.settings.contactWhatsapp,
        contactTelegram: st.settings.contactTelegram,
        contactNote: st.settings.contactNote,
        announcement: st.settings.announcement,
        registrationOpen: st.settings.registrationOpen,
      });
    } catch (err) {
      if (!handleAuthError(err))
        show(
          err instanceof Error ? err.message : "Gagal memuat data.",
          "error",
        );
    }
  }, [handleAuthError, show]);

  const loadEvents = useCallback(
    async (type = eventType, limit = eventLimit) => {
      const query = new URLSearchParams({ limit: String(limit) });
      if (type) query.set("type", type);
      const res = await api<{ ok: true; events: EventInfo[]; types: string[] }>(
        `/api/admin/events?${query.toString()}`,
      );
      setEvents(res.events);
      setEventTypes(res.types ?? []);
    },
    [eventType, eventLimit],
  );

  const reloadLicenses = useCallback(async () => {
    const [lic, ev, sts] = await Promise.all([
      api<{ ok: true; licenses: LicenseInfo[] }>("/api/admin/licenses"),
      api<{ ok: true; events: EventInfo[]; types: string[] }>(
        "/api/admin/events?limit=150",
      ),
      api<{ ok: true; stats: AdminStats }>("/api/admin/stats"),
    ]);
    setLicenses(lic.licenses);
    setEvents(ev.events);
    setEventTypes(ev.types ?? []);
    setStats(sts.stats);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<{ ok: true; authenticated: boolean }>("/api/admin/session")
      .then((res) => {
        if (cancelled) return;
        if (res.authenticated) {
          setAuth("authed");
          void loadAll();
        } else {
          setAuth("login");
        }
      })
      .catch(() => {
        if (!cancelled) setAuth("login");
      });
    return () => {
      cancelled = true;
    };
  }, [loadAll]);

  async function onLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError("");
    setLoginBusy(true);
    try {
      await api<{ ok: true }>("/api/admin/login", {
        method: "POST",
        body: { password },
      });
      setPassword("");
      setAuth("authed");
      await loadAll();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Gagal masuk.");
    } finally {
      setLoginBusy(false);
    }
  }

  async function onLogout() {
    try {
      await api("/api/admin/logout", { method: "POST" });
    } catch {
      // sesi sudah tidak aktif
    }
    setAuth("login");
  }

  const filtered = useMemo(() => {
    if (!licenses) return [];
    const needle = q.trim().toLowerCase();
    return licenses.filter((l) => {
      if (statusFilter && l.status !== statusFilter) return false;
      if (planFilter && l.plan !== planFilter) return false;
      if (domainFilter && l.domain !== domainFilter) return false;
      if (!needle) return true;
      return [l.code, l.ip, l.clientName, l.fqdn, l.nsFqdn, l.notes].some((v) =>
        v.toLowerCase().includes(needle),
      );
    });
  }, [licenses, q, statusFilter, planFilter, domainFilter]);

  const counts = useMemo(() => {
    const list = licenses ?? [];
    return {
      total: stats?.total ?? list.length,
      active: stats?.active ?? list.filter((l) => l.status === "active").length,
      waiting:
        stats?.issued ?? list.filter((l) => l.status === "issued").length,
      revoked:
        stats?.revoked ?? list.filter((l) => l.status === "revoked").length,
      dnsComplete:
        stats?.dnsComplete ?? list.filter((l) => l.dnsAId && l.dnsNsId).length,
      free: stats?.free ?? list.filter((l) => l.plan === "free").length,
      vip: stats?.vip ?? list.filter((l) => l.plan === "vip").length,
      pendingPayment:
        stats?.pendingPayment ??
        list.filter((l) => l.plan === "vip" && !l.paid).length,
      expired: stats?.expired ?? list.filter((l) => l.expired).length,
      lifetime: stats?.lifetime ?? list.filter((l) => l.lifetime).length,
    };
  }, [licenses, stats]);

  function openCreate() {
    setForm({
      ...EMPTY_FORM,
      domain: domains?.[0]?.name ?? "",
      method: domains && domains.length > 0 ? "managed" : "custom",
    });
    setFormError(null);
    setModal({ mode: "create" });
  }

  function openEdit(license: LicenseInfo) {
    setForm({
      ip: license.ip,
      clientName: license.clientName,
      plan: license.plan,
      method: license.subdomainMode,
      domain: license.domain,
      subdomain: subOnly(license.fqdn, license.domain),
      fqdn: license.fqdn,
      nsFqdn: license.nsFqdn,
      notes: license.notes,
      status: license.status,
      skipDnsCheck: false,
      expiryKind: license.lifetime ? "lifetime" : "duration",
      expiryValue: String(license.expiryValue ?? 30),
      expiryUnit: license.expiryUnit ?? "days",
      paid: license.paid,
      paidAmount: String(license.paidAmount ?? 0),
    });
    setFormError(null);
    setModal({ mode: "edit", license });
  }

  async function onSaveLicense(e: React.FormEvent) {
    e.preventDefault();
    if (!modal) return;
    setSaving(true);
    setFormError(null);
    const target =
      form.method === "custom"
        ? { fqdn: form.fqdn.trim(), nsFqdn: form.nsFqdn.trim() }
        : { domain: form.domain, subdomain: form.subdomain.trim() };
    try {
      if (modal.mode === "create") {
        await api("/api/admin/licenses", {
          method: "POST",
          body: {
            ip: form.ip.trim(),
            clientName: sanitizeClientName(form.clientName),
            plan: form.plan,
            method: form.method,
            notes: form.notes,
            skipDnsCheck: form.skipDnsCheck,
            paid: form.paid,
            paidAmount: Number(form.paidAmount) || 0,
            expiry: expiryPayload(form),
            ...target,
          },
        });
        show("Lisensi berhasil dibuat.");
      } else {
        const lic = modal.license;
        const expiryChanged = lic.lifetime
          ? form.expiryKind !== "lifetime"
          : form.expiryKind !== "duration" ||
            String(lic.expiryValue ?? 30) !== form.expiryValue ||
            (lic.expiryUnit ?? "days") !== form.expiryUnit;
        await api(`/api/admin/licenses/${lic.id}`, {
          method: "PUT",
          body: {
            ip: form.ip.trim(),
            clientName: sanitizeClientName(form.clientName),
            plan: form.plan,
            method: form.method,
            notes: form.notes,
            status: form.status,
            paid: form.paid,
            paidAmount: Number(form.paidAmount) || 0,
            ...(expiryChanged ? { expiry: expiryPayload(form) } : {}),
            ...target,
          },
        });
        show("Lisensi berhasil diperbarui.");
      }
      setModal(null);
      await reloadLicenses();
    } catch (err) {
      if (!handleAuthError(err)) {
        setFormError({
          message: err instanceof Error ? err.message : "Gagal menyimpan.",
          field: err instanceof ApiRequestError ? err.field : undefined,
        });
      }
    } finally {
      setSaving(false);
    }
  }

  async function onApprovePayment(license: LicenseInfo) {
    await licenseAction(
      license.id,
      () =>
        api(`/api/admin/licenses/${license.id}/approve`, {
          method: "POST",
          body: { paidAmount: Number(license.paidAmount) || 0 },
        }),
      "Pembayaran VIP diverifikasi dan masa aktif diaktifkan.",
    );
  }

  function openExtend(license: LicenseInfo) {
    setExtendForm({
      kind: license.lifetime ? "lifetime" : "duration",
      value: String(license.expiryValue ?? 30),
      unit: license.expiryUnit ?? "days",
    });
    setExtendTarget(license);
  }

  async function onExtend(e: React.FormEvent) {
    e.preventDefault();
    if (!extendTarget) return;
    setExtendSaving(true);
    const lic = extendTarget;
    const expiry: ExpiryInput =
      extendForm.kind === "lifetime"
        ? { kind: "lifetime" }
        : {
            kind: "duration",
            value: Number(extendForm.value) || 0,
            unit: extendForm.unit,
          };
    try {
      await api(`/api/admin/licenses/${lic.id}/extend`, {
        method: "POST",
        body: { expiry },
      });
      setExtendTarget(null);
      show("Masa aktif lisensi diperpanjang.");
      await reloadLicenses();
    } catch (err) {
      if (!handleAuthError(err))
        show(
          err instanceof Error ? err.message : "Gagal memperpanjang.",
          "error",
        );
    } finally {
      setExtendSaving(false);
    }
  }

  async function licenseAction(
    id: number,
    action: () => Promise<unknown>,
    successMessage: string,
  ) {
    setBusyId(id);
    try {
      await action();
      show(successMessage);
      await reloadLicenses();
    } catch (err) {
      if (!handleAuthError(err))
        show(err instanceof Error ? err.message : "Aksi gagal.", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function onDeleteLicense(withDns: boolean) {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    await licenseAction(
      target.id,
      () =>
        api(`/api/admin/licenses/${target.id}${withDns ? "?dns=1" : ""}`, {
          method: "DELETE",
        }),
      withDns ? "Lisensi dan record DNS dihapus." : "Lisensi dihapus.",
    );
  }

  async function onAddDomain(e: React.FormEvent) {
    e.preventDefault();
    setDomainError("");
    try {
      await api("/api/admin/domains", {
        method: "POST",
        body: { name: newDomain.trim() },
      });
      setNewDomain("");
      show("Domain ditambahkan.");
      const dom = await api<{ ok: true; domains: DomainInfo[] }>(
        "/api/admin/domains",
      );
      setDomains(dom.domains);
    } catch (err) {
      if (!handleAuthError(err))
        setDomainError(
          err instanceof Error ? err.message : "Gagal menambah domain.",
        );
    }
  }

  async function domainAction(
    id: number,
    action: () => Promise<unknown>,
    successMessage: string,
  ) {
    setBusyId(id);
    try {
      await action();
      show(successMessage);
      const dom = await api<{ ok: true; domains: DomainInfo[] }>(
        "/api/admin/domains",
      );
      setDomains(dom.domains);
    } catch (err) {
      if (!handleAuthError(err))
        show(err instanceof Error ? err.message : "Aksi gagal.", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function onSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api<{ ok: true; settings: AdminSettings }>(
        "/api/admin/settings",
        {
          method: "PUT",
          body: siteForm,
        },
      );
      setSettings(res.settings);
      show("Pengaturan disimpan.");
    } catch (err) {
      if (!handleAuthError(err))
        show(
          err instanceof Error ? err.message : "Gagal menyimpan pengaturan.",
          "error",
        );
    } finally {
      setSaving(false);
    }
  }

  async function onChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPassError("");
    if (passForm.next !== passForm.confirm) {
      setPassError("Konfirmasi password tidak sama.");
      return;
    }
    setSaving(true);
    try {
      await api("/api/admin/password", {
        method: "POST",
        body: { current: passForm.current, next: passForm.next },
      });
      setPassForm({ current: "", next: "", confirm: "" });
      show("Password admin diganti.");
    } catch (err) {
      if (!handleAuthError(err))
        setPassError(
          err instanceof Error ? err.message : "Gagal mengganti password.",
        );
    } finally {
      setSaving(false);
    }
  }

  async function openDetail(license: LicenseInfo) {
    setDetailBusy(true);
    try {
      const res = await api<{ ok: true; license: LicenseDetail }>(
        `/api/admin/licenses/${license.id}`,
      );
      setDetail(res.license);
    } catch (err) {
      if (!handleAuthError(err))
        show(
          err instanceof Error ? err.message : "Gagal memuat detail.",
          "error",
        );
    } finally {
      setDetailBusy(false);
    }
  }

  async function onSyncAll() {
    if (
      !window.confirm(
        "Sinkronkan DNS semua lisensi yang belum dicabut ke Cloudflare?",
      )
    )
      return;
    setSyncAllBusy(true);
    try {
      const res = await api<{
        ok: true;
        synced: number;
        failed: number;
        total: number;
      }>("/api/admin/licenses/sync-all", { method: "POST" });
      show(
        `Sinkron DNS selesai: ${res.synced} berhasil, ${res.failed} gagal dari ${res.total} lisensi.`,
      );
      await reloadLicenses();
    } catch (err) {
      if (!handleAuthError(err))
        show(
          err instanceof Error ? err.message : "Sinkron DNS gagal.",
          "error",
        );
    } finally {
      setSyncAllBusy(false);
    }
  }

  async function onTestCloudflare() {
    setCfTest({ busy: true, ok: false, message: "Menghubungi Cloudflare…" });
    try {
      const res = await api<{
        ok: true;
        simulate: boolean;
        message?: string;
        zones?: { name: string; zoneId: string }[];
      }>("/api/admin/cloudflare/test", { method: "POST" });
      if (res.simulate) {
        setCfTest({
          busy: false,
          ok: true,
          message: res.message ?? "Mode simulasi aktif.",
        });
      } else {
        const zones = res.zones ?? [];
        setCfTest({
          busy: false,
          ok: true,
          message: `Terhubung. ${zones.length} zona ditemukan: ${zones.map((z) => z.name).join(", ") || "—"}`,
        });
      }
    } catch (err) {
      if (!handleAuthError(err)) {
        setCfTest({
          busy: false,
          ok: false,
          message: err instanceof Error ? err.message : "Tes koneksi gagal.",
        });
      }
    }
  }

  function exportHref(): string {
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    if (statusFilter) params.set("status", statusFilter);
    if (domainFilter) params.set("domain", domainFilter);
    const query = params.toString();
    return `/api/admin/licenses/export${query ? `?${query}` : ""}`;
  }

  const modalOpen = Boolean(modal || detail || deleteTarget || extendTarget);

  useEffect(() => {
    document.body.classList.toggle("has-modal", modalOpen);
    return () => {
      document.body.classList.remove("has-modal");
    };
  }, [modalOpen]);

  if (auth === "checking") {
    return (
      <div className="shell admin-shell">
        <div className="topbar">
          <Brand title={initialSettings.siteTitle} tag="admin panel" />
        </div>
        <div className="skeleton-row" style={{ height: 180 }} />
      </div>
    );
  }

  if (auth === "login") {
    return (
      <div className="login-wrap">
        <div className="card login-card">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              marginBottom: 16,
            }}
          >
            <span className="brand__mark" aria-hidden="true">
              <IconLock width={20} height={20} />
            </span>
            <div>
              <h1 className="card__title">Admin Panel</h1>
              <p className="card__sub">Khusus pemilik layanan.</p>
            </div>
          </div>
          <form className="form" onSubmit={onLogin}>
            {loginError ? (
              <div className="alert alert--error" role="alert">
                {loginError}
              </div>
            ) : null}
            <div className="field">
              <label className="field__label" htmlFor="admin-password">
                Password admin
              </label>
              <input
                id="admin-password"
                type="password"
                className="control"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={loginBusy}
                autoFocus
                required
              />
            </div>
            <button
              type="submit"
              className="btn btn--primary btn--block"
              disabled={loginBusy || !password}
            >
              {loginBusy ? "Masuk…" : "Masuk"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const domainNames = (domains ?? []).map((d) => d.name);
  const formDomain = domains?.some((d) => d.name === form.domain)
    ? form.domain
    : (domainNames[0] ?? "");
  const customFqdn = form.fqdn.trim().toLowerCase();
  const previewFqdn =
    form.method === "custom"
      ? customFqdn
      : form.subdomain.trim()
        ? `${form.subdomain.trim().toLowerCase()}.${formDomain}`
        : `sub.${formDomain}`;
  const previewNs =
    form.method === "custom"
      ? form.nsFqdn.trim().toLowerCase() ||
        (customFqdn ? `ns-${customFqdn}` : "")
      : `ns-${previewFqdn}`;

  return (
    <div className="shell admin-shell">
      <header className="topbar">
        <Brand
          title={settings?.siteTitle ?? initialSettings.siteTitle}
          tag="admin panel"
        />
        <div className="contacts">
          {settings?.simulate ? (
            <span className="badge badge--warn">mode simulasi</span>
          ) : null}
          {settings?.cloudflareConfigured ? (
            <span className="badge badge--ok">Cloudflare siap</span>
          ) : (
            <span className="badge badge--muted">Cloudflare belum diatur</span>
          )}
          <button type="button" className="btn btn--sm" onClick={onLogout}>
            <IconLogout width={16} height={16} />
            Keluar
          </button>
        </div>
      </header>

      <main>
        <h1 className="sr-only">
          Panel admin {settings?.siteTitle ?? initialSettings.siteTitle}
        </h1>
        <div className="tabs" role="tablist" aria-label="Menu admin">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "overview"}
            className="tab"
            onClick={() => setTab("overview")}
          >
            <IconActivity width={16} height={16} /> Ringkasan
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "licenses"}
            className="tab"
            onClick={() => setTab("licenses")}
          >
            <IconShield width={16} height={16} /> Lisensi
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "domains"}
            className="tab"
            onClick={() => setTab("domains")}
          >
            <IconGlobe width={16} height={16} /> Domain
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "settings"}
            className="tab"
            onClick={() => setTab("settings")}
          >
            <IconSettings width={16} height={16} /> Pengaturan
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "events"}
            className="tab"
            onClick={() => {
              setTab("events");
              api<{ ok: true; events: EventInfo[] }>(
                "/api/admin/events?limit=150",
              )
                .then((res) => setEvents(res.events))
                .catch(handleAuthError);
            }}
          >
            <IconActivity width={16} height={16} /> Log
          </button>
        </div>

        {tab === "overview" ? (
          <>
            <div className="stats">
              <div className="stat">
                <div className="stat__value">{counts.total}</div>
                <div className="stat__label">Total lisensi</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.active}</div>
                <div className="stat__label">Aktif (DNS dibuat)</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.waiting}</div>
                <div className="stat__label">Menunggu setup</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.revoked}</div>
                <div className="stat__label">Dicabut</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.dnsComplete}</div>
                <div className="stat__label">DNS lengkap</div>
              </div>
              <div className="stat">
                <div className="stat__value">{stats?.licenses7d ?? 0}</div>
                <div className="stat__label">Lisensi 7 hari</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.vip}</div>
                <div className="stat__label">Paket VIP</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.free}</div>
                <div className="stat__label">Paket gratis</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.pendingPayment}</div>
                <div className="stat__label">VIP belum bayar</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.expired}</div>
                <div className="stat__label">Kedaluwarsa</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.lifetime}</div>
                <div className="stat__label">Lifetime</div>
              </div>
            </div>

            <div className="grid-2">
              <div className="card">
                <div className="card__head">
                  <div>
                    <h2 className="card__title">Lisensi per domain</h2>
                    <p className="card__sub">
                      Jumlah lisensi dan yang sudah aktif di tiap domain.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => setTab("domains")}
                  >
                    Kelola domain
                  </button>
                </div>
                <div className="data-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Domain</th>
                        <th>Status</th>
                        <th>Lisensi</th>
                        <th>Aktif</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(stats?.byDomain ?? []).map((d) => (
                        <tr key={d.name}>
                          <td className="mono">{d.name}</td>
                          <td>
                            {d.active ? (
                              <span className="badge badge--ok">aktif</span>
                            ) : (
                              <span className="badge badge--muted">
                                nonaktif
                              </span>
                            )}
                          </td>
                          <td className="num">{d.total}</td>
                          <td className="num">{d.activeTotal}</td>
                        </tr>
                      ))}
                      {(stats?.byDomain ?? []).length === 0 ? (
                        <tr>
                          <td colSpan={4} className="empty">
                            Belum ada domain terdaftar.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card">
                <div className="card__head">
                  <div>
                    <h2 className="card__title">Koneksi Cloudflare</h2>
                    <p className="card__sub">
                      Token DNS disimpan sebagai secret Worker, bukan di
                      browser.
                    </p>
                  </div>
                  {settings?.cloudflareConfigured ? (
                    <span className="badge badge--ok">Cloudflare siap</span>
                  ) : (
                    <span className="badge badge--muted">
                      Cloudflare belum diatur
                    </span>
                  )}
                </div>
                <p className="card__sub">
                  {settings?.simulate
                    ? "Server berjalan dalam mode simulasi lokal (dev), DNS tidak dihubungi."
                    : "Gunakan tes ini untuk memastikan token Cloudflare masih bisa membaca zona semua domain."}
                </p>
                <div className="row-actions" style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void onTestCloudflare()}
                    disabled={cfTest?.busy}
                  >
                    <IconRefresh width={16} height={16} />
                    {cfTest?.busy ? "Menguji…" : "Tes koneksi Cloudflare"}
                  </button>
                </div>
                {cfTest && !cfTest.busy ? (
                  <div
                    className={`alert ${cfTest.ok ? "alert--info" : "alert--error"}`}
                    role="status"
                    style={{ marginTop: 12 }}
                  >
                    {cfTest.message}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="card">
              <div className="card__head">
                <div>
                  <h2 className="card__title">Aktivitas terbaru</h2>
                  <p className="card__sub">
                    8 kejadian terakhir dari seluruh lisensi.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => setTab("events")}
                >
                  Lihat semua log
                </button>
              </div>
              {(stats?.recentEvents ?? []).length === 0 ? (
                <p className="card__sub">Belum ada aktivitas.</p>
              ) : (
                <ul className="event-list">
                  {(stats?.recentEvents ?? []).map((ev) => (
                    <li key={ev.id}>
                      <div>
                        <span className="badge badge--muted">{ev.type}</span>{" "}
                        {ev.message}
                      </div>
                      <span className="event-list__time">
                        {formatDate(ev.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : null}

        {tab === "licenses" ? (
          <>
            <div className="stats">
              <div className="stat">
                <div className="stat__value">{counts.total}</div>
                <div className="stat__label">Total lisensi</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.active}</div>
                <div className="stat__label">Aktif (DNS dibuat)</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.waiting}</div>
                <div className="stat__label">Menunggu setup</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.vip}</div>
                <div className="stat__label">Paket VIP</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.pendingPayment}</div>
                <div className="stat__label">Belum bayar</div>
              </div>
              <div className="stat">
                <div className="stat__value">{counts.expired}</div>
                <div className="stat__label">Kedaluwarsa</div>
              </div>
            </div>

            <div className="card card--flush">
              <div className="toolbar">
                <div className="toolbar__group">
                  <div className="search">
                    <IconSearch width={16} height={16} />
                    <input
                      className="control"
                      placeholder="Cari kode, klien, IP, subdomain…"
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      aria-label="Cari lisensi"
                    />
                  </div>
                  <select
                    className="control"
                    style={{ width: "auto", minWidth: 130 }}
                    value={planFilter}
                    onChange={(e) => setPlanFilter(e.target.value)}
                    aria-label="Filter paket"
                  >
                    <option value="">Semua paket</option>
                    <option value="free">Gratis</option>
                    <option value="vip">VIP</option>
                  </select>
                  <select
                    className="control"
                    style={{ width: "auto", minWidth: 150 }}
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    aria-label="Filter status"
                  >
                    <option value="">Semua status</option>
                    <option value="issued">Menunggu</option>
                    <option value="active">Aktif</option>
                    <option value="revoked">Dicabut</option>
                  </select>
                  <select
                    className="control"
                    style={{ width: "auto", minWidth: 150 }}
                    value={domainFilter}
                    onChange={(e) => setDomainFilter(e.target.value)}
                    aria-label="Filter domain"
                  >
                    <option value="">Semua domain</option>
                    {(domains ?? []).map((d) => (
                      <option key={d.id} value={d.name}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="toolbar__group" style={{ flex: "0 0 auto" }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void onSyncAll()}
                    disabled={syncAllBusy}
                  >
                    <IconRefresh width={16} height={16} />
                    {syncAllBusy ? "Menyinkronkan…" : "Sinkron DNS semua"}
                  </button>
                  <a className="btn" href={exportHref()} download>
                    Export CSV
                  </a>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={openCreate}
                  >
                    <IconPlus width={16} height={16} /> Tambah Lisensi
                  </button>
                </div>
              </div>

              {licenses === null ? (
                <div style={{ padding: 16, display: "grid", gap: 8 }}>
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                </div>
              ) : filtered.length === 0 ? (
                <div className="empty">
                  <strong>Belum ada lisensi yang cocok</strong>
                  <span>Ubah pencarian/filter, atau tambah lisensi baru.</span>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Kode</th>
                        <th>Klien &amp; IP</th>
                        <th>Paket</th>
                        <th>Masa aktif</th>
                        <th>Subdomain &amp; NS SlowDNS</th>
                        <th>Status</th>
                        <th>DNS</th>
                        <th style={{ textAlign: "right" }}>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((l) => (
                        <tr key={l.id}>
                          <td data-label="Kode">
                            <span className="cell-code">{l.code}</span>
                            <span style={{ marginLeft: 8 }}>
                              <CopyButton value={l.code} label="Salin" />
                            </span>
                          </td>
                          <td data-label="Klien">
                            <span className="mono">{l.clientName || "—"}</span>
                            <span className="cell-sub mono">{l.ip}</span>
                            {l.notes ? (
                              <span className="cell-sub">{l.notes}</span>
                            ) : null}
                          </td>
                          <td data-label="Paket">
                            <PlanBadge lic={l} />
                          </td>
                          <td data-label="Masa aktif">
                            <ExpiryCell lic={l} />
                          </td>
                          <td data-label="Subdomain">
                            <span className="mono">{l.fqdn}</span>
                            <span className="cell-sub mono">{l.nsFqdn}</span>
                            <span className="cell-sub">
                              {l.subdomainMode === "custom"
                                ? "subdomain sendiri"
                                : "domain admin"}
                            </span>
                          </td>
                          <td data-label="Status">{statusBadge(l.status)}</td>
                          <td data-label="DNS">
                            {l.subdomainMode === "custom" ? (
                              <span className="badge badge--muted">manual</span>
                            ) : l.dnsAId && l.dnsNsId ? (
                              <span className="badge badge--ok">lengkap</span>
                            ) : (
                              <span className="badge badge--muted">belum</span>
                            )}
                          </td>
                          <td data-label="Aksi" className="row-actions">
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={detailBusy}
                              onClick={() => void openDetail(l)}
                            >
                              <IconActivity width={14} height={14} /> Detail
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              onClick={() => openEdit(l)}
                            >
                              <IconEdit width={14} height={14} /> Edit
                            </button>
                            {l.plan === "vip" && !l.paid ? (
                              <button
                                type="button"
                                className="btn btn--sm btn--primary"
                                disabled={busyId === l.id}
                                onClick={() => void onApprovePayment(l)}
                              >
                                Verifikasi bayar
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="btn btn--sm"
                              onClick={() => openExtend(l)}
                            >
                              Perpanjang
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={
                                busyId === l.id ||
                                l.status === "revoked" ||
                                l.subdomainMode === "custom" ||
                                (l.plan === "vip" && !l.paid)
                              }
                              onClick={() =>
                                licenseAction(
                                  l.id,
                                  () =>
                                    api(`/api/admin/licenses/${l.id}/sync`, {
                                      method: "POST",
                                    }),
                                  "DNS disinkronkan.",
                                )
                              }
                            >
                              <IconRefresh width={14} height={14} /> Sync DNS
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={busyId === l.id}
                              onClick={() =>
                                licenseAction(
                                  l.id,
                                  () =>
                                    api(
                                      `/api/admin/licenses/${l.id}/regenerate`,
                                      { method: "POST" },
                                    ),
                                  "Kode lisensi diganti.",
                                )
                              }
                            >
                              Kode baru
                            </button>
                            {l.status === "revoked" ? (
                              <button
                                type="button"
                                className="btn btn--sm"
                                disabled={busyId === l.id}
                                onClick={() =>
                                  licenseAction(
                                    l.id,
                                    () =>
                                      api(
                                        `/api/admin/licenses/${l.id}/status`,
                                        {
                                          method: "POST",
                                          body: {
                                            status: l.dnsAId
                                              ? "active"
                                              : "issued",
                                          },
                                        },
                                      ),
                                    "Lisensi diaktifkan kembali.",
                                  )
                                }
                              >
                                Aktifkan
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn--sm"
                                disabled={busyId === l.id}
                                onClick={() =>
                                  licenseAction(
                                    l.id,
                                    () =>
                                      api(
                                        `/api/admin/licenses/${l.id}/status`,
                                        {
                                          method: "POST",
                                          body: { status: "revoked" },
                                        },
                                      ),
                                    "Lisensi dicabut.",
                                  )
                                }
                              >
                                Cabut
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn--sm btn--danger"
                              onClick={() => setDeleteTarget(l)}
                            >
                              <IconTrash width={14} height={14} /> Hapus
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : null}

        {tab === "domains" ? (
          <div style={{ display: "grid", gap: 24 }}>
            <div className="card">
              <div className="card__head">
                <div>
                  <h2 className="card__title">Tambah domain</h2>
                  <p className="card__sub">
                    Domain harus sudah aktif (zona) di akun Cloudflare yang
                    sama.
                  </p>
                </div>
              </div>
              <form className="lookup__row" onSubmit={onAddDomain}>
                <input
                  className="control mono"
                  placeholder="contoh.id"
                  value={newDomain}
                  onChange={(e) => setNewDomain(e.target.value.toLowerCase())}
                  aria-label="Nama domain baru"
                  disabled={saving}
                />
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={!newDomain.trim()}
                >
                  <IconPlus width={16} height={16} /> Tambah
                </button>
              </form>
              {domainError ? (
                <div
                  className="alert alert--error"
                  role="alert"
                  style={{ marginTop: 12 }}
                >
                  {domainError}
                </div>
              ) : null}
            </div>

            <div className="card card--flush">
              <div className="toolbar">
                <div className="card__head" style={{ margin: 0 }}>
                  <div>
                    <h2 className="card__title">Daftar domain</h2>
                    <p className="card__sub">
                      Hanya domain aktif yang muncul di form user.
                    </p>
                  </div>
                </div>
              </div>
              {domains === null ? (
                <div style={{ padding: 16 }}>
                  <div className="skeleton-row" />
                </div>
              ) : domains.length === 0 ? (
                <div className="empty">
                  <strong>Belum ada domain</strong>
                  <span>Tambahkan minimal satu domain di atas.</span>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Domain</th>
                        <th>Zone ID Cloudflare</th>
                        <th>Lisensi</th>
                        <th>Status</th>
                        <th style={{ textAlign: "right" }}>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {domains.map((d) => (
                        <tr key={d.id}>
                          <td data-label="Domain" className="mono">
                            {d.name}
                          </td>
                          <td data-label="Zone ID" className="mono">
                            <span className="cell-sub">{d.zoneId ?? "—"}</span>
                          </td>
                          <td data-label="Lisensi" className="num">
                            {d.licenseCount ?? 0}
                            <span className="cell-sub">
                              {" "}
                              · {d.activeLicenseCount ?? 0} aktif
                            </span>
                          </td>
                          <td data-label="Status">
                            {d.active ? (
                              <span className="badge badge--ok">aktif</span>
                            ) : (
                              <span className="badge badge--muted">
                                nonaktif
                              </span>
                            )}
                          </td>
                          <td data-label="Aksi" className="row-actions">
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={busyId === d.id}
                              onClick={() =>
                                domainAction(
                                  d.id,
                                  () =>
                                    api(`/api/admin/domains/${d.id}`, {
                                      method: "PUT",
                                      body: { active: !d.active },
                                    }),
                                  d.active
                                    ? "Domain dinonaktifkan."
                                    : "Domain diaktifkan.",
                                )
                              }
                            >
                              {d.active ? "Nonaktifkan" : "Aktifkan"}
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm"
                              disabled={busyId === d.id}
                              onClick={() =>
                                domainAction(
                                  d.id,
                                  () =>
                                    api(`/api/admin/domains/${d.id}/resync`, {
                                      method: "POST",
                                    }),
                                  "Zone ID diperbarui.",
                                )
                              }
                            >
                              <IconRefresh width={14} height={14} /> Resync
                            </button>
                            <button
                              type="button"
                              className="btn btn--sm btn--danger"
                              disabled={busyId === d.id}
                              onClick={() =>
                                domainAction(
                                  d.id,
                                  () =>
                                    api(`/api/admin/domains/${d.id}`, {
                                      method: "DELETE",
                                    }),
                                  "Domain dihapus.",
                                )
                              }
                            >
                              <IconTrash width={14} height={14} /> Hapus
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {tab === "settings" ? (
          <div style={{ display: "grid", gap: 24 }}>
            <div className="card">
              <div className="card__head">
                <div>
                  <h2 className="card__title">Pengaturan situs</h2>
                  <p className="card__sub">Tampil di halaman web user.</p>
                </div>
              </div>
              <form className="form" onSubmit={onSaveSettings}>
                <div className="field">
                  <label className="field__label" htmlFor="s-title">
                    Judul situs
                  </label>
                  <input
                    id="s-title"
                    className="control"
                    maxLength={80}
                    value={siteForm.siteTitle}
                    onChange={(e) =>
                      setSiteForm({ ...siteForm, siteTitle: e.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-desc">
                    Deskripsi
                  </label>
                  <textarea
                    id="s-desc"
                    className="control"
                    maxLength={400}
                    value={siteForm.siteDescription}
                    onChange={(e) =>
                      setSiteForm({
                        ...siteForm,
                        siteDescription: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-announce">
                    Pengumuman
                  </label>
                  <textarea
                    id="s-announce"
                    className="control"
                    maxLength={300}
                    placeholder="Contoh: Maintenance Cloudflare Minggu 22.00–23.00 WIB."
                    value={siteForm.announcement}
                    onChange={(e) =>
                      setSiteForm({ ...siteForm, announcement: e.target.value })
                    }
                  />
                  <span className="field__hint">
                    Tampil sebagai banner di atas halaman web user. Kosongkan
                    untuk menyembunyikan.
                  </span>
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-wa">
                    Kontak WhatsApp
                  </label>
                  <input
                    id="s-wa"
                    className="control mono"
                    placeholder="6281234567890"
                    value={siteForm.contactWhatsapp}
                    onChange={(e) =>
                      setSiteForm({
                        ...siteForm,
                        contactWhatsapp: e.target.value,
                      })
                    }
                  />
                  <span className="field__hint">
                    Angka saja atau format 62…; ditampilkan sebagai tombol
                    WhatsApp.
                  </span>
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-tg">
                    Kontak Telegram
                  </label>
                  <input
                    id="s-tg"
                    className="control mono"
                    placeholder="@username"
                    value={siteForm.contactTelegram}
                    onChange={(e) =>
                      setSiteForm({
                        ...siteForm,
                        contactTelegram: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="s-note">
                    Catatan footer
                  </label>
                  <input
                    id="s-note"
                    className="control"
                    maxLength={300}
                    value={siteForm.contactNote}
                    onChange={(e) =>
                      setSiteForm({ ...siteForm, contactNote: e.target.value })
                    }
                  />
                </div>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={siteForm.registrationOpen}
                    onChange={(e) =>
                      setSiteForm({
                        ...siteForm,
                        registrationOpen: e.target.checked,
                      })
                    }
                  />
                  Pendaftaran lisensi dibuka di web user
                </label>
                <div>
                  <button
                    type="submit"
                    className="btn btn--primary"
                    disabled={saving}
                  >
                    {saving ? "Menyimpan…" : "Simpan pengaturan"}
                  </button>
                </div>
              </form>
            </div>

            <div className="card">
              <div className="card__head">
                <div>
                  <h2 className="card__title">Ganti password admin</h2>
                  <p className="card__sub">
                    Minimal 8 karakter. Password tidak disimpan di repo atau
                    README.
                  </p>
                </div>
              </div>
              <form className="form" onSubmit={onChangePassword}>
                {passError ? (
                  <div className="alert alert--error" role="alert">
                    {passError}
                  </div>
                ) : null}
                <div className="field">
                  <label className="field__label" htmlFor="p-cur">
                    Password saat ini
                  </label>
                  <input
                    id="p-cur"
                    type="password"
                    className="control"
                    autoComplete="current-password"
                    value={passForm.current}
                    onChange={(e) =>
                      setPassForm({ ...passForm, current: e.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="p-new">
                    Password baru
                  </label>
                  <input
                    id="p-new"
                    type="password"
                    className="control"
                    autoComplete="new-password"
                    value={passForm.next}
                    onChange={(e) =>
                      setPassForm({ ...passForm, next: e.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="p-confirm">
                    Ulangi password baru
                  </label>
                  <input
                    id="p-confirm"
                    type="password"
                    className="control"
                    autoComplete="new-password"
                    value={passForm.confirm}
                    onChange={(e) =>
                      setPassForm({ ...passForm, confirm: e.target.value })
                    }
                  />
                </div>
                <div>
                  <button
                    type="submit"
                    className="btn btn--primary"
                    disabled={saving || !passForm.current || !passForm.next}
                  >
                    Ganti password
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : null}

        {tab === "events" ? (
          <div className="card card--flush">
            <div className="toolbar">
              <div>
                <h2 className="card__title">Log aktivitas</h2>
                <p className="card__sub">
                  {eventLimit} kejadian terakhir
                  {eventType ? ` · tipe ${eventType}` : ""}.
                </p>
              </div>
              <div className="toolbar__group" style={{ flex: "0 0 auto" }}>
                <select
                  className="control"
                  style={{ width: "auto", minWidth: 160 }}
                  value={eventType}
                  onChange={(e) => {
                    setEventType(e.target.value);
                    void loadEvents(e.target.value, eventLimit).catch(
                      (err: unknown) => {
                        if (!handleAuthError(err))
                          show("Gagal memuat log.", "error");
                      },
                    );
                  }}
                  aria-label="Filter tipe log"
                >
                  <option value="">Semua tipe</option>
                  {eventTypes.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <select
                  className="control"
                  style={{ width: "auto", minWidth: 96 }}
                  value={eventLimit}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setEventLimit(next);
                    void loadEvents(eventType, next).catch((err: unknown) => {
                      if (!handleAuthError(err))
                        show("Gagal memuat log.", "error");
                    });
                  }}
                  aria-label="Jumlah log"
                >
                  <option value={50}>50 baris</option>
                  <option value={150}>150 baris</option>
                  <option value={300}>300 baris</option>
                </select>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() =>
                    void loadEvents().catch((err: unknown) => {
                      if (!handleAuthError(err))
                        show("Gagal memuat log.", "error");
                    })
                  }
                >
                  <IconRefresh width={14} height={14} /> Muat ulang
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--danger"
                  onClick={() => {
                    if (!window.confirm("Bersihkan semua log?")) return;
                    api("/api/admin/events", { method: "DELETE" })
                      .then(() => {
                        setEvents([]);
                        show("Log dibersihkan.");
                      })
                      .catch((err: unknown) => {
                        if (!handleAuthError(err))
                          show("Gagal membersihkan log.", "error");
                      });
                  }}
                >
                  <IconTrash width={14} height={14} /> Bersihkan
                </button>
              </div>
            </div>
            {events === null ? (
              <div style={{ padding: 16 }}>
                <div className="skeleton-row" />
              </div>
            ) : events.length === 0 ? (
              <div className="empty">
                <strong>Belum ada aktivitas</strong>
              </div>
            ) : (
              <ul className="event-list">
                {events.map((ev) => (
                  <li key={ev.id}>
                    <div className="event-list__meta">
                      <span className="badge badge--muted">{ev.type}</span>
                      <span className="event-list__time">
                        {formatDate(ev.createdAt)}
                      </span>
                    </div>
                    <span>{ev.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </main>

      {modal ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Form lisensi"
        >
          <div className="modal">
            <div className="modal__head">
              <h2 className="card__title">
                {modal.mode === "create"
                  ? "Tambah lisensi"
                  : `Edit lisensi ${modal.license.code}`}
              </h2>
              <button
                type="button"
                className="btn btn--icon btn--ghost"
                onClick={() => setModal(null)}
                aria-label="Tutup"
              >
                <IconX width={18} height={18} />
              </button>
            </div>
            <form className="form" onSubmit={onSaveLicense} noValidate>
              {formError ? (
                <div className="alert alert--error" role="alert">
                  {formError.message}
                </div>
              ) : null}
              <div className="field">
                <label className="field__label" htmlFor="f-client">
                  Nama klien
                </label>
                <input
                  id="f-client"
                  className="control mono"
                  value={form.clientName}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      clientName: sanitizeClientName(e.target.value),
                    })
                  }
                  maxLength={32}
                  placeholder="dendikusnandi"
                  aria-invalid={
                    formError?.field === "clientName" ? "true" : undefined
                  }
                />
                <span className="field__hint">
                  Huruf kecil dan angka saja, tanpa spasi. Kosongkan untuk
                  memakai subdomain.
                </span>
                {formError?.field === "clientName" ? (
                  <span className="field__error">{formError.message}</span>
                ) : null}
              </div>
              <div className="field">
                <label className="field__label" htmlFor="f-ip">
                  IP VPS
                </label>
                <input
                  id="f-ip"
                  className="control mono"
                  inputMode="decimal"
                  value={form.ip}
                  onChange={(e) => setForm({ ...form, ip: e.target.value })}
                  aria-invalid={formError?.field === "ip" ? "true" : undefined}
                  required
                />
                {formError?.field === "ip" ? (
                  <span className="field__error">{formError.message}</span>
                ) : null}
              </div>
              <div className="row-2">
                <div className="field">
                  <label className="field__label" htmlFor="f-plan">
                    Paket
                  </label>
                  <select
                    id="f-plan"
                    className="control"
                    value={form.plan}
                    onChange={(e) => {
                      const plan = e.target.value as LicenseForm["plan"];
                      setForm({
                        ...form,
                        plan,
                        method:
                          plan === "free" && form.method === "managed"
                            ? "custom"
                            : form.method,
                      });
                    }}
                  >
                    <option value="vip">
                      VIP (berbayar, bisa domain admin)
                    </option>
                    <option value="free">
                      Gratis (7 hari, subdomain sendiri)
                    </option>
                  </select>
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="f-method">
                    Metode subdomain
                  </label>
                  <select
                    id="f-method"
                    className="control"
                    value={form.method}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        method: e.target.value as LicenseForm["method"],
                      })
                    }
                  >
                    <option value="custom">
                      Subdomain sendiri (DNS manual)
                    </option>
                    <option value="managed" disabled={!domainNames.length}>
                      Domain admin (DNS otomatis)
                    </option>
                  </select>
                </div>
              </div>
              {form.method === "custom" ? (
                <>
                  <div className="field">
                    <label className="field__label" htmlFor="f-fqdn">
                      Subdomain (FQDN)
                    </label>
                    <input
                      id="f-fqdn"
                      className="control mono"
                      value={form.fqdn}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          fqdn: e.target.value.toLowerCase(),
                        })
                      }
                      placeholder="sg.own.web.id"
                      aria-invalid={
                        formError?.field === "fqdn" ? "true" : undefined
                      }
                      required
                    />
                    {formError?.field === "fqdn" ? (
                      <span className="field__error">{formError.message}</span>
                    ) : null}
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="f-ns">
                      NS SlowDNS
                    </label>
                    <input
                      id="f-ns"
                      className="control mono"
                      value={form.nsFqdn}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          nsFqdn: e.target.value.toLowerCase(),
                        })
                      }
                      placeholder="ns-sg.own.web.id"
                      aria-invalid={
                        formError?.field === "nsFqdn" ? "true" : undefined
                      }
                    />
                    <span className="field__hint">
                      Kosongkan untuk memakai ns-&lt;subdomain&gt;.
                    </span>
                    {formError?.field === "nsFqdn" ? (
                      <span className="field__error">{formError.message}</span>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <div className="field">
                    <label className="field__label" htmlFor="f-domain">
                      Domain
                    </label>
                    <select
                      id="f-domain"
                      className="control"
                      value={formDomain}
                      onChange={(e) =>
                        setForm({ ...form, domain: e.target.value })
                      }
                    >
                      {domainNames.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="f-sub">
                      Subdomain
                    </label>
                    <div className="input-group">
                      <input
                        id="f-sub"
                        className="control mono"
                        value={form.subdomain}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            subdomain: e.target.value.toLowerCase(),
                          })
                        }
                        aria-invalid={
                          formError?.field === "subdomain" ? "true" : undefined
                        }
                        required
                      />
                      <span className="input-group__suffix">.{formDomain}</span>
                    </div>
                    {formError?.field === "subdomain" ? (
                      <span className="field__error">{formError.message}</span>
                    ) : null}
                  </div>
                </>
              )}
              <div className="preview">
                <div className="preview__row">
                  <span className="preview__key">Subdomain</span>
                  <span className="preview__val">{previewFqdn || "—"}</span>
                </div>
                <div className="preview__row">
                  <span className="preview__key">NS SlowDNS</span>
                  <span className="preview__val">{previewNs || "—"}</span>
                </div>
              </div>
              <div className="row-2">
                <div className="field">
                  <label className="field__label" htmlFor="f-expiry-kind">
                    Masa aktif
                  </label>
                  <select
                    id="f-expiry-kind"
                    className="control"
                    value={form.expiryKind}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        expiryKind: e.target.value as LicenseForm["expiryKind"],
                      })
                    }
                  >
                    <option value="duration">Custom durasi</option>
                    <option value="lifetime">Lifetime</option>
                  </select>
                </div>
                {form.expiryKind === "duration" ? (
                  <div className="field">
                    <label className="field__label" htmlFor="f-expiry-value">
                      Durasi
                    </label>
                    <div className="input-group">
                      <input
                        id="f-expiry-value"
                        className="control mono"
                        type="number"
                        min={1}
                        max={9999}
                        value={form.expiryValue}
                        onChange={(e) =>
                          setForm({ ...form, expiryValue: e.target.value })
                        }
                        aria-invalid={
                          formError?.field === "expiry" ? "true" : undefined
                        }
                      />
                      <select
                        className="control"
                        style={{ width: "auto" }}
                        value={form.expiryUnit}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            expiryUnit: e.target.value as ExpiryUnit,
                          })
                        }
                        aria-label="Satuan masa aktif"
                      >
                        {EXPIRY_UNITS.map((u) => (
                          <option key={u} value={u}>
                            {EXPIRY_UNIT_LABELS[u]}
                          </option>
                        ))}
                      </select>
                    </div>
                    {formError?.field === "expiry" ? (
                      <span className="field__error">{formError.message}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div className="row-2">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={form.paid}
                    onChange={(e) =>
                      setForm({ ...form, paid: e.target.checked })
                    }
                  />
                  Pembayaran lunas (aktifkan izin akses VIP)
                </label>
                <div className="field">
                  <label className="field__label" htmlFor="f-paid-amount">
                    Nominal bayar (Rp)
                  </label>
                  <input
                    id="f-paid-amount"
                    className="control mono"
                    type="number"
                    min={0}
                    value={form.paidAmount}
                    onChange={(e) =>
                      setForm({ ...form, paidAmount: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="f-notes">
                  Catatan
                </label>
                <textarea
                  id="f-notes"
                  className="control"
                  maxLength={500}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </div>
              {modal.mode === "edit" ? (
                <div className="field">
                  <label className="field__label" htmlFor="f-status">
                    Status
                  </label>
                  <select
                    id="f-status"
                    className="control"
                    value={form.status}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        status: e.target.value as LicenseForm["status"],
                      })
                    }
                  >
                    <option value="issued">Menunggu (issued)</option>
                    <option value="active">Aktif (active)</option>
                    <option value="revoked">Dicabut (revoked)</option>
                  </select>
                  <span className="field__hint">
                    Mengubah IP/domain/subdomain yang sudah punya record DNS
                    akan menghapus record lama dan mengembalikan status ke
                    menunggu.
                  </span>
                </div>
              ) : (
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={form.skipDnsCheck}
                    onChange={(e) =>
                      setForm({ ...form, skipDnsCheck: e.target.checked })
                    }
                  />
                  Lewati cek DNS Cloudflare (untuk impor record yang sudah ada)
                </label>
              )}
              <div className="modal__actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setModal(null)}
                  disabled={saving}
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={saving || !formDomain}
                >
                  {saving
                    ? "Menyimpan…"
                    : modal.mode === "create"
                      ? "Buat lisensi"
                      : "Simpan perubahan"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {detail ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Detail lisensi"
        >
          <div className="modal" style={{ maxWidth: 640 }}>
            <div className="modal__head">
              <div>
                <h2 className="card__title">Detail {detail.code}</h2>
                <p className="card__sub">
                  {detail.fqdn} · {detail.nsFqdn}
                </p>
              </div>
              <button
                type="button"
                className="btn btn--icon btn--ghost"
                onClick={() => setDetail(null)}
                aria-label="Tutup"
              >
                <IconX width={18} height={18} />
              </button>
            </div>
            <div className="detail-grid">
              <div>
                <span className="detail-grid__key">Status</span>
                <span>{statusBadge(detail.status)}</span>
              </div>
              <div>
                <span className="detail-grid__key">Nama klien</span>
                <span className="mono">{detail.clientName || "—"}</span>
              </div>
              <div>
                <span className="detail-grid__key">Paket</span>
                <span>
                  <PlanBadge lic={detail} />
                </span>
              </div>
              <div>
                <span className="detail-grid__key">Masa aktif</span>
                <span>
                  <ExpiryCell lic={detail} />
                </span>
              </div>
              <div>
                <span className="detail-grid__key">Metode subdomain</span>
                <span>
                  {detail.subdomainMode === "custom"
                    ? "Subdomain sendiri"
                    : "Domain admin"}
                </span>
              </div>
              <div>
                <span className="detail-grid__key">Pembayaran</span>
                <span>
                  {detail.plan === "vip" && !detail.paid
                    ? "Belum bayar"
                    : `Lunas${detail.paidAt ? ` (${formatDate(detail.paidAt)})` : ""}`}
                  {detail.paidAmount
                    ? ` · Rp${detail.paidAmount.toLocaleString("id-ID")}`
                    : ""}
                </span>
              </div>
              <div>
                <span className="detail-grid__key">IP VPS</span>
                <span className="mono">{detail.ip}</span>
              </div>
              <div>
                <span className="detail-grid__key">Domain</span>
                <span className="mono">{detail.domain}</span>
              </div>
              <div>
                <span className="detail-grid__key">Subdomain</span>
                <span className="mono">{detail.subdomain}</span>
              </div>
              <div>
                <span className="detail-grid__key">Record A ID</span>
                <span className="mono">{detail.dnsAId ?? "—"}</span>
              </div>
              <div>
                <span className="detail-grid__key">Record NS ID</span>
                <span className="mono">{detail.dnsNsId ?? "—"}</span>
              </div>
              <div>
                <span className="detail-grid__key">DNS dibuat</span>
                <span>
                  {detail.dnsCreatedAt ? formatDate(detail.dnsCreatedAt) : "—"}
                </span>
              </div>
              <div>
                <span className="detail-grid__key">Diaktivasi</span>
                <span>
                  {detail.activatedAt ? formatDate(detail.activatedAt) : "—"}
                </span>
              </div>
              <div>
                <span className="detail-grid__key">Dibuat</span>
                <span>{formatDate(detail.createdAt)}</span>
              </div>
              <div>
                <span className="detail-grid__key">Diperbarui</span>
                <span>{formatDate(detail.updatedAt)}</span>
              </div>
            </div>
            {detail.notes ? (
              <p className="card__sub">Catatan: {detail.notes}</p>
            ) : null}
            <h3
              className="card__title"
              style={{ fontSize: "1rem", marginTop: 16 }}
            >
              Riwayat lisensi
            </h3>
            {detail.events.length === 0 ? (
              <p className="card__sub">Belum ada riwayat untuk lisensi ini.</p>
            ) : (
              <ul className="event-list">
                {detail.events.map((ev) => (
                  <li key={ev.id}>
                    <div className="event-list__meta">
                      <span className="badge badge--muted">{ev.type}</span>
                      <span className="event-list__time">
                        {formatDate(ev.createdAt)}
                      </span>
                    </div>
                    <span>{ev.message}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="modal__actions">
              <button
                type="button"
                className="btn"
                onClick={() => setDetail(null)}
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Hapus lisensi"
        >
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal__head">
              <h2 className="card__title">
                Hapus lisensi {deleteTarget.code}?
              </h2>
              <button
                type="button"
                className="btn btn--icon btn--ghost"
                onClick={() => setDeleteTarget(null)}
                aria-label="Tutup"
              >
                <IconX width={18} height={18} />
              </button>
            </div>
            <p className="card__sub">
              Lisensi untuk <span className="mono">{deleteTarget.fqdn}</span>{" "}
              (IP <span className="mono">{deleteTarget.ip}</span>). Setelah
              dihapus, IP tersebut bisa membuat lisensi baru.
            </p>
            <div className="modal__actions">
              <button
                type="button"
                className="btn"
                onClick={() => setDeleteTarget(null)}
              >
                Batal
              </button>
              <button
                type="button"
                className="btn btn--danger"
                onClick={() => void onDeleteLicense(false)}
              >
                Hapus lisensi saja
              </button>
              <button
                type="button"
                className="btn btn--danger"
                onClick={() => void onDeleteLicense(true)}
              >
                Hapus + record DNS
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {extendTarget ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Perpanjang lisensi"
        >
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal__head">
              <h2 className="card__title">Perpanjang {extendTarget.code}</h2>
              <button
                type="button"
                className="btn btn--icon btn--ghost"
                onClick={() => setExtendTarget(null)}
                aria-label="Tutup"
              >
                <IconX width={18} height={18} />
              </button>
            </div>
            <p className="card__sub">
              Klien <span className="mono">{extendTarget.clientName}</span>{" "}
              &middot; masa aktif sekarang:{" "}
              <span className="mono">{expiryText(extendTarget)}</span>. Durasi
              ditambahkan dari tanggal kedaluwarsa saat ini (atau dari sekarang
              jika sudah lewat).
            </p>
            <form className="form" onSubmit={onExtend}>
              <div className="field">
                <label className="field__label" htmlFor="ext-kind">
                  Perpanjang dengan
                </label>
                <select
                  id="ext-kind"
                  className="control"
                  value={extendForm.kind}
                  onChange={(e) =>
                    setExtendForm({
                      ...extendForm,
                      kind: e.target.value as "duration" | "lifetime",
                    })
                  }
                >
                  <option value="duration">Custom durasi</option>
                  <option value="lifetime">Lifetime</option>
                </select>
              </div>
              {extendForm.kind === "duration" ? (
                <div className="field">
                  <label className="field__label" htmlFor="ext-value">
                    Tambah waktu
                  </label>
                  <div className="input-group">
                    <input
                      id="ext-value"
                      className="control mono"
                      type="number"
                      min={1}
                      max={9999}
                      value={extendForm.value}
                      onChange={(e) =>
                        setExtendForm({ ...extendForm, value: e.target.value })
                      }
                      required
                    />
                    <select
                      className="control"
                      style={{ width: "auto" }}
                      value={extendForm.unit}
                      onChange={(e) =>
                        setExtendForm({
                          ...extendForm,
                          unit: e.target.value as ExpiryUnit,
                        })
                      }
                      aria-label="Satuan perpanjang"
                    >
                      {EXPIRY_UNITS.map((u) => (
                        <option key={u} value={u}>
                          {EXPIRY_UNIT_LABELS[u]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : null}
              <div className="modal__actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setExtendTarget(null)}
                  disabled={extendSaving}
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={extendSaving}
                >
                  {extendSaving ? "Menyimpan…" : "Perpanjang"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      <Footer settings={settings ?? initialSettings} />
      {toastNode}
    </div>
  );
}
