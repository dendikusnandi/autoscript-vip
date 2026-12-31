export type LicenseStatus = 'issued' | 'active' | 'revoked';

export interface DomainInfo {
  id: number;
  name: string;
  zoneId: string | null;
  active: boolean;
  sortOrder: number;
  createdAt: string;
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
  dnsAId: string | null;
  dnsNsId: string | null;
  dnsCreatedAt: string | null;
  activatedAt: string | null;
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
}

export interface EventInfo {
  id: number;
  licenseId: number | null;
  type: string;
  message: string;
  createdAt: string;
}

export interface PublicSettings {
  siteTitle: string;
  siteDescription: string;
  contactWhatsapp: string;
  contactTelegram: string;
  contactNote: string;
  registrationOpen: boolean;
}

export interface AdminSettings extends PublicSettings {
  adminPasswordSet: boolean;
  cloudflareConfigured: boolean;
  simulate: boolean;
}

export interface MetaResponse {
  mode: 'user' | 'admin';
  settings: PublicSettings;
  domains: { name: string }[];
}

export interface ActivateResult {
  ok: true;
  fqdn: string;
  ns: string;
  domain: string;
  subdomain: string;
  status: LicenseStatus;
  dns: {
    created: boolean;
    aRecord: { name: string; type: 'A'; content: string };
    nsRecord: { name: string; type: 'NS'; content: string };
  };
}

export interface DnsRecordPlan {
  type: 'A' | 'NS';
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
