/**
 * Tenant-isolated database operations for UAE Peppol PINT-AE ASP Connectors
 * and FTA TDDS / Peppol 5-Corner Transmission Status Tracking.
 *
 * Every query takes a `TxClient` already scoped via `withTenantRls(prisma, tenantId, ...)`.
 */

import { randomUUID } from 'crypto';
import type { TxClient } from '@/lib/rls';
import { withSavepoint } from '@/lib/rental/locks';
import {
  decryptAspSecret,
  defaultUrlsForProvider,
  encryptAspSecret,
  generateAspWebhookSecret,
  isValidAspProvider,
  PEPPOL_ASP_BY_ID,
  type AspConnectorRuntimeConfig,
  type AspEnvironment,
  type AspProviderId,
  type FtaClearanceStatus,
  type PeppolTransmissionStatus,
} from './peppol-asp-connector';
import { isValidUaeTrn, type PeppolInvoiceTypeCode, type PeppolParty } from './peppol-e-invoice';
import {
  extractTenantTaxMetadata,
  normalizeTrn,
  toEmirateIsoCode,
  UAE_EMIRATES,
  UAE_PEPPOL_SCHEME_ID,
  type TenantTaxAndPeppolMetadata,
} from './uae';

export interface PublicAspConnectorSummary {
  id: string | null;
  provider: AspProviderId;
  environment: AspEnvironment;
  displayName: string;
  apiBaseUrl: string;
  authUrl: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  hasApiKey: boolean;
  peppolParticipantId: string | null;
  webhookSecretPrefix: string | null;
  webhookPath: string;
  autoTransmitOnIssue: boolean;
  isActive: boolean;
  configuredInDb: boolean;
  lastHealthCheckAt: string | null;
  lastHealthStatus: string;
  lastHealthMessage: string | null;
  updatedAt: string | null;
}

export interface PeppolStatusHistoryEntry {
  at: string;
  peppolStatus: string;
  ftaStatus: string;
  actor: string;
  note: string;
}

