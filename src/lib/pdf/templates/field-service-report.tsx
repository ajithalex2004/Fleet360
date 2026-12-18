/**
 * Branded Server-Side Field Service Report (FSR) PDF Template.
 * Rendered to binary PDF via `renderPdf(createElement(FieldServiceReportPdf, { data, lang }))`.
 */

import React from 'react';
import { Document, Page, View, Text, Image, StyleSheet } from '@react-pdf/renderer';
import type { Lang } from '../theme';
import { colors, spacing, typography, fontFor, dirFor } from '../theme';
import { sanitizePdfImageSource } from '@/lib/service-tickets/fsr-helpers';
import { formatAbuDhabiDateTime } from '@/lib/time/abu-dhabi';

export interface FsrPdfChecklistItem {
  label: string;
  type: string;
  value: boolean | string | number | null;
  notes?: string | null;
}

export interface FsrPdfChecklistRun {
  templateName: string;
  checklistType: string;
  status: 'IN_PROGRESS' | 'PASSED' | 'FAILED';
  completedByName?: string | null;
  completedAt?: string | null;
  items: FsrPdfChecklistItem[];
}

export interface FsrPdfPartUsed {
  sku: string;
  name: string;
  qty: number;
  uom: string;
  serialNumber?: string | null;
  warehouseName?: string | null;
  coveredByContract: boolean;
  billableAmount: number;
  currency: string;
}

export interface FieldServiceReportPdfData {
  id: string;
  reportNumber: string;
  createdAt: string;
  signedAt: string | null;
  vendor: {
    name: string;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
  };
  ticket: {
    id: string;
    readableId: string | null;
    title: string;
    ticketType: string;
    priority: string;
    status: string;
    customerName?: string | null;
    siteName?: string | null;
    siteAddress?: string | null;
    assetTag?: string | null;
    vehicleRef?: string | null;
  };
  visit?: {
    visitNumber: number;
    status: string;
    arrivedAt?: string | null;
    completedAt?: string | null;
    actualTravelMins: number;
    actualWorkMins: number;
    crewNames: string[];
  } | null;
  workPerformed: string;
  rootCauseCode?: string | null;
  remedyCode?: string | null;
  recommendations?: string | null;
  checklists: FsrPdfChecklistRun[];
  partsUsed?: FsrPdfPartUsed[];
  beforePhotoUrls: string[];
  afterPhotoUrls: string[];
  customerSignerName?: string | null;
  customerSignerTitle?: string | null;
  customerSignatureUrl?: string | null;
  technicianSignatureUrl?: string | null;
  leadTechnicianName?: string | null;
}

