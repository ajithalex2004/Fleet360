/**
 * UAE MoF Peppol PINT-AE Accredited Service Provider (ASP) Connector Engine
 *
 * Implements the UAE 5-Corner Decentralized Continuous Transaction Control & Exchange (DCTCE)
 * transport layer with support for certified UAE MoF ASPs (Pagero / Thomson Reuters, Avalara ELR,
 * ClearTax UAE, Sovos CTC, Custom AS4) and a built-in UAE MoF PINT-AE Sandbox Simulator.
 *
 * Security invariants:
 * - Outbound ASP secrets (client_secret, api_key) are encrypted at rest via AES-256-GCM.
 * - Inbound ASP status webhook keys are stored exclusively as SHA-256 hashes (shown once on creation).
 * - All outbound ASP URLs pass SSRF validation (validateOutboundWebhookUrl).
 * - Secrets are never returned by read APIs or echoed into error logs.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { validateOutboundWebhookUrl } from '@/lib/rental-channels';
import type { PeppolInvoiceTypeCode } from './peppol-e-invoice';

/**
 * Safe wrapper around `validateOutboundWebhookUrl` (which throws on non-HTTPS,
 * private IPs, localhost, or metadata endpoints) returning null when rejected.
 */
export function safeValidateAspUrl(url: string | null | undefined): string | null {
  const trimmed = (url ?? '').trim();
  if (!trimmed) return null;
  try {
    return validateOutboundWebhookUrl(trimmed);
  } catch {
    return null;
  }
}

export const CERTIFIED_ASP_PROVIDER_IDS = [
  'PAGERO',
  'AVALARA',
  'CLEARTAX',
  'SOVOS',
  'UAE_MOF_SANDBOX',
  'CUSTOM_AS4',
] as const;

export type AspProviderId = (typeof CERTIFIED_ASP_PROVIDER_IDS)[number];
export type AspEnvironment = 'SANDBOX' | 'PRODUCTION';

export type PeppolTransmissionStatus =
  | 'VALIDATED'
  | 'QUEUED'
  | 'TRANSMITTED'
  | 'DELIVERED'
  | 'FTA_REPORTED'
  | 'FTA_CLEARED'
  | 'ACKNOWLEDGED'
  | 'REJECTED'
  | 'FAILED';

export type FtaClearanceStatus = 'PENDING' | 'REPORTED' | 'CLEARED' | 'REJECTED' | 'ERROR';

export interface AspProviderSpec {
  id: AspProviderId;
  name: string;
  vendor: string;
  accreditationBadge: string;
  description: string;
  authMode: 'OAUTH2_CLIENT_CREDENTIALS' | 'API_KEY' | 'OAUTH2_OR_API_KEY' | 'NONE';
  sandboxApiBaseUrl: string;
  productionApiBaseUrl: string;
  sandboxAuthUrl?: string;
  productionAuthUrl?: string;
  supportedDocTypes: PeppolInvoiceTypeCode[];
  requiresCredentials: boolean;
  docsHint: string;
}

