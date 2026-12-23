/**
 * Work log, parts used, checklist, actual costs and assigned technicians of
 * a maintenance request: input checks, and reading/writing the text columns
 * that hold them as JSON (work_log, parts_used, checklist_items,
 * actual_costs_data, assigned_technicians).
 *
 * A change carries one entry, not the whole list, and is applied to what is
 * stored: two people on the same work order don't erase each other's entries.
 */
import { PartSource } from '@/types/maintenance';
import type { ActualCosts, ChecklistItem, PartUsage, Technician, WorkLogEntry } from '@/types/maintenance';
import { statusKey } from './approval-rules';

export interface WorkProgress {
  workLog: WorkLogEntry[];
  partsUsed: PartUsage[];
  checklistItems: ChecklistItem[];
  assignedTechnicians: Technician[];
  /** Present only once someone has entered the actual costs. */
  actualCosts?: ActualCosts;
}

/** The request columns behind WorkProgress. */
export interface ProgressRow {
  workLog: string | null;
  partsUsed: string | null;
  checklistItems: string | null;
  assignedTechnicians: string | null;
  actualCostsData: string | null;
  actualCost?: unknown;
  actualPartsCost?: unknown;
  actualLaborCost?: unknown;
  actualOtherCost?: unknown;
}

export const PROGRESS_SELECT = {
  status: true, workLog: true, partsUsed: true, checklistItems: true, assignedTechnicians: true,
  actualCostsData: true, actualCost: true, actualPartsCost: true, actualLaborCost: true, actualOtherCost: true,
} as const;

export const DEFAULT_CHECKLIST: ChecklistItem[] = [
  { id: 'check-1', task: 'Initial Inspection', completed: false },
  { id: 'check-2', task: 'Diagnostic Test', completed: false },
  { id: 'check-3', task: 'Parts Replacement', completed: false },
  { id: 'check-4', task: 'Test Drive', completed: false },
  { id: 'check-5', task: 'Quality Check', completed: false },
];

const MAX_ENTRIES = 500;
const MAX_AMOUNT = 100_000_000;

