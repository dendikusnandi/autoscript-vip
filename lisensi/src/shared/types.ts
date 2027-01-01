import type { ExpiryUnit, PaymentMethodType } from "./validation.js";

export type LicenseStatus = "issued" | "active" | "revoked";
export type LicensePlan = "free" | "vip";
export type SubdomainMode = "custom" | "managed";
export type AccountStatus = "active" | "suspended";

export interface DomainInfo {
  id: number;
  name: string;
  zoneId: string | null;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  licenseCount?: number;
  activeLicenseCount?: number;
}

export interface PaymentMethodInfo {
  id: number;
  type: PaymentMethodType;
  name: string;
  accountNumber: string;
  accountName: string;
  instructions: string;
  imageUrl: string;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface AccountInfo {
  id: number;
  username: string;
  status: AccountStatus;
  notes: string;
  balance: number;
  createdAt: string;
  updatedAt: string;
  licenseCount?: number;
  activeLicenseCount?: number;
}

export interface TopupInfo {
  id: number;
  accountId: number;
  accountUsername?: string;
  amount: number;
  methodId: number | null;
  methodName?: string;
  status: "pending" | "approved" | "rejected";
  note: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface RenewalRequest {
  value: number | null;
  unit: ExpiryUnit | null;
  lifetime: boolean;
  amount: number;
  requestedAt: string;
}

export interface VipPricing {
  currency: string;
  prices: Record<ExpiryUnit, number>;
  lifetime: number;
}

export interface FreeConfig {
  enabled: boolean;
  value: number;
  unit: ExpiryUnit;
}

export interface LicenseInfo {
  id: number;
  code: string;
  ip: string;
  domain: string;
  subdomain: string;
  fqdn: string;
  nsFqdn: string;
  status: LicenseStatus;
  notes: string;
  clientName: string;
  plan: LicensePlan;
  subdomainMode: SubdomainMode;
  lifetime: boolean;
  expiresAt: string | null;
  expiryValue: number | null;
  expiryUnit: ExpiryUnit | null;
  expired: boolean;
  paid: boolean;
  paidAt: string | null;
  paidAmount: number;
  dnsAId: string | null;
  dnsNsId: string | null;
  dnsCreatedAt: string | null;
  activatedAt: string | null;
  accountId: number | null;
  accountUsername: string | null;
  paymentMethodId: number | null;
  paymentRef: string;
  paymentSubmittedAt: string | null;
  renewal: RenewalRequest | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicLicenseResult {
  code: string;
  ip: string;
  domain: string;
  subdomain: string;
  fqdn: string;
  nsFqdn: string;
  status: LicenseStatus;
  createdAt: string;
  clientName: string;
  plan: LicensePlan;
  subdomainMode: SubdomainMode;
  lifetime: boolean;
  expiresAt: string | null;
  expired: boolean;
  paid: boolean;
}

export interface PublicLicenseStatus extends PublicLicenseResult {
  activatedAt: string | null;
  dnsCreatedAt: string | null;
  dns: {
    a: boolean;
    ns: boolean;
    checkedAt: string;
  } | null;
  dnsCheckError?: string;
}

export interface EventInfo {
  id: number;
  licenseId: number | null;
  type: string;
  message: string;
  createdAt: string;
}

export interface LicenseDetail extends LicenseInfo {
  events: EventInfo[];
}

export interface PublicSettings {
  siteTitle: string;
  siteDescription: string;
  contactWhatsapp: string;
  contactTelegram: string;
  contactNote: string;
  announcement: string;
  registrationOpen: boolean;
  freeEnabled: boolean;
  freeExpiryValue: number;
  freeExpiryUnit: ExpiryUnit;
  vipPrices: VipPricing;
}

export interface AdminSettings extends PublicSettings {
  adminPasswordSet: boolean;
  cloudflareConfigured: boolean;
  simulate: boolean;
}

export interface AdminStats {
  total: number;
  issued: number;
  active: number;
  revoked: number;
  free: number;
  vip: number;
  pendingPayment: number;
  expired: number;
  lifetime: number;
  dnsComplete: number;
  dnsMissing: number;
  domains: number;
  domainsActive: number;
  licenses7d: number;
  active7d: number;
  accounts: number;
  byDomain: {
    name: string;
    active: boolean;
    total: number;
    activeTotal: number;
  }[];
  recentEvents: EventInfo[];
}

export interface MetaResponse {
  mode: "user" | "admin";
  settings: PublicSettings;
  domains: { name: string }[];
  paymentMethods: PaymentMethodInfo[];
  account: AccountInfo | null;
}

export interface ActivateResult {
  ok: true;
  fqdn: string;
  ns: string;
  domain: string;
  subdomain: string;
  status: LicenseStatus;
  clientName: string;
  plan: LicensePlan;
  subdomainMode: SubdomainMode;
  lifetime: boolean;
  expiresAt: string | null;
  dns: {
    managed: boolean;
    created: boolean;
    aRecord?: { name: string; type: "A"; content: string };
    nsRecord?: { name: string; type: "NS"; content: string };
  };
}

export type SetupCheckReason =
  "ok" | "not_found" | "ip" | "revoked" | "expired" | "unpaid";

export interface SetupCheckResult {
  ok: true;
  valid: boolean;
  reason: SetupCheckReason;
  message: string;
  status: LicenseStatus | null;
  clientName: string | null;
  plan: LicensePlan | null;
  subdomainMode: SubdomainMode | null;
  fqdn: string | null;
  ns: string | null;
  lifetime: boolean;
  expiresAt: string | null;
  expired: boolean;
}

export interface DnsRecordPlan {
  type: "A" | "NS";
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
}

export interface ApiError {
  ok: false;
  error: string;
  field?: string;
}