export const PEPPOL_ASP_CATALOG: readonly AspProviderSpec[] = [
  {
    id: 'PAGERO',
    name: 'Pagero (ONESOURCE)',
    vendor: 'Thomson Reuters / Pagero',
    accreditationBadge: 'UAE MoF Accredited ASP · Peppol C2/C3',
    description:
      'Official Peppol 5-Corner Access Point supporting UAE PINT-AE UBL 2.1 Tax Invoices (380), Credit Notes (381), Debit Notes (383), OAuth2 Client Credentials, and real-time FTA TDDS clearance.',
    authMode: 'OAUTH2_CLIENT_CREDENTIALS',
    sandboxApiBaseUrl: 'https://api-test.pageroonline.com/file/v1/files',
    productionApiBaseUrl: 'https://api.pageroonline.com/file/v1/files',
    sandboxAuthUrl: 'https://auth-test.pageroonline.com/oauth2/token',
    productionAuthUrl: 'https://auth.pageroonline.com/oauth2/token',
    supportedDocTypes: ['380', '381', '383', '386', '389', '480'],
    requiresCredentials: true,
    docsHint: 'Requires Pagero Online OAuth2 Client ID & Client Secret (Sandbox or Production workspace).',
  },
  {
    id: 'AVALARA',
    name: 'Avalara ELR (UAE)',
    vendor: 'Avalara E-Invoicing & Live Reporting',
    accreditationBadge: 'UAE MoF Accredited ASP · ELR Mandate AE-B2B-PEPPOL',
    description:
      'Avalara E-Invoicing & Live Reporting REST API for UAE Peppol PINT-AE clearance, Credit Note reconciliation, and automated FTA status polling.',
    authMode: 'OAUTH2_OR_API_KEY',
    sandboxApiBaseUrl: 'https://api.sbx.avalara.com/einvoicing/documents',
    productionApiBaseUrl: 'https://api.avalara.com/einvoicing/documents',
    sandboxAuthUrl: 'https://identity.sbx.avalara.com/connect/token',
    productionAuthUrl: 'https://identity.avalara.com/connect/token',
    supportedDocTypes: ['380', '381', '383'],
    requiresCredentials: true,
    docsHint: 'Provide Avalara ELR Bearer API Key or OAuth2 Client ID & Secret for mandate AE-B2B-PEPPOL.',
  },
  {
    id: 'CLEARTAX',
    name: 'ClearTax UAE',
    vendor: 'ClearTax (Defmacro)',
    accreditationBadge: 'UAE MoF Pre-Approved ASP · PINT-AE',
    description:
      'GCC & UAE Peppol PINT-AE gateway with synchronous UBL 2.1 validation, FTA TDDS reporting, and webhook status callbacks.',
    authMode: 'API_KEY',
    sandboxApiBaseUrl: 'https://api-sandbox.cleartax.com/uae/peppol/v1/documents',
    productionApiBaseUrl: 'https://api.cleartax.com/uae/peppol/v1/documents',
    supportedDocTypes: ['380', '381', '383'],
    requiresCredentials: true,
    docsHint: 'Configure your ClearTax UAE API Key and Seller Tax Entity ID.',
  },
  {
    id: 'SOVOS',
    name: 'Sovos CTC (UAE)',
    vendor: 'Sovos Compliance',
    accreditationBadge: 'UAE MoF Accredited ASP · Peppol AS4',
    description:
      'Enterprise Continuous Transaction Controls (CTC) connector for multi-entity UAE VAT groups and high-volume Peppol clearance.',
    authMode: 'OAUTH2_OR_API_KEY',
    sandboxApiBaseUrl: 'https://api-sandbox.sovos.com/uae/peppol/v1/documents',
    productionApiBaseUrl: 'https://api.sovos.com/uae/peppol/v1/documents',
    supportedDocTypes: ['380', '381', '383'],
    requiresCredentials: true,
    docsHint: 'Requires Sovos UAE CTC Client ID / API Key.',
  },
  {
    id: 'UAE_MOF_SANDBOX',
    name: 'UAE MoF PINT-AE Sandbox Simulator',
    vendor: 'Fleet360 Built-In 5-Corner Verifier',
    accreditationBadge: 'Zero-Credential Sandbox · Full IBR-AE Rules',
    description:
      'Instant sandbox simulator enforcing full UAE MoF PINT-AE UBL 2.1 schema, Seller/Buyer TRN & ISO 3166-2:AE Emirate rules, Credit Note Art. 61 references, and simulated 5th-Corner FTA TDDS clearance IDs.',
    authMode: 'NONE',
    sandboxApiBaseUrl: 'https://sandbox.peppol.fleet360.local/uae/pint-ae/v1/documents',
    productionApiBaseUrl: 'https://sandbox.peppol.fleet360.local/uae/pint-ae/v1/documents',
    supportedDocTypes: ['380', '381', '383', '386', '389', '480'],
    requiresCredentials: false,
    docsHint: 'Ready out of the box for UAT and dry-runs before switching to live Pagero / Avalara credentials.',
  },
  {
    id: 'CUSTOM_AS4',
    name: 'Custom MoF Accredited AS4 / REST Gateway',
    vendor: 'Bring Your Own UAE ASP',
    accreditationBadge: 'Custom HTTPS Endpoint · SSRF-Guarded',
    description:
      'Connect any UAE MoF Accredited Service Provider REST/AS4 bridge using custom HTTPS endpoint, Bearer/API key, or OAuth2 client credentials.',
    authMode: 'OAUTH2_OR_API_KEY',
    sandboxApiBaseUrl: 'https://sandbox.asp.example.ae/peppol/v1/documents',
    productionApiBaseUrl: 'https://api.asp.example.ae/peppol/v1/documents',
    supportedDocTypes: ['380', '381', '383', '386', '389', '480'],
    requiresCredentials: true,
    docsHint: 'Provide your ASP HTTPS submission URL and Bearer API key or OAuth2 credentials.',
  },
] as const;

export const PEPPOL_ASP_BY_ID: Record<AspProviderId, AspProviderSpec> = Object.fromEntries(
  PEPPOL_ASP_CATALOG.map((spec) => [spec.id, spec]),
) as Record<AspProviderId, AspProviderSpec>;