type Failure = { ok: false; status: 400 | 404 | 409; error: string };
type Result<T> = { ok: true; data: T } | Failure;
const bad = (error: string): Failure => ({ ok: false, status: 400, error });

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** A number from 0 to max; null for anything else, including a blank field. */
const amount = (v: unknown, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null;

function parseJson(stored: string | null): unknown {
  if (!stored) return undefined;
  try { return JSON.parse(stored); } catch { return undefined; }
}
const list = <T>(stored: string | null): T[] => {
  const v = parseJson(stored);
  return Array.isArray(v) ? (v.filter(isObject) as unknown as T[]) : [];
};

/** The stored columns as the work order screen shows them. */
export function readProgress(row: ProgressRow): WorkProgress {
  const checklist = list<ChecklistItem>(row.checklistItems);
  const out: WorkProgress = {
    workLog: list(row.workLog),
    partsUsed: list(row.partsUsed),
    checklistItems: checklist.length ? checklist : DEFAULT_CHECKLIST.map((i) => ({ ...i })),
    assignedTechnicians: list(row.assignedTechnicians),
  };
  // Approving an estimate also fills the cost columns, with the quoted
  // amounts, so they alone don't mean the actual costs were entered. Once
  // they were, the columns are current (the invoice screen updates them).
  const entered = parseJson(row.actualCostsData);
  if (isObject(entered)) {
    const pick = (column: unknown, saved: unknown) => Number(column ?? saved ?? 0) || 0;
    out.actualCosts = {
      parts: pick(row.actualPartsCost, entered.parts),
      labor: pick(row.actualLaborCost, entered.labor),
      other: pick(row.actualOtherCost, entered.other),
      total: pick(row.actualCost, entered.total),
    };
  }
  return out;
}

/** Replaces the entry with this id, or adds a new one when none is given. */
function upsert<T extends { id: string }>(items: T[], id: string, what: string, build: (old: T | undefined) => T): Result<T[]> {
  if (!id) {
    if (items.length >= MAX_ENTRIES) return bad(`A work order can hold ${MAX_ENTRIES} ${what} entries`);
    return { ok: true, data: [...items, build(undefined)] };
  }
  if (!items.some((i) => i.id === id)) return { ok: false, status: 404, error: `That ${what} entry no longer exists` };
  return { ok: true, data: items.map((i) => (i.id === id ? build(i) : i)) };
}

// The invoice has gone to Finance: changing the costs now would leave the
// payable and the work order disagreeing.
const INVOICED = new Set(['Invoice Submitted', 'Closed'].map(statusKey));

export interface ChangeContext {
  /** Name shown against a ticked checklist item. */
  actor: string;
  now: Date;
  newId: () => string;
}

/**
 * Applies a PATCH body to the stored row and returns the columns to write.
 * Body: any of { workLogEntry, part, checklistItem, actualCosts, assignedTechnicians }.
 */
export function applyProgress(
  row: ProgressRow & { status: string | null },
  body: unknown,
  ctx: ChangeContext,
): Result<Record<string, string | number>> {
  if (!isObject(body)) return bad('Invalid request body');
  const current = readProgress(row);
  const data: Record<string, string | number> = {};

  if (body.workLogEntry !== undefined) {
    const e = body.workLogEntry;
    if (!isObject(e)) return bad('Invalid work log entry');
    const technicianName = text(e.technicianName, 200);
    const activity = text(e.activity, 500);
    const hoursSpent = amount(e.hoursSpent, 1000);
    if (!technicianName || !activity) return bad('A work log entry needs a technician and an activity');
    if (hoursSpent === null) return bad('Hours spent must be a number, 0 or more');
    const next = upsert(current.workLog, text(e.id, 100), 'work log', (old) => ({
      photos: [],
      ...old,
      id: old?.id ?? ctx.newId(),
      timestamp: old?.timestamp ?? ctx.now.toISOString(),
      technicianId: text(e.technicianId, 100),
      technicianName, activity, hoursSpent,
      notes: text(e.notes, 2000),
    }));
    if (!next.ok) return next;
    data.workLog = JSON.stringify(next.data);
  }

  if (body.part !== undefined) {
    const p = body.part;
    if (!isObject(p)) return bad('Invalid part');
    const partName = text(p.partName, 200);
    const quantityUsed = amount(p.quantityUsed, 100_000);
    const unitCost = amount(p.unitCost, MAX_AMOUNT);
    const source = Object.values(PartSource).find((s) => s === p.source);
    if (!partName) return bad('Part name is required');
    if (!quantityUsed) return bad('Quantity must be more than 0');
    if (unitCost === null) return bad('Unit cost must be a number, 0 or more');
    if (!source) return bad(`Source must be one of ${Object.values(PartSource).join(', ')}`);
    const next = upsert(current.partsUsed, text(p.id, 100), 'part', (old) => {
      const id = old?.id ?? ctx.newId();
      return {
        ...old,
        id,
        partId: old?.partId ?? id,
        partName,
        partNumber: text(p.partNumber, 100),
        quantityUsed,
        unitCost,
        totalCost: round2(quantityUsed * unitCost),
        source,
      };
    });
    if (!next.ok) return next;
    data.partsUsed = JSON.stringify(next.data);
  }

  if (body.checklistItem !== undefined) {
    const c = body.checklistItem;
    if (!isObject(c) || typeof c.completed !== 'boolean') return bad('A checklist change needs an id and completed true or false');
    const { completed } = c;
    const id = text(c.id, 100);
    if (!id) return bad('A checklist change needs an id and completed true or false');
    const next = upsert(current.checklistItems, id, 'checklist', (old) => ({
      ...old!,
      completed,
      completedBy: completed ? ctx.actor : undefined,
      completedAt: completed ? ctx.now.toISOString() : undefined,
    }));
    if (!next.ok) return next;
    data.checklistItems = JSON.stringify(next.data);
  }

  if (body.actualCosts !== undefined) {
    const c = body.actualCosts;
    if (!isObject(c)) return bad('Invalid costs');
    if (INVOICED.has(statusKey(row.status))) {
      return { ok: false, status: 409, error: 'The invoice has been submitted, so the actual costs can no longer be changed here' };
    }
    const [parts, labor, other] = [c.parts, c.labor, c.other].map((v) => amount(v, MAX_AMOUNT));
    if (parts === null || labor === null || other === null) return bad('Each cost must be a number, 0 or more');
    // The total is worked out here, never taken from the caller.
    const costs = { parts: round2(parts), labor: round2(labor), other: round2(other), total: round2(parts + labor + other) };
    data.actualCostsData = JSON.stringify(costs);
    data.actualPartsCost = costs.parts;
    data.actualLaborCost = costs.labor;
    data.actualOtherCost = costs.other;
    data.actualCost = costs.total;
  }

  if (body.assignedTechnicians !== undefined) {
    const t = body.assignedTechnicians;
    if (!Array.isArray(t) || t.length > 50) return bad('Technicians must be a list');
    const technicians: Technician[] = [];
    for (const item of t) {
      const id = isObject(item) ? text(item.id, 100) : '';
      const name = isObject(item) ? text(item.name, 200) : '';
      if (!isObject(item) || !id || !name) return bad('Each technician needs an id and a name');
      const names = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20).map((s) => text(s, 100)).filter(Boolean) : []);
      technicians.push({
        id, name, specialization: names(item.specialization), certifications: names(item.certifications), garageId: text(item.garageId, 100),
      });
    }
    data.assignedTechnicians = JSON.stringify(technicians);
  }

  if (Object.keys(data).length === 0) return bad('Nothing to save');
  return { ok: true, data };
}