export interface PeppolTransmissionRow {
  id: string;
  tenant_id: string;
  connector_id: string | null;
  source_table: string;
  source_id: string;
  document_number: string;
  document_type_code: string;
  preceding_invoice_number: string | null;
  submission_id: string;
  asp_provider: string;
  asp_environment: string;
  asp_document_id: string | null;
  fta_clearance_id: string | null;
  peppol_status: string;
  fta_status: string;
  seller_trn: string;
  buyer_name: string;
  buyer_trn: string | null;
  currency: string;
  taxable_amount: string | number;
  vat_amount: string | number;
  total_amount: string | number;
  xml_sha256: string;
  qr_code_base64: string | null;
  validation_warnings: unknown;
  status_history: unknown;
  gateway_response_note: string | null;
  error_details: string | null;
  transmitted_at: string;
  fta_cleared_at: string | null;
  last_polled_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface AspConnectorDbRow {
  id: string;
  tenant_id: string;
  provider: string;
  environment: string;
  display_name: string;
  api_base_url: string;
  auth_url: string | null;
  client_id: string | null;
  client_secret_enc: string | null;
  api_key_enc: string | null;
  peppol_participant_id: string | null;
  webhook_secret_prefix: string;
  auto_transmit_on_issue: boolean;
  is_active: boolean;
  last_health_check_at: string | null;
  last_health_status: string;
  last_health_message: string | null;
  updated_at: string;
}

interface TenantFullTaxRow {
  id: string;
  name: string;
  address: string | null;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  trn: string | null;
  corporate_tax_trn: string | null;
  trade_license_no: string | null;
  trade_license_authority: string | null;
  peppol_endpoint_id: string | null;
  peppol_scheme_id: string | null;
  arabic_name: string | null;
  localized_name: unknown;
  street_name: string | null;
  additional_street_name: string | null;
  postal_zone: string | null;
  emirate: string | null;
  emirate_code: string | null;
  country_code: string | null;
  tax_scheme_id: string | null;
}

export interface TenantProfileReadiness {
  ready: boolean;
  companyName: string;
  trn: string;
  peppolEndpointId: string;
  peppolSchemeId: string;
  streetName: string;
  emirate: string;
  emirateCode: string;
  tradeLicenseNo: string;
  checks: Array<{ key: string; label: string; ok: boolean; value: string }>;
}

const VALID_EMIRATE_CODES = new Set<string>(UAE_EMIRATES.map((e) => e.code));

/**
 * Loads the tenant's full seller identity & structured UAE address from dedicated
 * `public.tenants` e-invoicing columns (migration 20261113090000), falling back
 * to `localized_name` JSON and `tenant_branches`.
 */
export async function loadTenantEinvoiceSeller(
  tx: TxClient,
  tenantId: string,
): Promise<{
  seller: PeppolParty;
  meta: TenantTaxAndPeppolMetadata;
  readiness: TenantProfileReadiness;
} | null> {
  const rows = await withSavepoint(
    tx,
    'peppol_load_tenant_full',
    () =>
      tx.$queryRawUnsafe<TenantFullTaxRow[]>(
        `SELECT id, name, address, contact_name, contact_email, contact_phone,
                trn, corporate_tax_trn, trade_license_no, trade_license_authority,
                peppol_endpoint_id, peppol_scheme_id, arabic_name, localized_name,
                street_name, additional_street_name, postal_zone,
                emirate, emirate_code, country_code, tax_scheme_id
           FROM public.tenants
          WHERE id = $1
          LIMIT 1`,
        tenantId,
      ),
    [],
  );

  let row: TenantFullTaxRow | null = rows[0] ?? null;
  if (!row) {
    // Fallback for test environments where dedicated columns aren't mocked on raw SQL
    const t = await tx.tenant.findUnique({ where: { id: tenantId } }).catch(() => null);
    if (!t) return null;
    row = {
      id: t.id,
      name: t.name,
      address: t.address ?? null,
      contact_name: t.contactName ?? null,
      contact_email: t.contactEmail ?? null,
      contact_phone: t.contactPhone ?? null,
      trn: t.trn ?? null,
      corporate_tax_trn: null,
      trade_license_no: null,
      trade_license_authority: null,
      peppol_endpoint_id: null,
      peppol_scheme_id: null,
      arabic_name: null,
      localized_name: t.localizedName ?? null,
      street_name: null,
      additional_street_name: null,
      postal_zone: null,
      emirate: null,
      emirate_code: null,
      country_code: null,
      tax_scheme_id: null,
    };
  }

  const branches = await withSavepoint(
    tx,
    'peppol_tenant_branches',
    () =>
      tx.$queryRawUnsafe<
        Array<{
          trade_license_no: string | null;
          billing_address: string | null;
          billing_city: string | null;
          emirate: string | null;
        }>
      >(
        `SELECT trade_license_no, billing_address, billing_city, emirate
           FROM tenant_branches
          WHERE tenant_id = $1 AND deleted_at IS NULL AND is_active = TRUE
          ORDER BY is_default DESC, created_at ASC
          LIMIT 1`,
        tenantId,
      ),
    [],
  );

  const branchLicense = branches[0]?.trade_license_no ?? null;
  const branchAddress = branches[0]?.billing_address ?? null;
  const branchCity = branches[0]?.billing_city ?? null;
  const branchEmirate = branches[0]?.emirate ?? null;

  const localizedStr =
    typeof row.localized_name === 'string'
      ? row.localized_name
      : row.localized_name && typeof row.localized_name === 'object'
        ? JSON.stringify(row.localized_name)
        : null;

  const fallbackMeta = extractTenantTaxMetadata({
    localizedName: localizedStr,
    address: row.street_name || row.address || branchAddress,
    trn: row.trn,
    branchTradeLicenseNo: row.trade_license_no || branchLicense,
  });

  const cleanTrn = normalizeTrn(row.trn);
  const streetName = (row.street_name || row.address || branchAddress || fallbackMeta.streetName || '').trim();
  const additionalStreet = (row.additional_street_name || fallbackMeta.additionalStreetName || '').trim();
  const emirate = (row.emirate || branchEmirate || fallbackMeta.emirate || 'Dubai').trim();
  const emirateCode = toEmirateIsoCode(row.emirate_code || emirate || fallbackMeta.emirateCode);
  const cityName = (branchCity || emirate || fallbackMeta.cityName || 'Dubai').trim();
  const countryCode = (row.country_code || fallbackMeta.countryCode || 'AE').trim().toUpperCase();
  const tradeLicenseNo = (row.trade_license_no || branchLicense || fallbackMeta.tradeLicenseNo || '').trim();
  const tradeLicenseAuthority = (row.trade_license_authority || fallbackMeta.tradeLicenseAuthority || 'DED Dubai').trim();
  const corporateTaxTrn = normalizeTrn(row.corporate_tax_trn || fallbackMeta.corporateTaxTrn);
  const peppolEndpointId = normalizeTrn(row.peppol_endpoint_id || fallbackMeta.peppolEndpointId || cleanTrn);
  const peppolSchemeId = (row.peppol_scheme_id || fallbackMeta.peppolSchemeId || UAE_PEPPOL_SCHEME_ID).trim();
  const nameAr = (row.arabic_name || fallbackMeta.nameAr || '').trim();
  const postalZone = (row.postal_zone || fallbackMeta.postalZone || '').trim();

  const meta: TenantTaxAndPeppolMetadata = {
    ...fallbackMeta,
    nameAr,
    corporateTaxTrn,
    tradeLicenseNo,
    tradeLicenseAuthority,
    peppolEndpointId,
    peppolSchemeId,
    streetName: streetName || '—',
    additionalStreetName: additionalStreet,
    cityName,
    postalZone,
    emirate: fallbackMeta.emirate,
    emirateCode,
    countryCode,
  };

  const seller: PeppolParty = {
    name: row.name,
    nameAr: nameAr || undefined,
    trn: cleanTrn,
    corporateTaxTrn: corporateTaxTrn || undefined,
    crn: tradeLicenseNo || undefined,
    crnSchemeId: tradeLicenseAuthority || 'TL',
    endpointId: peppolEndpointId || cleanTrn,
    endpointSchemeId: peppolSchemeId || UAE_PEPPOL_SCHEME_ID,
    address: {
      street: streetName || '—',
      additionalStreet: additionalStreet || undefined,
      city: cityName,
      state: emirateCode,
      postalCode: postalZone || undefined,
      countryCode,
    },
    contact: {
      name: row.contact_name || undefined,
      email: row.contact_email || undefined,
      phone: row.contact_phone || undefined,
    },
  };

  const streetOk = Boolean(streetName && !['-', '—', 'uae', 'n/a'].includes(streetName.toLowerCase()));
  const trnOk = isValidUaeTrn(cleanTrn);
  const emirateOk = VALID_EMIRATE_CODES.has(emirateCode);
  const endpointOk = Boolean(peppolEndpointId);

  const checks = [
    { key: 'trn', label: 'UAE VAT TRN (15 digits, 100...)', ok: trnOk, value: cleanTrn || 'Missing' },
    { key: 'street', label: 'Structured Street Address', ok: streetOk, value: streetName || 'Missing' },
    { key: 'emirate', label: 'UAE Emirate (ISO 3166-2:AE)', ok: emirateOk, value: `${emirate} (${emirateCode})` },
    { key: 'endpoint', label: 'Peppol Participant Endpoint', ok: endpointOk, value: endpointOk ? `${peppolSchemeId}:${peppolEndpointId}` : 'Missing' },
    { key: 'tradeLicense', label: 'UAE Trade License / CRN', ok: Boolean(tradeLicenseNo), value: tradeLicenseNo || 'Optional (recommended)' },
  ];

  return {
    seller,
    meta,
    readiness: {
      ready: trnOk && streetOk && emirateOk && endpointOk,
      companyName: row.name,
      trn: cleanTrn,
      peppolEndpointId,
      peppolSchemeId,
      streetName,
      emirate,
      emirateCode,
      tradeLicenseNo,
      checks,
    },
  };
}

/**
 * Loads the tenant's active UAE MoF ASP connector (both runtime config and redacted summary).
 * Falls back cleanly to the built-in UAE_MOF_SANDBOX connector if not configured yet.
 */
export async function loadActiveAspConnector(
  tx: TxClient,
  tenantId: string,
): Promise<{
  runtime: AspConnectorRuntimeConfig;
  summary: PublicAspConnectorSummary;
}> {
  const rows = await withSavepoint(
    tx,
    'peppol_load_asp_connector',
    () =>
      tx.$queryRawUnsafe<AspConnectorDbRow[]>(
        `SELECT id::text, tenant_id, provider, environment, display_name,
                api_base_url, auth_url, client_id, client_secret_enc, api_key_enc,
                peppol_participant_id, webhook_secret_prefix, auto_transmit_on_issue,
                is_active, last_health_check_at::text, last_health_status,
                last_health_message, updated_at::text
           FROM public.peppol_asp_connectors
          WHERE tenant_id = $1 AND deleted_at IS NULL AND is_active = TRUE
          ORDER BY updated_at DESC
          LIMIT 1`,
        tenantId,
      ),
    [],
  );

  const row = rows[0];
  if (!row) {
    const fallbackUrls = defaultUrlsForProvider('UAE_MOF_SANDBOX', 'SANDBOX');
    return {
      runtime: {
        id: null,
        provider: 'UAE_MOF_SANDBOX',
        environment: 'SANDBOX',
        displayName: PEPPOL_ASP_BY_ID.UAE_MOF_SANDBOX.name,
        apiBaseUrl: fallbackUrls.apiBaseUrl,
        authUrl: fallbackUrls.authUrl,
        clientId: null,
        clientSecret: null,
        apiKey: null,
        peppolParticipantId: null,
      },
      summary: {
        id: null,
        provider: 'UAE_MOF_SANDBOX',
        environment: 'SANDBOX',
        displayName: PEPPOL_ASP_BY_ID.UAE_MOF_SANDBOX.name,
        apiBaseUrl: fallbackUrls.apiBaseUrl,
        authUrl: fallbackUrls.authUrl,
        clientId: null,
        hasClientSecret: false,
        hasApiKey: false,
        peppolParticipantId: null,
        webhookSecretPrefix: null,
        webhookPath: '/api/finance/peppol/webhook/uae_mof_sandbox',
        autoTransmitOnIssue: false,
        isActive: true,
        configuredInDb: false,
        lastHealthCheckAt: null,
        lastHealthStatus: 'HEALTHY',
        lastHealthMessage: 'Built-in UAE MoF PINT-AE Sandbox Simulator ready (configure Pagero / Avalara for live ASP clearance).',
        updatedAt: null,
      },
    };
  }

  const provider: AspProviderId = isValidAspProvider(row.provider) ? row.provider : 'UAE_MOF_SANDBOX';
  const environment: AspEnvironment = row.environment === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX';

  return {
    runtime: {
      id: row.id,
      provider,
      environment,
      displayName: row.display_name,
      apiBaseUrl: row.api_base_url,
      authUrl: row.auth_url,
      clientId: row.client_id,
      clientSecret: decryptAspSecret(row.client_secret_enc),
      apiKey: decryptAspSecret(row.api_key_enc),
      peppolParticipantId: row.peppol_participant_id,
    },
    summary: {
      id: row.id,
      provider,
      environment,
      displayName: row.display_name,
      apiBaseUrl: row.api_base_url,
      authUrl: row.auth_url,
      clientId: row.client_id,
      hasClientSecret: Boolean(row.client_secret_enc),
      hasApiKey: Boolean(row.api_key_enc),
      peppolParticipantId: row.peppol_participant_id,
      webhookSecretPrefix: row.webhook_secret_prefix,
      webhookPath: `/api/finance/peppol/webhook/${provider.toLowerCase()}`,
      autoTransmitOnIssue: row.auto_transmit_on_issue,
      isActive: row.is_active,
      configuredInDb: true,
      lastHealthCheckAt: row.last_health_check_at,
      lastHealthStatus: row.last_health_status,
      lastHealthMessage: row.last_health_message,
      updatedAt: row.updated_at,
    },
  };
}

export interface UpsertAspConnectorInput {
  provider: AspProviderId;
  environment: AspEnvironment;
  displayName?: string;
  apiBaseUrl?: string;
  authUrl?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  apiKey?: string | null;
  clearSecrets?: boolean;
  peppolParticipantId?: string | null;
  autoTransmitOnIssue?: boolean;
}

/**
 * Creates or updates the tenant's active UAE MoF ASP connector.
 * Returns `oneTimeWebhookSecret` only when newly created.
 */
export async function upsertActiveAspConnector(
  tx: TxClient,
  tenantId: string,
  userId: string,
  input: UpsertAspConnectorInput,
): Promise<{ summary: PublicAspConnectorSummary; oneTimeWebhookSecret: string | null }> {
  const spec = PEPPOL_ASP_BY_ID[input.provider];
  const defaults = defaultUrlsForProvider(input.provider, input.environment);
  const apiBaseUrl = (input.apiBaseUrl ?? '').trim() || defaults.apiBaseUrl;
  const authUrl = input.authUrl !== undefined ? (input.authUrl || null) : defaults.authUrl;
  const displayName = (input.displayName ?? '').trim() || `${spec.name} (${input.environment})`;

  const existingRows = await tx.$queryRawUnsafe<AspConnectorDbRow[]>(
    `SELECT id::text, tenant_id, provider, environment, display_name,
            api_base_url, auth_url, client_id, client_secret_enc, api_key_enc,
            peppol_participant_id, webhook_secret_prefix, auto_transmit_on_issue,
            is_active, last_health_check_at::text, last_health_status,
            last_health_message, updated_at::text
       FROM public.peppol_asp_connectors
      WHERE tenant_id = $1 AND deleted_at IS NULL AND is_active = TRUE
      LIMIT 1`,
    tenantId,
  );
  const existing = existingRows[0];

  if (!existing) {
    const id = randomUUID();
    const wh = generateAspWebhookSecret();
    const clientSecretEnc = encryptAspSecret(input.clientSecret);
    const apiKeyEnc = encryptAspSecret(input.apiKey);

    await tx.$executeRawUnsafe(
      `INSERT INTO public.peppol_asp_connectors (
        id, tenant_id, provider, environment, display_name,
        api_base_url, auth_url, client_id, client_secret_enc, api_key_enc,
        peppol_participant_id, webhook_secret_hash, webhook_secret_prefix,
        auto_transmit_on_issue, is_active, last_health_status, created_by
      ) VALUES (
        $1::uuid, $2, $3, $4, $5,
        $6, $7, $8, $9, $10,
        $11, $12, $13,
        $14, TRUE, $15, $16
      )`,
      id,
      tenantId,
      input.provider,
      input.environment,
      displayName,
      apiBaseUrl,
      authUrl,
      input.clientId?.trim() || null,
      clientSecretEnc,
      apiKeyEnc,
      input.peppolParticipantId?.trim() || null,
      wh.keyHash,
      wh.keyPrefix,
      Boolean(input.autoTransmitOnIssue),
      input.provider === 'UAE_MOF_SANDBOX' ? 'HEALTHY' : 'UNVERIFIED',
      userId,
    );

    const loaded = await loadActiveAspConnector(tx, tenantId);
    return { summary: loaded.summary, oneTimeWebhookSecret: wh.plainKey };
  }

  // Preserve stored encrypted secrets unless explicitly replaced or cleared, or if provider changed
  const providerChanged = existing.provider !== input.provider;
  const nextClientSecretEnc = input.clearSecrets
    ? null
    : input.clientSecret && input.clientSecret.trim()
      ? encryptAspSecret(input.clientSecret)
      : providerChanged
        ? null
        : existing.client_secret_enc;

  const nextApiKeyEnc = input.clearSecrets
    ? null
    : input.apiKey && input.apiKey.trim()
      ? encryptAspSecret(input.apiKey)
      : providerChanged
        ? null
        : existing.api_key_enc;

  await tx.$executeRawUnsafe(
    `UPDATE public.peppol_asp_connectors
        SET provider = $3,
            environment = $4,
            display_name = $5,
            api_base_url = $6,
            auth_url = $7,
            client_id = $8,
            client_secret_enc = $9,
            api_key_enc = $10,
            peppol_participant_id = $11,
            auto_transmit_on_issue = $12,
            last_health_status = CASE WHEN $3 = 'UAE_MOF_SANDBOX' THEN 'HEALTHY' ELSE 'UNVERIFIED' END,
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2`,
    existing.id,
    tenantId,
    input.provider,
    input.environment,
    displayName,
    apiBaseUrl,
    authUrl,
    input.clientId !== undefined ? input.clientId?.trim() || null : existing.client_id,
    nextClientSecretEnc,
    nextApiKeyEnc,
    input.peppolParticipantId !== undefined
      ? input.peppolParticipantId?.trim() || null
      : existing.peppol_participant_id,
    input.autoTransmitOnIssue !== undefined ? Boolean(input.autoTransmitOnIssue) : existing.auto_transmit_on_issue,
  );

  const loaded = await loadActiveAspConnector(tx, tenantId);
  return { summary: loaded.summary, oneTimeWebhookSecret: null };
}

export async function rotateAspWebhookSecret(
  tx: TxClient,
  tenantId: string,
  userId: string,
): Promise<{ summary: PublicAspConnectorSummary; oneTimeWebhookSecret: string }> {
  const loaded = await loadActiveAspConnector(tx, tenantId);
  if (!loaded.summary.id) {
    const created = await upsertActiveAspConnector(tx, tenantId, userId, {
      provider: 'UAE_MOF_SANDBOX',
      environment: 'SANDBOX',
    });
    return {
      summary: created.summary,
      oneTimeWebhookSecret: created.oneTimeWebhookSecret ?? '',
    };
  }
  const wh = generateAspWebhookSecret();
  await tx.$executeRawUnsafe(
    `UPDATE public.peppol_asp_connectors
        SET webhook_secret_hash = $3,
            webhook_secret_prefix = $4,
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2`,
    loaded.summary.id,
    tenantId,
    wh.keyHash,
    wh.keyPrefix,
  );
  const refreshed = await loadActiveAspConnector(tx, tenantId);
  return { summary: refreshed.summary, oneTimeWebhookSecret: wh.plainKey };
}

export async function recordAspHealthCheck(
  tx: TxClient,
  tenantId: string,
  connectorId: string | null,
  status: string,
  message: string,
): Promise<void> {
  if (!connectorId) return;
  await withSavepoint(
    tx,
    'peppol_record_health',
    () =>
      tx.$executeRawUnsafe(
        `UPDATE public.peppol_asp_connectors
            SET last_health_check_at = NOW(),
                last_health_status = $3,
                last_health_message = $4,
                updated_at = NOW()
          WHERE id = $1::uuid AND tenant_id = $2`,
        connectorId,
        tenantId,
        status,
        message.slice(0, 500),
      ),
    0,
  );
}

// ── Transmission Recording & Status Tracking ─────────────────────────────────

export interface RecordTransmissionInput {
  connectorId: string | null;
  sourceTable: string;
  sourceId: string;
  documentNumber: string;
  documentTypeCode: PeppolInvoiceTypeCode;
  precedingInvoiceNumber?: string | null;
  submissionId: string;
  aspProvider: string;
  aspEnvironment: string;
  aspDocumentId: string | null;
  ftaClearanceId: string | null;
  peppolStatus: PeppolTransmissionStatus;
  ftaStatus: FtaClearanceStatus;
  sellerTrn: string;
  buyerName: string;
  buyerTrn?: string | null;
  currency: string;
  taxableAmount: number;
  vatAmount: number;
  totalAmount: number;
  xmlSha256: string;
  qrCodeBase64?: string | null;
  validationWarnings: string[];
  gatewayResponseNote: string;
  errorDetails: string | null;
  transmittedAt: string;
  ftaClearedAt: string | null;
  actorUserId: string;
}

export async function recordPeppolTransmission(
  tx: TxClient,
  tenantId: string,
  input: RecordTransmissionInput,
): Promise<string> {
  const id = randomUUID();
  const initialHistory: PeppolStatusHistoryEntry[] = [
    {
      at: input.transmittedAt,
      peppolStatus: input.peppolStatus,
      ftaStatus: input.ftaStatus,
      actor: input.actorUserId || 'system',
      note: input.gatewayResponseNote,
    },
  ];

  await withSavepoint(
    tx,
    'peppol_insert_transmission',
    () =>
      tx.$executeRawUnsafe(
        `INSERT INTO public.peppol_transmissions (
          id, tenant_id, connector_id, source_table, source_id,
          document_number, document_type_code, preceding_invoice_number,
          submission_id, asp_provider, asp_environment, asp_document_id,
          fta_clearance_id, peppol_status, fta_status,
          seller_trn, buyer_name, buyer_trn, currency,
          taxable_amount, vat_amount, total_amount,
          xml_sha256, qr_code_base64, validation_warnings, status_history,
          gateway_response_note, error_details, transmitted_at, fta_cleared_at, created_by
        ) VALUES (
          $1::uuid, $2, $3::uuid, $4, $5,
          $6, $7, $8,
          $9, $10, $11, $12,
          $13, $14, $15,
          $16, $17, $18, $19,
          $20, $21, $22,
          $23, $24, $25::jsonb, $26::jsonb,
          $27, $28, $29::timestamptz, $30::timestamptz, $31
        )`,
        id,
        tenantId,
        input.connectorId,
        input.sourceTable,
        input.sourceId,
        input.documentNumber,
        input.documentTypeCode,
        input.precedingInvoiceNumber ?? null,
        input.submissionId,
        input.aspProvider,
        input.aspEnvironment,
        input.aspDocumentId,
        input.ftaClearanceId,
        input.peppolStatus,
        input.ftaStatus,
        input.sellerTrn,
        input.buyerName,
        input.buyerTrn || null,
        input.currency,
        input.taxableAmount,
        input.vatAmount,
        input.totalAmount,
        input.xmlSha256,
        input.qrCodeBase64 ?? null,
        JSON.stringify(input.validationWarnings ?? []),
        JSON.stringify(initialHistory),
        input.gatewayResponseNote,
        input.errorDetails,
        input.transmittedAt,
        input.ftaClearedAt,
        input.actorUserId || 'system',
      ),
    0,
  );

  // Sync status receipt back into source invoice payload when applicable
  const receiptPayload = JSON.stringify({
    peppolTransmissionId: id,
    peppolStatus: input.peppolStatus,
    ftaStatus: input.ftaStatus,
    ftaClearanceId: input.ftaClearanceId,
    aspDocumentId: input.aspDocumentId,
    peppolSubmissionId: input.submissionId,
    peppolDigestHash: input.xmlSha256,
    qrCodeBase64: input.qrCodeBase64,
    peppolTransmittedAt: input.transmittedAt,
    ftaClearedAt: input.ftaClearedAt,
    aspProvider: input.aspProvider,
    aspEnvironment: input.aspEnvironment,
  });

  if (input.sourceTable === 'FINANCE_INVOICE') {
    await withSavepoint(
      tx,
      'peppol_persist_fi',
      () =>
        tx.$executeRawUnsafe(
          `UPDATE finance_invoices
              SET source_payload = COALESCE(source_payload, '{}'::jsonb) || $3::jsonb,
                  updated_at = NOW()
            WHERE id = $1::uuid AND tenant_id = $2`,
          input.sourceId,
          tenantId,
          receiptPayload,
        ),
      0,
    );
  } else if (input.sourceTable === 'RENTAL_INVOICE' || input.sourceTable === 'RENTAL_CREDIT_NOTE') {
    await withSavepoint(
      tx,
      'peppol_persist_mirrored_rac',
      () =>
        tx.$executeRawUnsafe(
          `UPDATE finance_invoices
              SET source_payload = COALESCE(source_payload, '{}'::jsonb) || $3::jsonb,
                  updated_at = NOW()
            WHERE tenant_id = $2
              AND module_source = 'RENTAL'
              AND reference_id::text = $1
              AND deleted_at IS NULL`,
          input.sourceId,
          tenantId,
          receiptPayload,
        ),
      0,
    );
  }

  // Immutable VAT/PEPPOL audit log entry
  await withSavepoint(
    tx,
    'peppol_vat_audit_log',
    () =>
      tx.$executeRawUnsafe(
        `INSERT INTO finance_vat_audit_logs (
          id, tenant_id, action, entity_type, entity_id, details, performed_by, created_at
        ) VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7, NOW())`,
        randomUUID(),
        tenantId,
        'PEPPOL_TRANSMIT',
        input.sourceTable,
        input.sourceId,
        JSON.stringify({
          transmissionId: id,
          invoiceNumber: input.documentNumber,
          invoiceTypeCode: input.documentTypeCode,
          precedingInvoiceNumber: input.precedingInvoiceNumber ?? null,
          submissionId: input.submissionId,
          aspDocumentId: input.aspDocumentId,
          ftaClearanceId: input.ftaClearanceId,
          peppolStatus: input.peppolStatus,
          ftaStatus: input.ftaStatus,
          aspProvider: input.aspProvider,
          aspEnvironment: input.aspEnvironment,
          digestHash: input.xmlSha256,
          gatewayResponseNote: input.gatewayResponseNote,
          transmittedAt: input.transmittedAt,
        }),
        input.actorUserId || 'system',
      ),
    0,
  );

  return id;
}

export async function applyTransmissionStatusUpdate(
  tx: TxClient,
  tenantId: string,
  row: PeppolTransmissionRow,
  update: {
    peppolStatus: PeppolTransmissionStatus;
    ftaStatus: FtaClearanceStatus;
    ftaClearanceId: string | null;
    ftaClearedAt: string | null;
    note: string;
    errorDetails: string | null;
    actor: string;
  },
): Promise<PeppolTransmissionRow | null> {
  const existingHistory = Array.isArray(row.status_history)
    ? (row.status_history as PeppolStatusHistoryEntry[])
    : [];
  const nextHistory: PeppolStatusHistoryEntry[] = [
    ...existingHistory.slice(-24),
    {
      at: new Date().toISOString(),
      peppolStatus: update.peppolStatus,
      ftaStatus: update.ftaStatus,
      actor: update.actor,
      note: update.note,
    },
  ];

  const effectiveClearanceId = update.ftaClearanceId || row.fta_clearance_id;
  const effectiveClearedAt =
    update.ftaStatus === 'CLEARED' ? update.ftaClearedAt || row.fta_cleared_at || new Date().toISOString() : row.fta_cleared_at;

  const updatedRows = await tx.$queryRawUnsafe<PeppolTransmissionRow[]>(
    `UPDATE public.peppol_transmissions
        SET peppol_status = $3,
            fta_status = $4,
            fta_clearance_id = $5,
            fta_cleared_at = $6::timestamptz,
            gateway_response_note = $7,
            error_details = $8,
            status_history = $9::jsonb,
            last_polled_at = NOW(),
            updated_at = NOW()
      WHERE id = $1::uuid AND tenant_id = $2
      RETURNING *`,
    row.id,
    tenantId,
    update.peppolStatus,
    update.ftaStatus,
    effectiveClearanceId,
    effectiveClearedAt,
    update.note,
    update.errorDetails,
    JSON.stringify(nextHistory),
  );

  // Mirror updated status back onto finance_invoices.source_payload
  if (row.source_table === 'FINANCE_INVOICE') {
    const patch = JSON.stringify({
      peppolStatus: update.peppolStatus,
      ftaStatus: update.ftaStatus,
      ftaClearanceId: effectiveClearanceId,
      ftaClearedAt: effectiveClearedAt,
    });
    await withSavepoint(
      tx,
      'peppol_sync_fi_status',
      () =>
        tx.$executeRawUnsafe(
          `UPDATE finance_invoices
              SET source_payload = COALESCE(source_payload, '{}'::jsonb) || $3::jsonb,
                  updated_at = NOW()
            WHERE id = $1::uuid AND tenant_id = $2`,
          row.source_id,
          tenantId,
          patch,
        ),
      0,
    );
  }

  return updatedRows[0] ?? null;
}

export async function listPeppolTransmissionsWithQueue(
  tx: TxClient,
  tenantId: string,
  filters: {
    documentType?: string | null;
    ftaStatus?: string | null;
    search?: string | null;
    limit?: number;
  } = {},
) {
  const limit = Math.min(100, Math.max(1, filters.limit ?? 50));
  let where = `WHERE tenant_id = $1`;
  const params: unknown[] = [tenantId];
  let pi = 2;

  if (filters.documentType && filters.documentType !== 'ALL') {
    where += ` AND document_type_code = $${pi++}`;
    params.push(filters.documentType);
  }
  if (filters.ftaStatus && filters.ftaStatus !== 'ALL') {
    where += ` AND fta_status = $${pi++}`;
    params.push(filters.ftaStatus);
  }
  if (filters.search && filters.search.trim()) {
    where += ` AND (document_number ILIKE $${pi} OR buyer_name ILIKE $${pi} OR submission_id ILIKE $${pi} OR COALESCE(fta_clearance_id, '') ILIKE $${pi})`;
    params.push(`%${filters.search.trim()}%`);
    pi++;
  }

  const transmissions = await withSavepoint(
    tx,
    'peppol_list_transmissions',
    () =>
      tx.$queryRawUnsafe<PeppolTransmissionRow[]>(
        `SELECT * FROM public.peppol_transmissions
          ${where}
          ORDER BY transmitted_at DESC
          LIMIT $${pi}`,
        ...params,
        limit,
      ),
    [],
  );

  const summaryRows = await withSavepoint(
    tx,
    'peppol_summary_counts',
    () =>
      tx.$queryRawUnsafe<
        Array<{
          total: string;
          cleared: string;
          reported: string;
          pending: string;
          rejected: string;
          invoices_380: string;
          credit_notes_381: string;
          debit_notes_383: string;
          total_vat_aed: string;
        }>
      >(
        `SELECT
           COUNT(*)::text AS total,
           COUNT(*) FILTER (WHERE fta_status = 'CLEARED')::text AS cleared,
           COUNT(*) FILTER (WHERE fta_status = 'REPORTED')::text AS reported,
           COUNT(*) FILTER (WHERE fta_status = 'PENDING')::text AS pending,
           COUNT(*) FILTER (WHERE fta_status IN ('REJECTED', 'ERROR'))::text AS rejected,
           COUNT(*) FILTER (WHERE document_type_code = '380')::text AS invoices_380,
           COUNT(*) FILTER (WHERE document_type_code = '381')::text AS credit_notes_381,
           COUNT(*) FILTER (WHERE document_type_code = '383')::text AS debit_notes_383,
           COALESCE(SUM(vat_amount) FILTER (WHERE fta_status = 'CLEARED'), 0)::text AS total_vat_aed
         FROM public.peppol_transmissions
        WHERE tenant_id = $1`,
        tenantId,
      ),
    [],
  );

  // Recent Finance Invoices & Credit Notes not yet CLEARED (for 1-click dispatch queue)
  const readyInvoices = await withSavepoint(
    tx,
    'peppol_ready_invoices',
    () =>
      tx.$queryRawUnsafe<
        Array<{
          id: string;
          document_number: string;
          document_type_code: string;
          source_table: string;
          buyer_name: string;
          buyer_trn: string | null;
          issue_date: string | null;
          currency: string;
          vat_amount: string | number;
          total_amount: string | number;
          preceding_invoice_no: string | null;
          latest_fta_status: string | null;
        }>
      >(
        `SELECT fi.id::text AS id,
                fi.invoice_number AS document_number,
                '380' AS document_type_code,
                'FINANCE_INVOICE' AS source_table,
                COALESCE(fi.client_name, 'Customer') AS buyer_name,
                fi.customer_trn AS buyer_trn,
                fi.issue_date::text AS issue_date,
                COALESCE(fi.currency, 'AED') AS currency,
                COALESCE(fi.vat_amount, 0) AS vat_amount,
                COALESCE(fi.total_amount, 0) AS total_amount,
                NULL::text AS preceding_invoice_no,
                (
                  SELECT pt.fta_status
                    FROM public.peppol_transmissions pt
                   WHERE pt.tenant_id = fi.tenant_id
                     AND pt.source_id = fi.id::text
                   ORDER BY pt.transmitted_at DESC
                   LIMIT 1
                ) AS latest_fta_status
           FROM finance_invoices fi
          WHERE fi.tenant_id = $1
            AND fi.deleted_at IS NULL
          ORDER BY fi.created_at DESC
          LIMIT 25`,
        tenantId,
      ),
    [],
  );

  const readyCreditNotes = await withSavepoint(
    tx,
    'peppol_ready_credit_notes',
    () =>
      tx.$queryRawUnsafe<
        Array<{
          id: string;
          document_number: string;
          document_type_code: string;
          source_table: string;
          buyer_name: string;
          buyer_trn: string | null;
          issue_date: string | null;
          currency: string;
          vat_amount: string | number;
          total_amount: string | number;
          preceding_invoice_no: string | null;
          latest_fta_status: string | null;
        }>
      >(
        `SELECT cn.id::text AS id,
                cn.cn_number AS document_number,
                '381' AS document_type_code,
                'CREDIT_NOTE' AS source_table,
                COALESCE(cn.client_name, 'Customer') AS buyer_name,
                cn.client_trn AS buyer_trn,
                cn.issue_date::text AS issue_date,
                COALESCE(cn.currency, 'AED') AS currency,
                COALESCE(cn.vat_amount, 0) AS vat_amount,
                COALESCE(cn.total_amount, 0) AS total_amount,
                cn.original_invoice_no AS preceding_invoice_no,
                (
                  SELECT pt.fta_status
                    FROM public.peppol_transmissions pt
                   WHERE pt.tenant_id = cn.tenant_id
                     AND pt.source_id = cn.id::text
                   ORDER BY pt.transmitted_at DESC
                   LIMIT 1
                ) AS latest_fta_status
           FROM finance_credit_notes cn
          WHERE cn.tenant_id = $1
            AND cn.deleted_at IS NULL
            AND cn.status IN ('ISSUED', 'APPLIED', 'REFUNDED')
          ORDER BY cn.created_at DESC
          LIMIT 25`,
        tenantId,
      ),
    [],
  );

  const s = summaryRows[0];
  return {
    transmissions,
    summary: {
      total: Number(s?.total ?? 0),
      cleared: Number(s?.cleared ?? 0),
      reported: Number(s?.reported ?? 0),
      pending: Number(s?.pending ?? 0),
      rejected: Number(s?.rejected ?? 0),
      invoices380: Number(s?.invoices_380 ?? 0),
      creditNotes381: Number(s?.credit_notes_381 ?? 0),
      debitNotes383: Number(s?.debit_notes_383 ?? 0),
      totalVatAed: Number(s?.total_vat_aed ?? 0),
    },
    dispatchQueue: [...readyInvoices, ...readyCreditNotes].filter((item) => item.latest_fta_status !== 'CLEARED'),
  };
}