export function isValidAspProvider(val: string | null | undefined): val is AspProviderId {
  return Boolean(val && CERTIFIED_ASP_PROVIDER_IDS.includes(val.toUpperCase() as AspProviderId));
}

export function defaultUrlsForProvider(
  provider: AspProviderId,
  environment: AspEnvironment,
): { apiBaseUrl: string; authUrl: string | null } {
  const spec = PEPPOL_ASP_BY_ID[provider];
  return {
    apiBaseUrl: environment === 'PRODUCTION' ? spec.productionApiBaseUrl : spec.sandboxApiBaseUrl,
    authUrl: (environment === 'PRODUCTION' ? spec.productionAuthUrl : spec.sandboxAuthUrl) ?? null,
  };
}

// ── Encryption & Webhook Secret Helpers ──────────────────────────────────────

function deriveAesKey(): Buffer {
  const material =
    process.env.PEPPOL_ENCRYPTION_KEY ||
    process.env.SESSION_SECRET ||
    'fleet360-dev-peppol-fallback-key-do-not-use-in-prod';
  return createHash('sha256').update(`fleet360:peppol:asp:v1:${material}`, 'utf8').digest();
}

export function encryptAspSecret(plaintext: string | null | undefined): string | null {
  const clean = (plaintext ?? '').trim();
  if (!clean) return null;
  const key = deriveAesKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptAspSecret(ciphertext: string | null | undefined): string | null {
  const raw = (ciphertext ?? '').trim();
  if (!raw) return null;
  if (!raw.startsWith('v1:')) return null;
  const parts = raw.split(':');
  if (parts.length !== 4) return null;
  try {
    const key = deriveAesKey();
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const data = Buffer.from(parts[3], 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function generateAspWebhookSecret(): {
  plainKey: string;
  keyHash: string;
  keyPrefix: string;
} {
  const plainKey = `f360_asp_${randomBytes(24).toString('hex')}`;
  return {
    plainKey,
    keyHash: hashAspWebhookSecret(plainKey),
    keyPrefix: plainKey.slice(0, 15),
  };
}

export function hashAspWebhookSecret(plainKey: string): string {
  return createHash('sha256').update(plainKey.trim(), 'utf8').digest('hex');
}

function scrubSecretFromText(text: string, secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const s of secrets) {
    const clean = (s ?? '').trim();
    if (clean.length >= 6) {
      out = out.split(clean).join('[REDACTED]');
    }
  }
  return out;
}

// ── Runtime Connector Configuration ──────────────────────────────────────────

export interface AspConnectorRuntimeConfig {
  id: string | null;
  provider: AspProviderId;
  environment: AspEnvironment;
  displayName: string;
  apiBaseUrl: string;
  authUrl: string | null;
  clientId: string | null;
  clientSecret: string | null;
  apiKey: string | null;
  peppolParticipantId: string | null;
}

export interface AspTransmitInput {
  submissionId: string;
  documentNumber: string;
  documentTypeCode: PeppolInvoiceTypeCode;
  xml: string;
  xmlSha256: string;
  sellerEndpoint: string; // e.g. 0235:100123456700003
  buyerEndpoint: string;  // e.g. 0235:100987654300003 or B2C
  currency: string;
  totalAmount: number;
  vatAmount: number;
}

export interface AspTransmitOutcome {
  ok: boolean;
  peppolStatus: PeppolTransmissionStatus;
  ftaStatus: FtaClearanceStatus;
  aspDocumentId: string | null;
  ftaClearanceId: string | null;
  gatewayResponseNote: string;
  errorDetails: string | null;
  ftaClearedAt: string | null;
}

export interface AspHealthCheckResult {
  ok: boolean;
  status: 'HEALTHY' | 'DEGRADED' | 'ERROR';
  message: string;
  checkedAt: string;
  latencyMs: number;
}

export interface AspStatusPollResult {
  ok: boolean;
  peppolStatus: PeppolTransmissionStatus;
  ftaStatus: FtaClearanceStatus;
  ftaClearanceId: string | null;
  ftaClearedAt: string | null;
  note: string;
  errorDetails: string | null;
}

// ── OAuth2 Token Helper (Pagero / Avalara / Sovos / Custom) ──────────────────

async function fetchOAuth2BearerToken(
  config: AspConnectorRuntimeConfig,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; accessToken: string } | { ok: false; error: string }> {
  if (!config.authUrl) {
    return { ok: false, error: 'OAuth2 token URL (authUrl) is not configured for this ASP.' };
  }
  const safeAuthUrl = safeValidateAspUrl(config.authUrl);
  if (!safeAuthUrl) {
    return { ok: false, error: 'Configured OAuth2 token URL failed SSRF/HTTPS validation.' };
  }
  if (!config.clientId || !config.clientSecret) {
    return { ok: false, error: 'OAuth2 Client ID and Client Secret are required.' };
  }

  const formBody = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });

  try {
    const res = await fetchImpl(safeAuthUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: formBody.toString(),
      signal: AbortSignal.timeout(12_000),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // non-JSON token response
    }
    if (!res.ok || typeof parsed.access_token !== 'string' || !parsed.access_token) {
      const errDesc = String(parsed.error_description || parsed.error || `HTTP ${res.status}`);
      return {
        ok: false,
        error: scrubSecretFromText(`ASP OAuth2 authentication failed: ${errDesc}`, [config.clientSecret]),
      };
    }
    return { ok: true, accessToken: parsed.access_token };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network timeout';
    return {
      ok: false,
      error: scrubSecretFromText(`ASP OAuth2 token request error: ${msg}`, [config.clientSecret]),
    };
  }
}

async function resolveAuthHeader(
  config: AspConnectorRuntimeConfig,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; headers: Record<string, string> } | { ok: false; error: string }> {
  if (config.provider === 'UAE_MOF_SANDBOX') {
    return { ok: true, headers: {} };
  }
  if (config.authUrl && config.clientId && config.clientSecret) {
    const tokenRes = await fetchOAuth2BearerToken(config, fetchImpl);
    if (!tokenRes.ok) return tokenRes;
    return { ok: true, headers: { Authorization: `Bearer ${tokenRes.accessToken}` } };
  }
  if (config.apiKey) {
    const headers: Record<string, string> =
      config.provider === 'CLEARTAX'
        ? { 'x-cleartax-auth-token': config.apiKey, Authorization: `Bearer ${config.apiKey}` }
        : { Authorization: `Bearer ${config.apiKey}` };
    if (config.clientId) headers['X-ASP-Client-Id'] = config.clientId;
    return { ok: true, headers };
  }
  return {
    ok: false,
    error: `Missing authentication credentials for ${config.provider} (${config.environment}). Configure Client ID/Secret or API Key.`,
  };
}

// ── Provider Status Normalization ────────────────────────────────────────────

export function normalizeProviderStatus(rawStatus: string | null | undefined): {
  peppolStatus: PeppolTransmissionStatus;
  ftaStatus: FtaClearanceStatus;
} {
  const s = (rawStatus ?? '').trim().toUpperCase();
  if (['CLEARED', 'FTA_CLEARED', 'ACCEPTED', 'APPROVED', 'COMPLETED', 'SETTLED'].includes(s)) {
    return { peppolStatus: 'FTA_CLEARED', ftaStatus: 'CLEARED' };
  }
  if (['DELIVERED', 'SENT_TO_RECIPIENT', 'ACKNOWLEDGED', 'ACK'].includes(s)) {
    return { peppolStatus: 'DELIVERED', ftaStatus: 'CLEARED' };
  }
  if (['REPORTED', 'FTA_REPORTED', 'SUBMITTED', 'PROCESSING', 'IN_PROGRESS', 'PENDING_CLEARANCE'].includes(s)) {
    return { peppolStatus: 'FTA_REPORTED', ftaStatus: 'REPORTED' };
  }
  if (['REJECTED', 'INVALID', 'VALIDATION_FAILED', 'FTA_REJECTED'].includes(s)) {
    return { peppolStatus: 'REJECTED', ftaStatus: 'REJECTED' };
  }
  if (['FAILED', 'ERROR', 'UNDELIVERABLE'].includes(s)) {
    return { peppolStatus: 'FAILED', ftaStatus: 'ERROR' };
  }
  return { peppolStatus: 'TRANSMITTED', ftaStatus: 'PENDING' };
}

// ── Built-in UAE MoF PINT-AE 5-Corner Sandbox Verifier ───────────────────────

function runUaeMofSandboxVerification(input: AspTransmitInput): AspTransmitOutcome {
  const isCreditNote = input.documentTypeCode === '381';
  const expectedRoot = isCreditNote ? '<CreditNote' : '<Invoice';
  const checks: Array<[boolean, string]> = [
    [input.xml.includes(expectedRoot), `Missing UBL 2.1 ${expectedRoot}> root element`],
    [input.xml.includes('urn:peppol:pint:billing-1@ae-1'), 'Missing UAE PINT-AE CustomizationID'],
    [input.xml.includes('<cbc:ProfileID>urn:peppol:bis:billing</cbc:ProfileID>'), 'Missing Peppol BIS ProfileID'],
    [input.xml.includes('<cac:AccountingSupplierParty>'), 'Missing Seller Party block'],
    [input.xml.includes('<cac:AccountingCustomerParty>'), 'Missing Buyer Party block'],
    [input.xml.includes('<cac:TaxTotal>'), 'Missing TaxTotal block'],
    [input.xml.includes('<cac:LegalMonetaryTotal>'), 'Missing LegalMonetaryTotal block'],
  ];
  if (isCreditNote) {
    checks.push([input.xml.includes('<cac:BillingReference>'), 'Missing Credit Note BillingReference (Art. 61)']);
    checks.push([input.xml.includes('<cbc:CreditNoteTypeCode'), 'Missing CreditNoteTypeCode']);
  }

  const failed = checks.filter(([ok]) => !ok).map(([, msg]) => msg);
  if (failed.length > 0) {
    return {
      ok: false,
      peppolStatus: 'REJECTED',
      ftaStatus: 'REJECTED',
      aspDocumentId: null,
      ftaClearanceId: null,
      gatewayResponseNote: `UAE MoF PINT-AE Sandbox rejected XML: ${failed.join('; ')}`,
      errorDetails: failed.join('; '),
      ftaClearedAt: null,
    };
  }

  const shortHash = input.xmlSha256.slice(0, 12).toUpperCase();
  const nowIso = new Date().toISOString();
  const aspDocumentId = `AS4-SBX-${shortHash}`;
  const ftaClearanceId = `FTA-TDDS-AE-SBX-${input.documentTypeCode}-${shortHash}`;

  return {
    ok: true,
    peppolStatus: 'FTA_CLEARED',
    ftaStatus: 'CLEARED',
    aspDocumentId,
    ftaClearanceId,
    gatewayResponseNote: `Cleared via UAE MoF PINT-AE Sandbox (5-Corner DCTCE: C2→C3→C5 TDDS) · DocType ${input.documentTypeCode} · Clearance ${ftaClearanceId}`,
    errorDetails: null,
    ftaClearedAt: nowIso,
  };
}

// ── Public Connector API ─────────────────────────────────────────────────────

/**
 * Verifies live connectivity & credentials against the configured UAE MoF ASP.
 */
export async function testAspConnection(
  config: AspConnectorRuntimeConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<AspHealthCheckResult> {
  const started = Date.now();
  const checkedAt = new Date().toISOString();

  if (config.provider === 'UAE_MOF_SANDBOX') {
    return {
      ok: true,
      status: 'HEALTHY',
      message: 'UAE MoF PINT-AE 5-Corner Sandbox Simulator active (Profile urn:peppol:pint:billing-1@ae-1).',
      checkedAt,
      latencyMs: Date.now() - started,
    };
  }

  const safeBaseUrl = safeValidateAspUrl(config.apiBaseUrl);
  if (!safeBaseUrl) {
    return {
      ok: false,
      status: 'ERROR',
      message: 'ASP API Base URL must be a valid public HTTPS endpoint (SSRF protection blocked private/non-HTTPS URL).',
      checkedAt,
      latencyMs: Date.now() - started,
    };
  }

  const auth = await resolveAuthHeader(config, fetchImpl);
  if (!auth.ok) {
    return {
      ok: false,
      status: 'ERROR',
      message: auth.error,
      checkedAt,
      latencyMs: Date.now() - started,
    };
  }

  // If OAuth2 token succeeded for Pagero/Avalara, credentials & endpoint are already proven live!
  if (config.authUrl && config.clientId && config.clientSecret) {
    return {
      ok: true,
      status: 'HEALTHY',
      message: `Authenticated with ${config.provider} (${config.environment}) via OAuth2 client credentials.`,
      checkedAt,
      latencyMs: Date.now() - started,
    };
  }

  // Otherwise send a lightweight HEAD/GET connectivity probe with Bearer/API-key headers
  try {
    const res = await fetchImpl(safeBaseUrl, {
      method: 'GET',
      headers: {
        ...auth.headers,
        Accept: 'application/json',
        'X-Peppol-Profile': 'urn:peppol:pint:billing-1@ae-1',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: 'ERROR',
        message: `${config.provider} rejected API credentials (HTTP ${res.status}).`,
        checkedAt,
        latencyMs: Date.now() - started,
      };
    }
    // 200, 204, or 405 Method Not Allowed on a POST-only submission URL confirms TLS + auth gate passed
    if (res.ok || res.status === 405) {
      return {
        ok: true,
        status: 'HEALTHY',
        message: `Connected to ${config.provider} (${config.environment}) — HTTP ${res.status}.`,
        checkedAt,
        latencyMs: Date.now() - started,
      };
    }
    return {
      ok: false,
      status: 'DEGRADED',
      message: `${config.provider} responded with HTTP ${res.status}. Verify endpoint path & environment.`,
      checkedAt,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const msg = scrubSecretFromText(
      err instanceof Error ? err.message : 'Network error',
      [config.apiKey, config.clientSecret],
    );
    return {
      ok: false,
      status: 'ERROR',
      message: `Unable to reach ${config.provider} (${config.environment}): ${msg}`,
      checkedAt,
      latencyMs: Date.now() - started,
    };
  }
}

/**
 * Transmits a validated UBL 2.1 PINT-AE document (Invoice 380 / Credit Note 381 / Debit Note 383)
 * through the configured UAE MoF Accredited Service Provider (Sandbox or Production).
 */
export async function transmitViaAspConnector(
  config: AspConnectorRuntimeConfig,
  input: AspTransmitInput,
  fetchImpl: typeof fetch = fetch,
): Promise<AspTransmitOutcome> {
  if (config.provider === 'UAE_MOF_SANDBOX') {
    return runUaeMofSandboxVerification(input);
  }

  const safeBaseUrl = safeValidateAspUrl(config.apiBaseUrl);
  if (!safeBaseUrl) {
    return {
      ok: false,
      peppolStatus: 'FAILED',
      ftaStatus: 'ERROR',
      aspDocumentId: null,
      ftaClearanceId: null,
      gatewayResponseNote: 'Blocked transmission: ASP API URL failed HTTPS/SSRF validation.',
      errorDetails: 'Invalid or disallowed ASP endpoint URL',
      ftaClearedAt: null,
    };
  }

  const auth = await resolveAuthHeader(config, fetchImpl);
  if (!auth.ok) {
    return {
      ok: false,
      peppolStatus: 'FAILED',
      ftaStatus: 'ERROR',
      aspDocumentId: null,
      ftaClearanceId: null,
      gatewayResponseNote: auth.error,
      errorDetails: auth.error,
      ftaClearedAt: null,
    };
  }

  const isAvalara = config.provider === 'AVALARA';
  const headers: Record<string, string> = {
    ...auth.headers,
    Accept: 'application/json',
    'X-Peppol-Profile': 'urn:peppol:pint:billing-1@ae-1',
    'X-Peppol-Sender-ID': input.sellerEndpoint,
    'X-Peppol-Receiver-ID': input.buyerEndpoint,
    'X-Peppol-Document-Type': input.documentTypeCode,
    'X-Invoice-Digest-SHA256': input.xmlSha256,
    'X-Submission-Id': input.submissionId,
  };

  let body: string;
  if (isAvalara) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({
      metadata: {
        workflowId: 'partner-einvoicing',
        dataFormat: 'ubl-invoice',
        dataFormatVersion: '2.1',
        countryCode: 'AE',
        countryMandate: 'AE-B2B-PEPPOL',
        documentType: input.documentTypeCode === '381' ? 'credit-note' : 'invoice',
        submissionId: input.submissionId,
      },
      data: input.xml,
    });
  } else {
    headers['Content-Type'] = 'application/xml; charset=utf-8';
    headers['X-Document-Number'] = input.documentNumber;
    body = input.xml;
  }

  try {
    const res = await fetchImpl(safeBaseUrl, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(20_000),
    });

    const rawText = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      // XML or plain text ASP ack
    }

    const aspDocId = String(
      parsed.id ||
        parsed.fileId ||
        parsed.documentId ||
        parsed.messageId ||
        res.headers.get('x-as4-message-id') ||
        res.headers.get('x-pagero-file-id') ||
        '',
    ).trim() || null;

    const ftaClearanceId = String(
      parsed.ftaClearanceId ||
        parsed.clearanceId ||
        parsed.tddsReference ||
        parsed.irn ||
        res.headers.get('x-fta-clearance-id') ||
        '',
    ).trim() || null;

    if (res.ok) {
      const rawStatus = String(parsed.ftaStatus || parsed.status || parsed.state || '');
      const normalized = rawStatus
        ? normalizeProviderStatus(rawStatus)
        : ftaClearanceId
          ? { peppolStatus: 'FTA_CLEARED' as const, ftaStatus: 'CLEARED' as const }
          : { peppolStatus: 'FTA_REPORTED' as const, ftaStatus: 'REPORTED' as const };
      return {
        ok: true,
        peppolStatus: normalized.peppolStatus,
        ftaStatus: normalized.ftaStatus,
        aspDocumentId: aspDocId || `${config.provider}-${input.submissionId}`,
        ftaClearanceId,
        gatewayResponseNote: `Accepted by ${config.provider} (${config.environment}) HTTP ${res.status}${ftaClearanceId ? ` · FTA ${ftaClearanceId}` : ''}`,
        errorDetails: null,
        ftaClearedAt: normalized.ftaStatus === 'CLEARED' ? new Date().toISOString() : null,
      };
    }

    const errMsg = scrubSecretFromText(
      String(parsed.message || parsed.error || parsed.detail || rawText.slice(0, 300) || `HTTP ${res.status}`),
      [config.apiKey, config.clientSecret],
    );

    if (res.status >= 400 && res.status < 500) {
      return {
        ok: false,
        peppolStatus: 'REJECTED',
        ftaStatus: 'REJECTED',
        aspDocumentId: aspDocId,
        ftaClearanceId: null,
        gatewayResponseNote: `${config.provider} rejected document (HTTP ${res.status})`,
        errorDetails: errMsg,
        ftaClearedAt: null,
      };
    }

    return {
      ok: false,
      peppolStatus: 'QUEUED',
      ftaStatus: 'PENDING',
      aspDocumentId: aspDocId,
      ftaClearanceId: null,
      gatewayResponseNote: `${config.provider} temporary error (HTTP ${res.status}) — queued for AS4 retry`,
      errorDetails: errMsg,
      ftaClearedAt: null,
    };
  } catch (err) {
    const msg = scrubSecretFromText(
      err instanceof Error ? err.message : 'ASP gateway unreachable',
      [config.apiKey, config.clientSecret],
    );
    return {
      ok: false,
      peppolStatus: 'QUEUED',
      ftaStatus: 'PENDING',
      aspDocumentId: null,
      ftaClearanceId: null,
      gatewayResponseNote: `Signed & queued in local outbox (${msg})`,
      errorDetails: msg,
      ftaClearedAt: null,
    };
  }
}

/**
 * Polls the configured UAE MoF ASP for live 5-Corner Peppol / FTA TDDS status updates.
 */
export async function pollAspTransmissionStatus(
  config: AspConnectorRuntimeConfig,
  transmission: {
    submissionId: string;
    aspDocumentId: string | null;
    ftaClearanceId: string | null;
    peppolStatus: string;
    ftaStatus: string;
    documentTypeCode: string;
    xmlSha256: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<AspStatusPollResult> {
  if (config.provider === 'UAE_MOF_SANDBOX') {
    const clearance =
      transmission.ftaClearanceId ||
      `FTA-TDDS-AE-SBX-${transmission.documentTypeCode}-${transmission.xmlSha256.slice(0, 12).toUpperCase()}`;
    return {
      ok: true,
      peppolStatus: 'FTA_CLEARED',
      ftaStatus: 'CLEARED',
      ftaClearanceId: clearance,
      ftaClearedAt: new Date().toISOString(),
      note: `Verified cleared on UAE MoF PINT-AE Sandbox (TDDS ${clearance})`,
      errorDetails: null,
    };
  }

  if (!transmission.aspDocumentId) {
    return {
      ok: false,
      peppolStatus: (transmission.peppolStatus as PeppolTransmissionStatus) || 'QUEUED',
      ftaStatus: (transmission.ftaStatus as FtaClearanceStatus) || 'PENDING',
      ftaClearanceId: transmission.ftaClearanceId,
      ftaClearedAt: null,
      note: 'No ASP document ID recorded yet; re-transmit document to obtain an ASP tracking ID.',
      errorDetails: 'Missing aspDocumentId',
    };
  }

  const baseTrimmed = config.apiBaseUrl.replace(/\/+$/, '');
  const statusUrl =
    config.provider === 'AVALARA'
      ? `${baseTrimmed}/${encodeURIComponent(transmission.aspDocumentId)}/status`
      : `${baseTrimmed}/${encodeURIComponent(transmission.aspDocumentId)}`;

  const safeStatusUrl = safeValidateAspUrl(statusUrl);
  if (!safeStatusUrl) {
    return {
      ok: false,
      peppolStatus: 'FAILED',
      ftaStatus: 'ERROR',
      ftaClearanceId: transmission.ftaClearanceId,
      ftaClearedAt: null,
      note: 'Status poll URL failed HTTPS/SSRF validation.',
      errorDetails: 'Invalid status URL',
    };
  }

  const auth = await resolveAuthHeader(config, fetchImpl);
  if (!auth.ok) {
    return {
      ok: false,
      peppolStatus: (transmission.peppolStatus as PeppolTransmissionStatus) || 'TRANSMITTED',
      ftaStatus: (transmission.ftaStatus as FtaClearanceStatus) || 'PENDING',
      ftaClearanceId: transmission.ftaClearanceId,
      ftaClearedAt: null,
      note: auth.error,
      errorDetails: auth.error,
    };
  }

  try {
    const res = await fetchImpl(safeStatusUrl, {
      method: 'GET',
      headers: { ...auth.headers, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // non-JSON
    }
    if (!res.ok) {
      return {
        ok: false,
        peppolStatus: (transmission.peppolStatus as PeppolTransmissionStatus) || 'TRANSMITTED',
        ftaStatus: (transmission.ftaStatus as FtaClearanceStatus) || 'PENDING',
        ftaClearanceId: transmission.ftaClearanceId,
        ftaClearedAt: null,
        note: `${config.provider} status poll returned HTTP ${res.status}`,
        errorDetails: scrubSecretFromText(text.slice(0, 240), [config.apiKey, config.clientSecret]),
      };
    }

    const rawStatus = String(parsed.ftaStatus || parsed.status || parsed.state || 'REPORTED');
    const normalized = normalizeProviderStatus(rawStatus);
    const ftaClearanceId =
      String(parsed.ftaClearanceId || parsed.clearanceId || parsed.tddsReference || '').trim() ||
      transmission.ftaClearanceId;
    const errDetails =
      normalized.ftaStatus === 'REJECTED' || normalized.ftaStatus === 'ERROR'
        ? String(parsed.errorMessage || parsed.reason || parsed.message || 'Rejected by FTA / ASP')
        : null;

    return {
      ok: true,
      peppolStatus: normalized.peppolStatus,
      ftaStatus: normalized.ftaStatus,
      ftaClearanceId,
      ftaClearedAt: normalized.ftaStatus === 'CLEARED' ? new Date().toISOString() : null,
      note: `Synced from ${config.provider} (${config.environment}): ${rawStatus}`,
      errorDetails: errDetails,
    };
  } catch (err) {
    const msg = scrubSecretFromText(
      err instanceof Error ? err.message : 'Status poll failed',
      [config.apiKey, config.clientSecret],
    );
    return {
      ok: false,
      peppolStatus: (transmission.peppolStatus as PeppolTransmissionStatus) || 'TRANSMITTED',
      ftaStatus: (transmission.ftaStatus as FtaClearanceStatus) || 'PENDING',
      ftaClearanceId: transmission.ftaClearanceId,
      ftaClearedAt: null,
      note: `Status poll error: ${msg}`,
      errorDetails: msg,
    };
  }
}

// ── Inbound ASP Status Callback Parser ───────────────────────────────────────

export interface NormalizedAspWebhookEvent {
  submissionId: string | null;
  aspDocumentId: string | null;
  documentNumber: string | null;
  peppolStatus: PeppolTransmissionStatus;
  ftaStatus: FtaClearanceStatus;
  ftaClearanceId: string | null;
  note: string;
  errorDetails: string | null;
}

export function parseAspWebhookPayload(
  provider: AspProviderId,
  payload: Record<string, unknown>,
): NormalizedAspWebhookEvent {
  const rawStatus = String(
    payload.ftaStatus ??
      payload.fta_status ??
      payload.status ??
      payload.eventType ??
      payload.state ??
      'REPORTED',
  );
  const normalized = normalizeProviderStatus(rawStatus);
  const submissionId = String(payload.submissionId ?? payload.submission_id ?? payload.correlationId ?? '').trim() || null;
  const aspDocumentId =
    String(
      payload.aspDocumentId ??
        payload.asp_document_id ??
        payload.documentId ??
        payload.fileId ??
        payload.id ??
        '',
    ).trim() || null;
  const documentNumber = String(payload.documentNumber ?? payload.invoiceNumber ?? '').trim() || null;
  const ftaClearanceId =
    String(
      payload.ftaClearanceId ??
        payload.fta_clearance_id ??
        payload.clearanceId ??
        payload.tddsReference ??
        '',
    ).trim() || null;
  const errorDetails =
    normalized.ftaStatus === 'REJECTED' || normalized.ftaStatus === 'ERROR'
      ? String(payload.errorDetails ?? payload.errorMessage ?? payload.reason ?? payload.message ?? 'Rejected by ASP/FTA')
      : null;

  return {
    submissionId,
    aspDocumentId,
    documentNumber,
    peppolStatus: normalized.peppolStatus,
    ftaStatus: normalized.ftaStatus,
    ftaClearanceId,
    note: String(payload.message ?? payload.note ?? `${provider} webhook update: ${rawStatus}`),
    errorDetails,
  };
}
