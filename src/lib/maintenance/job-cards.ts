/**
 * Job cards and quality inspections of a maintenance request: input checks
 * and tenant scoping shared by the API routes and the work order screen.
 *
 * Job cards hang off the maintenance request (job_cards.request_id). The
 * "work order" the screen shows is that request; no "WorkOrder" row is
 * created for it, and making one here would block the vehicle in rental
 * and add default labour to its cost.
 */
import type { Prisma } from '@prisma/client';
import type { JobCard } from '@/types/maintenance';
import { statusKey } from './approval-rules';

export const JOB_CARD_STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED'] as const;
export const QC_RESULTS = ['PASS', 'FAIL', 'NA'] as const;

type Tx = Prisma.TransactionClient;
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export interface JobCardFields {
  title?: string;
  description?: string | null;
  technicianId?: string | null;
  technicianName?: string | null;
  status?: (typeof JOB_CARD_STATUSES)[number];
  estimatedHours?: number | null;
  actualHours?: number | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Checks a job card body. Only the fields sent are returned; null or '' clears an optional one. */
export function parseJobCard(body: unknown, partial: boolean): Result<JobCardFields> {
  if (!isObject(body)) return { ok: false, error: 'Invalid request body' };
  const out: JobCardFields = {};
  if (body.title !== undefined || !partial) {
    const title = text(body.title, 200);
    if (!title) return { ok: false, error: 'Job card title is required' };
    out.title = title;
  }
  if (body.description !== undefined) out.description = text(body.description, 2000);
  if (body.technicianId !== undefined) out.technicianId = text(body.technicianId, 100);
  if (body.technicianName !== undefined) out.technicianName = text(body.technicianName, 200);
  if (body.status !== undefined) {
    const status = JOB_CARD_STATUSES.find((s) => s === body.status);
    if (!status) return { ok: false, error: `Status must be one of ${JOB_CARD_STATUSES.join(', ')}` };
    out.status = status;
  }
  for (const key of ['estimatedHours', 'actualHours'] as const) {
    const v = body[key];
    if (v === undefined) continue;
    if (v === null || v === '') { out[key] = null; continue; }
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 10_000) return { ok: false, error: 'Hours must be a positive number' };
    out[key] = n;
  }
  return { ok: true, data: out };
}

/** Task descriptions to add; blank ones are dropped. */
export function parseTasks(v: unknown): Result<string[]> {
  if (v === undefined || v === null) return { ok: true, data: [] };
  if (!Array.isArray(v) || v.length > 100) return { ok: false, error: 'Tasks must be a list' };
  return { ok: true, data: v.map((t) => text(t, 500)).filter((t): t is string => !!t) };
}

export interface InspectionInput {
  inspectorId: string | null;
  inspectorName: string | null;
  notes: string | null;
  overallResult: 'PASS' | 'FAIL' | 'PENDING';
  checklist: Record<string, string>[];
}

/** Checks an inspection body. A failed checklist item always makes the result FAIL. */
export function parseInspection(body: unknown): Result<InspectionInput> {
  if (!isObject(body)) return { ok: false, error: 'Invalid request body' };
  const overall = body.overallResult ?? 'PENDING';
  if (overall !== 'PASS' && overall !== 'FAIL' && overall !== 'PENDING') {
    return { ok: false, error: 'Result must be PASS, FAIL or PENDING' };
  }
  const items = body.checklist ?? [];
  if (!Array.isArray(items) || items.length > 200) return { ok: false, error: 'Checklist must be a list' };
  const checklist: Record<string, string>[] = [];
  for (const it of items) {
    const name = isObject(it) ? text(it.item, 200) : null;
    const result = isObject(it) ? QC_RESULTS.find((r) => r === it.result) : undefined;
    if (!name || !result || !isObject(it)) return { ok: false, error: 'Each checklist item needs a name and PASS, FAIL or NA' };
    const notes = text(it.notes, 1000);
    const photoUrl = text(it.photoUrl, 2000);
    checklist.push({
      id: text(it.id, 100) ?? `item-${checklist.length + 1}`, item: name, result,
      ...(notes ? { notes } : {}), ...(photoUrl ? { photoUrl } : {}),
    });
  }
  // A pass clears the vehicle for the road, so something must have been checked.
  if (overall === 'PASS' && !checklist.some((c) => c.result !== 'NA')) {
    return { ok: false, error: 'A passed inspection needs at least one checked item' };
  }
  return {
    ok: true,
    data: {
      inspectorId: text(body.inspectorId, 100),
      inspectorName: text(body.inspectorName, 200),
      notes: text(body.notes, 2000),
      overallResult: overall === 'PASS' && checklist.some((c) => c.result === 'FAIL') ? 'FAIL' : overall,
      checklist,
    },
  };
}

// An inspection moves the request on, so it is only taken while the repair is
// in hand: earlier it would skip the estimate approval, later it would reopen
// a finished or invoiced job.
const INSPECTABLE = new Set(
  ['Under Maintenance', 'In Progress', 'Repair Completed', 'Quality Inspection', 'Inspection Failed', 'Ready For Service'].map(statusKey),
);
export const canInspect = (status: unknown): boolean => INSPECTABLE.has(statusKey(status));

/** The tenant's maintenance request, or null. */
export const findRequest = (tx: Tx, tenantId: string, id: string) =>
  tx.maintenanceRequest.findFirst({ where: { id, tenantId, deletedAt: null }, select: { id: true, status: true, vehicleId: true } });

/** Job cards of a request, including any filed under its WorkOrder row. */
export const cardsOf = (tenantId: string, requestId: string): Prisma.JobCardWhereInput => ({
  OR: [
    { requestId, MaintenanceRequest: { tenantId } },
    { WorkOrder: { requestId, tenantId } },
  ],
});

/** An API job card (nulls, decimal strings) in the screen's shape. */
export function toJobCard(row: Record<string, unknown>): JobCard {
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const num = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : Number(v));
  return {
    id: String(row.id),
    requestId: str(row.requestId),
    workOrderId: str(row.workOrderId),
    title: String(row.title ?? ''),
    description: str(row.description),
    technicianId: str(row.technicianId),
    technicianName: str(row.technicianName),
    status: JOB_CARD_STATUSES.find((s) => s === row.status) ?? 'PENDING',
    estimatedHours: num(row.estimatedHours),
    actualHours: num(row.actualHours),
    tasks: (Array.isArray(row.tasks) ? (row.tasks as Record<string, unknown>[]) : []).map((t) => ({
      id: String(t.id),
      jobCardId: String(t.jobCardId),
      description: String(t.description ?? ''),
      completed: Boolean(t.completed),
      completedAt: str(t.completedAt),
      completedBy: str(t.completedBy),
    })),
    createdAt: String(row.createdAt ?? ''),
  };
}