const s = StyleSheet.create({
  page: {
    paddingTop: spacing.xxl,
    paddingBottom: 48,
    paddingHorizontal: spacing.xxl,
    fontSize: typography.small,
    color: colors.text,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingBottom: spacing.lg,
    marginBottom: spacing.xl,
    borderBottomWidth: 2,
    borderBottomColor: colors.primary,
    borderBottomStyle: 'solid',
  },
  brandCol: { flexDirection: 'column', maxWidth: '58%' },
  brandName: { fontSize: typography.h2, fontWeight: 'bold', color: colors.primary },
  brandSub: { fontSize: typography.micro, color: colors.textMuted, marginTop: spacing.xs },
  metaCol: { flexDirection: 'column', alignItems: 'flex-end', maxWidth: '40%' },
  docTitle: { fontSize: typography.h3, fontWeight: 'bold', color: colors.primary, letterSpacing: 0.6 },
  reportNo: { fontSize: typography.large, fontWeight: 'bold', color: colors.text, marginTop: spacing.xs },
  badgeSigned: {
    marginTop: spacing.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    backgroundColor: '#dcfce7',
    color: '#166534',
    fontSize: typography.micro,
    fontWeight: 'bold',
  },
  badgeDraft: {
    marginTop: spacing.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    backgroundColor: '#fef3c7',
    color: '#92400e',
    fontSize: typography.micro,
    fontWeight: 'bold',
  },
  section: { marginBottom: spacing.lg },
  sectionTitle: {
    fontSize: typography.small,
    fontWeight: 'bold',
    color: colors.primary,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: spacing.sm,
  },
  card: {
    padding: spacing.md,
    backgroundColor: colors.offwhite,
    borderWidth: 1,
    borderColor: colors.border,
    borderStyle: 'solid',
    borderRadius: 4,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  gridCell: { width: '50%', paddingVertical: 3, paddingRight: spacing.md },
  label: { fontSize: typography.micro, color: colors.textMuted, textTransform: 'uppercase' },
  value: { fontSize: typography.small, color: colors.text, fontWeight: 'bold', marginTop: 1 },
  prose: { fontSize: typography.small, color: colors.text, lineHeight: 1.5 },
  codeRow: { flexDirection: 'row', marginTop: spacing.md, gap: spacing.lg },
  codePill: {
    flex: 1,
    padding: spacing.sm,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.border,
    borderStyle: 'solid',
    borderRadius: 3,
  },
  tableHeader: {
    flexDirection: 'row',
    backgroundColor: colors.primary,
    color: colors.white,
    paddingVertical: 5,
    paddingHorizontal: 6,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  tableHeaderText: { fontSize: typography.micro, fontWeight: 'bold', color: colors.white },
  tableRow: {
    flexDirection: 'row',
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    borderBottomStyle: 'solid',
  },
  tableRowAlt: { backgroundColor: colors.rowAlt },
  colItem: { width: '58%', paddingRight: 6 },
  colVal: { width: '20%', paddingRight: 6, fontWeight: 'bold' },
  colNotes: { width: '22%', color: colors.textMuted },
  checklistHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  checklistTitle: { fontSize: typography.small, fontWeight: 'bold', color: colors.text },
  statusPass: { fontSize: typography.micro, fontWeight: 'bold', color: colors.success },
  statusFail: { fontSize: typography.micro, fontWeight: 'bold', color: colors.danger },
  statusPending: { fontSize: typography.micro, fontWeight: 'bold', color: colors.warning },
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  photoWrap: {
    width: '30%',
    borderWidth: 1,
    borderColor: colors.border,
    borderStyle: 'solid',
    borderRadius: 4,
    padding: 4,
    backgroundColor: colors.white,
  },
  photoImg: { width: '100%', height: 84, objectFit: 'contain' },
  photoCap: { fontSize: typography.micro, color: colors.textMuted, marginTop: 3, textAlign: 'center' },
  sigGrid: { flexDirection: 'row', gap: spacing.xl, marginTop: spacing.sm },
  sigBox: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderStyle: 'solid',
    borderRadius: 4,
    padding: spacing.md,
    backgroundColor: colors.white,
  },
  sigImageWrap: {
    height: 64,
    justifyContent: 'center',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    borderBottomStyle: 'solid',
    marginBottom: spacing.sm,
  },
  sigImg: { maxHeight: 58, maxWidth: 180, objectFit: 'contain' },
  sigPlaceholder: { fontSize: typography.micro, color: colors.textSubtle },
  footer: {
    position: 'absolute',
    bottom: spacing.lg,
    left: spacing.xxl,
    right: spacing.xxl,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    borderTopStyle: 'solid',
  },
  footerText: { fontSize: typography.micro, color: colors.textSubtle },
});

function formatChecklistValue(v: boolean | string | number | null): string {
  if (v === true) return 'PASS / YES';
  if (v === false) return 'FAIL / NO';
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
}

export function FieldServiceReportPdf({
  data,
  lang = 'en',
}: {
  data: FieldServiceReportPdfData;
  lang?: Lang;
}) {
  const font = fontFor(lang);
  const dir = dirFor(lang);
  const isAr = lang === 'ar';

  const customerSig = sanitizePdfImageSource(data.customerSignatureUrl);
  const techSig = sanitizePdfImageSource(data.technicianSignatureUrl);
  const validBefore = data.beforePhotoUrls.map(sanitizePdfImageSource).filter((u): u is string => Boolean(u)).slice(0, 6);
  const validAfter = data.afterPhotoUrls.map(sanitizePdfImageSource).filter((u): u is string => Boolean(u)).slice(0, 6);

  const ticketRef = data.ticket.readableId || data.ticket.id.slice(0, 8);
  const isSigned = Boolean(data.signedAt || customerSig);

  return (
    <Document
      title={`Field Service Report ${data.reportNumber}`}
      author={data.vendor.name}
      creator="Fleet360 Field Service Management"
    >
      <Page size="A4" style={[s.page, { fontFamily: font, direction: dir }]}>
        {/* Header */}
        <View style={s.header}>
          <View style={s.brandCol}>
            <Text style={[s.brandName, { fontFamily: font }]}>{data.vendor.name}</Text>
            {(data.vendor.address || data.vendor.phone || data.vendor.email) && (
              <Text style={[s.brandSub, { fontFamily: font }]}>
                {[data.vendor.address, data.vendor.phone, data.vendor.email].filter(Boolean).join('  ·  ')}
              </Text>
            )}
          </View>
          <View style={s.metaCol}>
            <Text style={[s.docTitle, { fontFamily: font }]}>
              {isAr ? 'تقرير الخدمة الميدانية' : 'FIELD SERVICE REPORT'}
            </Text>
            <Text style={[s.reportNo, { fontFamily: font }]}>{data.reportNumber}</Text>
            <Text style={[s.brandSub, { fontFamily: font }]}>
              {formatAbuDhabiDateTime(data.signedAt ?? data.createdAt)}
            </Text>
            <Text style={isSigned ? s.badgeSigned : s.badgeDraft}>
              {isSigned
                ? isAr
                  ? 'موقع ومعتمد'
                  : 'SIGNED & VERIFIED'
                : isAr
                  ? 'بانتظار التوقيع'
                  : 'AWAITING SIGNATURE'}
            </Text>
          </View>
        </View>

        {/* Work Order & Site Metadata */}
        <View style={s.section}>
          <Text style={[s.sectionTitle, { fontFamily: font }]}>
            {isAr ? 'تفاصيل أمر العمل والموقع' : 'Work Order & Site Summary'}
          </Text>
          <View style={s.card}>
            <View style={s.grid}>
              <View style={s.gridCell}>
                <Text style={s.label}>Work Order</Text>
                <Text style={s.value}>
                  {ticketRef} — {data.ticket.title}
                </Text>
              </View>
              <View style={s.gridCell}>
                <Text style={s.label}>Service Type / Priority</Text>
                <Text style={s.value}>
                  {data.ticket.ticketType} · {data.ticket.priority} ({data.ticket.status})
                </Text>
              </View>
              {data.ticket.customerName && (
                <View style={s.gridCell}>
                  <Text style={s.label}>Customer</Text>
                  <Text style={s.value}>{data.ticket.customerName}</Text>
                </View>
              )}
              {(data.ticket.siteName || data.ticket.siteAddress) && (
                <View style={s.gridCell}>
                  <Text style={s.label}>Service Location</Text>
                  <Text style={s.value}>
                    {[data.ticket.siteName, data.ticket.siteAddress].filter(Boolean).join(' — ')}
                  </Text>
                </View>
              )}
              {(data.ticket.assetTag || data.ticket.vehicleRef) && (
                <View style={s.gridCell}>
                  <Text style={s.label}>Equipment / Vehicle</Text>
                  <Text style={s.value}>
                    {[data.ticket.assetTag, data.ticket.vehicleRef].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              )}
              {data.visit && (
                <View style={s.gridCell}>
                  <Text style={s.label}>Field Visit &amp; Crew</Text>
                  <Text style={s.value}>
                    Visit #{data.visit.visitNumber} ({data.visit.actualWorkMins}m work / {data.visit.actualTravelMins}m travel)
                    {data.visit.crewNames.length > 0 ? ` — ${data.visit.crewNames.join(', ')}` : ''}
                  </Text>
                </View>
              )}
            </View>
          </View>
        </View>

        {/* Work Performed & Diagnostic Codes */}
        <View style={s.section}>
          <Text style={[s.sectionTitle, { fontFamily: font }]}>
            {isAr ? 'ملخص الأعمال المنفذة' : 'Work Performed & Technical Findings'}
          </Text>
          <View style={s.card}>
            <Text style={[s.prose, { fontFamily: font }]}>{data.workPerformed}</Text>
            {(data.rootCauseCode || data.remedyCode) && (
              <View style={s.codeRow}>
                <View style={s.codePill}>
                  <Text style={s.label}>Root Cause Code</Text>
                  <Text style={s.value}>{(data.rootCauseCode || '—').replace(/_/g, ' ')}</Text>
                </View>
                <View style={s.codePill}>
                  <Text style={s.label}>Remedy / Action Code</Text>
                  <Text style={s.value}>{(data.remedyCode || '—').replace(/_/g, ' ')}</Text>
                </View>
              </View>
            )}
            {data.recommendations && (
              <View style={{ marginTop: spacing.md }}>
                <Text style={s.label}>Technician Recommendations / Follow-Up</Text>
                <Text style={[s.prose, { marginTop: 2, fontFamily: font }]}>{data.recommendations}</Text>
              </View>
            )}
          </View>
        </View>

        {/* Digital Checklist Verification Runs */}
        {data.checklists.length > 0 && (
          <View style={s.section}>
            <Text style={[s.sectionTitle, { fontFamily: font }]}>
              {isAr ? 'قوائم التحقق الميدانية' : 'Digital SOP & Safety Checklists'}
            </Text>
            {data.checklists.map((run, rIdx) => (
              <View key={rIdx} style={{ marginBottom: spacing.md }} wrap={false}>
                <View style={s.checklistHeader}>
                  <Text style={s.checklistTitle}>
                    {run.templateName} ({run.checklistType.replace(/_/g, ' ')})
                  </Text>
                  <Text
                    style={
                      run.status === 'PASSED'
                        ? s.statusPass
                        : run.status === 'FAILED'
                          ? s.statusFail
                          : s.statusPending
                    }
                  >
                    {run.status}
                    {run.completedByName ? ` · ${run.completedByName}` : ''}
                  </Text>
                </View>
                <View style={s.tableHeader}>
                  <Text style={[s.tableHeaderText, s.colItem]}>Inspection Point</Text>
                  <Text style={[s.tableHeaderText, s.colVal]}>Result</Text>
                  <Text style={[s.tableHeaderText, s.colNotes]}>Notes</Text>
                </View>
                {run.items.map((item, iIdx) => (
                  <View key={iIdx} style={[s.tableRow, iIdx % 2 === 1 ? s.tableRowAlt : {}]}>
                    <Text style={s.colItem}>{item.label}</Text>
                    <Text style={s.colVal}>{formatChecklistValue(item.value)}</Text>
                    <Text style={s.colNotes}>{item.notes || '—'}</Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        )}

        {/* Spare Parts & Materials Consumed */}
        {data.partsUsed && data.partsUsed.length > 0 && (
          <View style={s.section} wrap={false}>
            <Text style={[s.sectionTitle, { fontFamily: font }]}>
              {isAr ? 'قطع الغيار والمواد المستخدمة' : 'Spare Parts & Materials Consumed'}
            </Text>
            <View style={s.tableHeader}>
              <Text style={[s.tableHeaderText, { width: '18%' }]}>SKU</Text>
              <Text style={[s.tableHeaderText, { width: '36%' }]}>Part / Serial No.</Text>
              <Text style={[s.tableHeaderText, { width: '14%' }]}>Qty</Text>
              <Text style={[s.tableHeaderText, { width: '16%' }]}>Coverage</Text>
              <Text style={[s.tableHeaderText, { width: '16%', textAlign: 'right' }]}>Billable</Text>
            </View>
            {data.partsUsed.map((part, pIdx) => (
              <View key={pIdx} style={[s.tableRow, pIdx % 2 === 1 ? s.tableRowAlt : {}]}>
                <Text style={{ width: '18%', fontWeight: 'bold' }}>{part.sku}</Text>
                <Text style={{ width: '36%' }}>
                  {part.name}
                  {part.serialNumber ? ` (S/N: ${part.serialNumber})` : ''}
                </Text>
                <Text style={{ width: '14%' }}>
                  {part.qty} {part.uom}
                </Text>
                <Text style={{ width: '16%' }}>
                  {part.coveredByContract ? 'AMC / Warranty' : 'Chargeable'}
                </Text>
                <Text style={{ width: '16%', textAlign: 'right' }}>
                  {part.coveredByContract
                    ? `${part.currency} 0.00`
                    : `${part.currency} ${part.billableAmount.toFixed(2)}`}
                </Text>
              </View>
            ))}
          </View>
        )}

        {/* Before & After Photos */}
        {(validBefore.length > 0 || validAfter.length > 0) && (
          <View style={s.section} wrap={false}>
            <Text style={[s.sectionTitle, { fontFamily: font }]}>
              {isAr ? 'صور الموقع (قبل / بعد)' : 'Photographic Evidence'}
            </Text>
            <View style={s.photoGrid}>
              {validBefore.map((url, idx) => (
                <View key={`b-${idx}`} style={s.photoWrap}>
                  {/* eslint-disable-next-line jsx-a11y/alt-text */}
                  <Image src={url} style={s.photoImg} />
                  <Text style={s.photoCap}>Before #{idx + 1}</Text>
                </View>
              ))}
              {validAfter.map((url, idx) => (
                <View key={`a-${idx}`} style={s.photoWrap}>
                  {/* eslint-disable-next-line jsx-a11y/alt-text */}
                  <Image src={url} style={s.photoImg} />
                  <Text style={s.photoCap}>After #{idx + 1}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        {/* Dual e-Signatures */}
        <View style={s.section} wrap={false}>
          <Text style={[s.sectionTitle, { fontFamily: font }]}>
            {isAr ? 'التوقيع الإلكتروني والاعتماد' : 'Electronic Sign-Off & Acceptance'}
          </Text>
          <View style={s.sigGrid}>
            <View style={s.sigBox}>
              <View style={s.sigImageWrap}>
                {customerSig ? (
                  // eslint-disable-next-line jsx-a11y/alt-text
                  <Image src={customerSig} style={s.sigImg} />
                ) : (
                  <Text style={s.sigPlaceholder}>No Customer Signature Captured</Text>
                )}
              </View>
              <Text style={s.label}>Customer Representative</Text>
              <Text style={s.value}>
                {data.customerSignerName || '—'}
                {data.customerSignerTitle ? ` (${data.customerSignerTitle})` : ''}
              </Text>
              <Text style={s.brandSub}>
                Signed: {data.signedAt ? formatAbuDhabiDateTime(data.signedAt) : 'Pending'}
              </Text>
            </View>

            <View style={s.sigBox}>
              <View style={s.sigImageWrap}>
                {techSig ? (
                  // eslint-disable-next-line jsx-a11y/alt-text
                  <Image src={techSig} style={s.sigImg} />
                ) : (
                  <Text style={s.sigPlaceholder}>No Technician Signature Captured</Text>
                )}
              </View>
              <Text style={s.label}>Field Service Technician</Text>
              <Text style={s.value}>{data.leadTechnicianName || 'Assigned Field Engineer'}</Text>
              <Text style={s.brandSub}>Report Date: {formatAbuDhabiDateTime(data.createdAt)}</Text>
            </View>
          </View>
        </View>

        {/* Footer */}
        <View style={s.footer} fixed>
          <Text style={s.footerText}>
            {data.vendor.name} · {data.reportNumber} · Ref {data.id.slice(0, 8)}
          </Text>
          <Text
            style={s.footerText}
            render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
          />
        </View>
      </Page>
    </Document>
  );
}
