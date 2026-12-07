'use client';

/**
 * /service-tickets/inventory — Field Service Inventory, Central Warehouse &
 * Technician Van Spare Parts Console (Phase 2A — PR 7).
 *
 * Five integrated tabs (Light & Dark theme-native):
 *   1. Stock & Alerts      — Live stock balances, replenishment alerts, Receive, Van Transfer, Cycle Count & Par Levels.
 *   2. Warehouses & Vans   — Central/Regional depots and technician van stock locations.
 *   3. Parts Catalog       — SKU master catalog, serialized tracking, margins & 1-click starter catalog.
 *   4. Work Order Parts    — Ticket/visit parts reservations, AMC-aware consumption & auto cost-ledger audit.
 *   5. RMA & Movements     — Defective part vendor RMA tracking & immutable stock movement ledger.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { formatAbuDhabiDateTime } from '@/lib/time/abu-dhabi';
import {
  Package,
  Truck,
  Warehouse,
  AlertTriangle,
  ArrowLeftRight,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
  RotateCcw,
  CheckCircle2,
  ClipboardList,
  ShieldCheck,
  Sliders,
  Trash2,
  Pencil,
  X,
  ArrowDownToLine,
} from 'lucide-react';
import { PageHeader, KpiCard, StatGrid } from '@/components/ui/page-theme';
import {
  PART_CATEGORIES,
  PART_UOMS,
  WAREHOUSE_TYPES,
  type FsmPart,
  type FsmRmaReturn,
  type FsmStockBalance,
  type FsmStockMovement,
  type FsmWarehouse,
  type FsmWorkOrderPart,
  type InventorySummary,
  type PartCategory,
  type PartUom,
  type ReplenishmentSeverity,
  type RmaStatus,
  type WarehouseType,
} from '@/lib/service-tickets/inventory';

type TabKey = 'stock' | 'warehouses' | 'catalog' | 'work_orders' | 'rma';

interface TechOption {
  id: string;
  fullName: string;
  employeeCode: string;
}

interface TicketOption {
  id: string;
  readableId: string | null;
  title: string;
  status: string;
}

const ALERT_BADGE: Record<ReplenishmentSeverity, string> = {
  OUT_OF_STOCK: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  CRITICAL: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30',
  LOW: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  OK: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
};

const WH_TYPE_BADGE: Record<WarehouseType, string> = {
  CENTRAL: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  REGIONAL: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  VAN: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30',
};

const RMA_BADGE: Record<RmaStatus, string> = {
  PENDING: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  APPROVED: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  SHIPPED: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30',
  CREDITED: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  REPLACED: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  REJECTED: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
};

const MOVEMENT_BADGE: Record<string, string> = {
  RECEIPT: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  VAN_TRANSFER: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  ISSUE_TO_WO: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  RETURN_TO_STOCK: 'bg-teal-500/15 text-teal-700 dark:text-teal-300',
  ADJUSTMENT: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  RMA_OUT: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
};

function fmtMoney(v: number, ccy = 'AED'): string {
  return `${ccy} ${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function FsmInventoryPage() {
  const [tab, setTab] = useState<TabKey>('stock');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [warehouses, setWarehouses] = useState<FsmWarehouse[]>([]);
  const [parts, setParts] = useState<FsmPart[]>([]);
  const [balances, setBalances] = useState<FsmStockBalance[]>([]);
  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [woParts, setWoParts] = useState<FsmWorkOrderPart[]>([]);
  const [movements, setMovements] = useState<FsmStockMovement[]>([]);
  const [rmas, setRmas] = useState<FsmRmaReturn[]>([]);
  const [technicians, setTechnicians] = useState<TechOption[]>([]);
  const [tickets, setTickets] = useState<TicketOption[]>([]);

  // Filters
  const [stockWarehouseFilter, setStockWarehouseFilter] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [catFilter, setCatFilter] = useState('');

  // Modals
  const [whModal, setWhModal] = useState<{ open: boolean; editing?: FsmWarehouse | null }>({ open: false });
  const [whForm, setWhForm] = useState({
    code: '',
    name: '',
    warehouseType: 'CENTRAL' as WarehouseType,
    technicianId: '',
    address: '',
  });

  const [partModal, setPartModal] = useState<{ open: boolean; editing?: FsmPart | null }>({ open: false });
  const [partForm, setPartForm] = useState({
    sku: '',
    name: '',
    description: '',
    category: 'SPARE_PART' as PartCategory,
    uom: 'EA' as PartUom,
    isSerialized: false,
    unitCost: '0',
    unitSellPrice: '0',
    currency: 'AED',
    defaultSupplierName: '',
    warrantyMonths: '12',
  });

  const [opModal, setOpModal] = useState<'RECEIVE' | 'TRANSFER' | 'ADJUST' | 'SET_PAR' | null>(null);
  const [opForm, setOpForm] = useState({
    warehouseId: '',
    fromWarehouseId: '',
    toWarehouseId: '',
    partId: '',
    qty: '1',
    newQtyOnHand: '0',
    minParLevel: '5',
    maxParLevel: '20',
    binLocation: '',
    referenceNo: '',
    notes: '',
  });

  const [woModalOpen, setWoModalOpen] = useState(false);
  const [woForm, setWoForm] = useState({
    action: 'CONSUME' as 'RESERVE' | 'CONSUME',
    ticketId: '',
    warehouseId: '',
    partId: '',
    qty: '1',
    serialNumber: '',
    notes: '',
  });

  const [rmaModalOpen, setRmaModalOpen] = useState(false);
  const [rmaForm, setRmaForm] = useState({
    partId: '',
    warehouseId: '',
    ticketId: '',
    qty: '1',
    serialNumber: '',
    defectReason: '',
    vendorName: '',
    vendorRmaNo: '',
    deductFromStock: false,
  });

  const flash = useCallback((kind: 'ok' | 'err', text: string) => {
    setBanner({ kind, text });
    setTimeout(() => setBanner((cur) => (cur?.text === text ? null : cur)), 6000);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [whRes, partRes, stockRes, woRes, movRes, rmaRes, techRes, tixRes] = await Promise.all([
        fetch('/api/service-tickets/inventory/warehouses'),
        fetch('/api/service-tickets/inventory/parts'),
        fetch('/api/service-tickets/inventory/stock'),
        fetch('/api/service-tickets/inventory/work-order-parts?limit=80'),
        fetch('/api/service-tickets/inventory/movements?limit=80'),
        fetch('/api/service-tickets/inventory/rma'),
        fetch('/api/service-tickets/technicians'),
        fetch('/api/service-tickets?limit=60'),
      ]);

      const [whData, partData, stockData, woData, movData, rmaData, techData, tixData] = await Promise.all([
        whRes.json().catch(() => ({})),
        partRes.json().catch(() => ({})),
        stockRes.json().catch(() => ({})),
        woRes.json().catch(() => ({})),
        movRes.json().catch(() => ({})),
        rmaRes.json().catch(() => ({})),
        techRes.json().catch(() => ({})),
        tixRes.json().catch(() => ({})),
      ]);

      if (whData.ok) setWarehouses(whData.warehouses ?? []);
      if (partData.ok) setParts(partData.parts ?? []);
      if (stockData.ok) {
        setBalances(stockData.balances ?? []);
        setSummary(stockData.summary ?? null);
      }
      if (woData.ok) setWoParts(woData.workOrderParts ?? []);
      if (movData.ok) setMovements(movData.movements ?? []);
      if (rmaData.ok) setRmas(rmaData.rmas ?? []);
      if (Array.isArray(techData.technicians)) {
        setTechnicians(
          techData.technicians.map((t: { id: string; fullName: string; employeeCode: string }) => ({
            id: t.id,
            fullName: t.fullName,
            employeeCode: t.employeeCode,
          })),
        );
      }
      const rawTickets = Array.isArray(tixData.tickets) ? tixData.tickets : Array.isArray(tixData) ? tixData : [];
      setTickets(
        rawTickets.slice(0, 60).map((t: { id: string; readableId?: string; readable_id?: string; title: string; status: string }) => ({
          id: t.id,
          readableId: t.readableId ?? t.readable_id ?? null,
          title: t.title,
          status: t.status,
        })),
      );
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Failed to load inventory data.');
    } finally {
      setLoading(false);
    }
  }, [flash]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const alerts = useMemo(() => balances.filter((b) => b.alertSeverity !== 'OK'), [balances]);

  const filteredBalances = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return balances.filter((b) => {
      if (stockWarehouseFilter && b.warehouseId !== stockWarehouseFilter) return false;
      if (lowStockOnly && b.alertSeverity === 'OK') return false;
      if (q && !b.partSku.toLowerCase().includes(q) && !b.partName.toLowerCase().includes(q) && !b.warehouseName.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [balances, stockWarehouseFilter, lowStockOnly, searchQuery]);

  const filteredParts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return parts.filter((p) => {
      if (catFilter && p.category !== catFilter) return false;
      if (q && !p.sku.toLowerCase().includes(q) && !p.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [parts, catFilter, searchQuery]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  async function seedStarterCatalog() {
    setBusy(true);
    try {
      const res = await fetch('/api/service-tickets/inventory/parts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'SEED_STARTER' }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to seed catalog.');
      flash('ok', `Starter inventory ready: ${data.warehousesCreated} depot, ${data.partsCreated} SKUs, ${data.stockedLines} balances seeded.`);
      await loadAll();
    } catch (e) {
      flash('err', e instanceof Error ? e.message : 'Seed failed.');
    } finally {
      setBusy(false);
    }
  }

  function openWarehouseModal(editing?: FsmWarehouse | null) {
    if (editing) {
      setWhForm({
        code: editing.code,
        name: editing.name,
        warehouseType: editing.warehouseType,
        technicianId: editing.technicianId ?? '',
        address: editing.address ?? '',
      });
    } else {
      setWhForm({ code: '', name: '', warehouseType: 'CENTRAL', technicianId: '', address: '' });
    }
    setWhModal({ open: true, editing: editing ?? null });
  }

  async function saveWarehouse(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const isEdit = Boolean(whModal.editing);
      const url = isEdit
        ? `/api/service-tickets/inventory/warehouses/${whModal.editing!.id}`
        : '/api/service-tickets/inventory/warehouses';
      const res = await fetch(url, {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: whForm.code || undefined,
          name: whForm.name,
          warehouseType: whForm.warehouseType,
          technicianId: whForm.warehouseType === 'VAN' ? whForm.technicianId || null : null,
          address: whForm.address || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to save warehouse.');
      flash('ok', isEdit ? 'Warehouse updated.' : `Created ${data.warehouse.name}.`);
      setWhModal({ open: false });
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteWarehouse(id: string) {
    if (!confirm('Delete this warehouse/van location? (Stock must be zero.)')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/service-tickets/inventory/warehouses/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to delete warehouse.');
      flash('ok', 'Warehouse removed.');
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusy(false);
    }
  }

  function openPartModal(editing?: FsmPart | null) {
    if (editing) {
      setPartForm({
        sku: editing.sku,
        name: editing.name,
        description: editing.description ?? '',
        category: editing.category,
        uom: editing.uom,
        isSerialized: editing.isSerialized,
        unitCost: String(editing.unitCost),
        unitSellPrice: String(editing.unitSellPrice),
        currency: editing.currency,
        defaultSupplierName: editing.defaultSupplierName ?? '',
        warrantyMonths: editing.warrantyMonths !== null ? String(editing.warrantyMonths) : '',
      });
    } else {
      setPartForm({
        sku: '',
        name: '',
        description: '',
        category: 'SPARE_PART',
        uom: 'EA',
        isSerialized: false,
        unitCost: '0',
        unitSellPrice: '0',
        currency: 'AED',
        defaultSupplierName: '',
        warrantyMonths: '12',
      });
    }
    setPartModal({ open: true, editing: editing ?? null });
  }

  async function savePart(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const isEdit = Boolean(partModal.editing);
      const url = isEdit
        ? `/api/service-tickets/inventory/parts/${partModal.editing!.id}`
        : '/api/service-tickets/inventory/parts';
      const res = await fetch(url, {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku: partForm.sku,
          name: partForm.name,
          description: partForm.description || null,
          category: partForm.category,
          uom: partForm.uom,
          isSerialized: partForm.isSerialized,
          unitCost: Number(partForm.unitCost),
          unitSellPrice: Number(partForm.unitSellPrice),
          currency: partForm.currency || 'AED',
          defaultSupplierName: partForm.defaultSupplierName || null,
          warrantyMonths: partForm.warrantyMonths ? Number(partForm.warrantyMonths) : null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to save part.');
      flash('ok', isEdit ? `Updated ${data.part.sku}.` : `Created SKU ${data.part.sku}.`);
      setPartModal({ open: false });
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  }

  async function deletePart(id: string) {
    if (!confirm('Delete this part SKU? (On-hand stock across all locations must be zero.)')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/service-tickets/inventory/parts/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to delete part.');
      flash('ok', 'Part SKU deleted.');
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusy(false);
    }
  }

  function openStockOp(
    kind: 'RECEIVE' | 'TRANSFER' | 'ADJUST' | 'SET_PAR',
    prefill?: Partial<typeof opForm>,
  ) {
    const central = warehouses.find((w) => w.warehouseType === 'CENTRAL') ?? warehouses[0];
    const van = warehouses.find((w) => w.warehouseType === 'VAN') ?? warehouses[1] ?? warehouses[0];
    setOpForm({
      warehouseId: prefill?.warehouseId ?? central?.id ?? '',
      fromWarehouseId: prefill?.fromWarehouseId ?? central?.id ?? '',
      toWarehouseId: prefill?.toWarehouseId ?? van?.id ?? '',
      partId: prefill?.partId ?? parts[0]?.id ?? '',
      qty: prefill?.qty ?? '1',
      newQtyOnHand: prefill?.newQtyOnHand ?? '0',
      minParLevel: prefill?.minParLevel ?? '5',
      maxParLevel: prefill?.maxParLevel ?? '20',
      binLocation: prefill?.binLocation ?? '',
      referenceNo: prefill?.referenceNo ?? '',
      notes: prefill?.notes ?? '',
    });
    setOpModal(kind);
  }

  async function submitStockOp(e: React.FormEvent) {
    e.preventDefault();
    if (!opModal) return;
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        action: opModal,
        partId: opForm.partId,
        referenceNo: opForm.referenceNo || undefined,
        notes: opForm.notes || undefined,
      };
      if (opModal === 'RECEIVE') {
        payload.warehouseId = opForm.warehouseId;
        payload.qty = Number(opForm.qty);
        payload.binLocation = opForm.binLocation || undefined;
      } else if (opModal === 'TRANSFER') {
        payload.fromWarehouseId = opForm.fromWarehouseId;
        payload.toWarehouseId = opForm.toWarehouseId;
        payload.qty = Number(opForm.qty);
      } else if (opModal === 'ADJUST') {
        payload.warehouseId = opForm.warehouseId;
        payload.newQtyOnHand = Number(opForm.newQtyOnHand);
      } else if (opModal === 'SET_PAR') {
        payload.warehouseId = opForm.warehouseId;
        payload.minParLevel = Number(opForm.minParLevel);
        payload.maxParLevel = Number(opForm.maxParLevel);
        payload.binLocation = opForm.binLocation || undefined;
      }

      const res = await fetch('/api/service-tickets/inventory/stock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Stock operation failed.');
      flash('ok', `Stock ${opModal.replace('_', ' ').toLowerCase()} completed.`);
      setOpModal(null);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Operation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function submitWorkOrderPart(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch('/api/service-tickets/inventory/work-order-parts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: woForm.action,
          ticketId: woForm.ticketId,
          warehouseId: woForm.warehouseId,
          partId: woForm.partId,
          qty: Number(woForm.qty),
          serialNumber: woForm.serialNumber || undefined,
          notes: woForm.notes || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to log work order part.');
      flash(
        'ok',
        woForm.action === 'CONSUME'
          ? `Consumed ${data.workOrderPart.partSku} and posted to request cost ledger.`
          : `Reserved ${data.workOrderPart.partSku} for request.`,
      );
      setWoModalOpen(false);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed.');
    } finally {
      setBusy(false);
    }
  }

  async function runWoPartAction(workOrderPartId: string, action: 'CONSUME' | 'RETURN') {
    setBusy(true);
    try {
      const res = await fetch('/api/service-tickets/inventory/work-order-parts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, workOrderPartId }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Action failed.');
      flash('ok', action === 'CONSUME' ? 'Part consumed & posted to cost ledger.' : 'Part returned to stock.');
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  }

  async function submitRma(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch('/api/service-tickets/inventory/rma', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partId: rmaForm.partId,
          warehouseId: rmaForm.warehouseId || null,
          ticketId: rmaForm.ticketId || null,
          qty: Number(rmaForm.qty),
          serialNumber: rmaForm.serialNumber || null,
          defectReason: rmaForm.defectReason,
          vendorName: rmaForm.vendorName || null,
          vendorRmaNo: rmaForm.vendorRmaNo || null,
          deductFromStock: rmaForm.deductFromStock,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to log RMA.');
      flash('ok', `Logged RMA ${data.rma.rmaNumber}.`);
      setRmaModalOpen(false);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Failed to create RMA.');
    } finally {
      setBusy(false);
    }
  }

  async function advanceRmaStatus(id: string, status: RmaStatus) {
    setBusy(true);
    try {
      const res = await fetch(`/api/service-tickets/inventory/rma/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to update RMA.');
      flash('ok', `RMA ${data.rma.rmaNumber} moved to ${status}.`);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusy(false);
    }
  }

  const ccy = summary?.currency || 'AED';

  return (
    <div className="space-y-6 p-4 md:p-6">
      <PageHeader
        title="Inventory & Van Spare Parts"
        subtitle="Central depots, technician van stock, par-level replenishment alerts, AMC-aware work order parts consumption & RMA returns"
        icon={Package}
        accent="emerald"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {parts.length === 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void seedStarterCatalog()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Seed Starter Catalog
              </button>
            )}
            <button
              type="button"
              onClick={() => openStockOp('RECEIVE')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted"
            >
              <ArrowDownToLine className="h-3.5 w-3.5 text-emerald-500" />
              Receive Stock
            </button>
            <button
              type="button"
              onClick={() => openStockOp('TRANSFER')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              Transfer to Van
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs hover:bg-muted"
              title="Refresh inventory"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        }
      />

      {banner && (
        <div
          className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-sm ${
            banner.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Executive KPI Strip */}
      <StatGrid cols={4}>
        <KpiCard
          label="Stock Valuation (Cost)"
          value={fmtMoney(summary?.totalStockCostValue ?? 0, ccy)}
          sub={`Retail value: ${fmtMoney(summary?.totalStockRetailValue ?? 0, ccy)}`}
          icon={Package}
          accent="blue"
        />
        <KpiCard
          label="Depots & Tech Vans"
          value={`${summary?.totalWarehouses ?? 0}`}
          sub={`${summary?.centralCount ?? 0} central/regional · ${summary?.vanCount ?? 0} technician vans`}
          icon={Truck}
          accent="emerald"
        />
        <KpiCard
          label="Low-Stock Par Alerts"
          value={`${summary?.lowStockAlerts ?? 0}`}
          sub={`${summary?.outOfStockAlerts ?? 0} out of stock · ${summary?.activeSkus ?? 0} active SKUs`}
          icon={AlertTriangle}
          accent="amber"
        />
        <KpiCard
          label="Consumed (30 Days)"
          value={fmtMoney(summary?.consumedLast30dValue ?? 0, ccy)}
          sub={`${summary?.consumedLast30dUnits ?? 0} units · ${summary?.openRmaCount ?? 0} open RMAs`}
          icon={Wrench}
          accent="violet"
        />
      </StatGrid>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { key: 'stock', label: `Stock & Alerts (${alerts.length})`, icon: Package },
              { key: 'warehouses', label: `Warehouses & Vans (${warehouses.length})`, icon: Warehouse },
              { key: 'catalog', label: `Parts Catalog (${parts.length})`, icon: ClipboardList },
              { key: 'work_orders', label: `Work Order Parts (${woParts.length})`, icon: Wrench },
              { key: 'rma', label: `RMA & Movements (${rmas.length})`, icon: RotateCcw },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Link href="/service-tickets/dispatch" className="hover:text-foreground underline-offset-4 hover:underline">
            Dispatch Board
          </Link>
          <span>·</span>
          <Link href="/service-tickets/contracts" className="hover:text-foreground underline-offset-4 hover:underline">
            AMC & Warranties
          </Link>
          <span>·</span>
          <Link href="/technician-app" className="hover:text-foreground underline-offset-4 hover:underline">
            Technician PWA
          </Link>
        </div>
      </div>

      {/* TAB 1: STOCK & ALERTS */}
      {tab === 'stock' && (
        <div className="space-y-4">
          {alerts.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="h-4 w-4" />
                  Replenishment Alerts ({alerts.length} SKU locations below minimum par level)
                </div>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {alerts.slice(0, 6).map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between rounded-lg border border-border bg-card p-3 shadow-sm"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${ALERT_BADGE[a.alertSeverity]}`}>
                          {a.alertSeverity.replace('_', ' ')}
                        </span>
                        <span className="truncate text-xs font-semibold">{a.partSku}</span>
                      </div>
                      <p className="mt-1 truncate text-xs text-muted-foreground">{a.partName}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {a.warehouseName} · Avail <b>{a.qtyAvailable}</b> / Min {a.minParLevel} {a.partUom}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        openStockOp(a.warehouseType === 'VAN' ? 'TRANSFER' : 'RECEIVE', {
                          warehouseId: a.warehouseId,
                          toWarehouseId: a.warehouseId,
                          partId: a.partId,
                          qty: String(Math.max(1, a.suggestedRestockQty)),
                        })
                      }
                      className="shrink-0 rounded-md bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
                    >
                      +{a.suggestedRestockQty} {a.warehouseType === 'VAN' ? 'Top Up' : 'Restock'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search SKU, part name, or warehouse..."
                className="w-full rounded-lg border border-border bg-card pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            <select
              value={stockWarehouseFilter}
              onChange={(e) => setStockWarehouseFilter(e.target.value)}
              className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
            >
              <option value="">All Warehouses & Vans</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  [{w.warehouseType}] {w.name}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={lowStockOnly}
                onChange={(e) => setLowStockOnly(e.target.checked)}
                className="rounded"
              />
              Below Par Only
            </label>
          </div>

          {/* Balances Table */}
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/50 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2.5">Location</th>
                  <th className="px-3 py-2.5">SKU & Part</th>
                  <th className="px-3 py-2.5 text-right">On Hand</th>
                  <th className="px-3 py-2.5 text-right">Reserved</th>
                  <th className="px-3 py-2.5 text-right">Available</th>
                  <th className="px-3 py-2.5 text-right">Par (Min / Max)</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredBalances.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                      No stock balances yet. Use <b>Seed Starter Catalog</b> or <b>Receive Stock</b> to populate warehouses and vans.
                    </td>
                  </tr>
                ) : (
                  filteredBalances.map((b) => (
                    <tr key={b.id} className="hover:bg-muted/30">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${WH_TYPE_BADGE[b.warehouseType]}`}>
                            {b.warehouseType}
                          </span>
                          <span className="font-medium">{b.warehouseName}</span>
                        </div>
                        {b.binLocation && <div className="text-[11px] text-muted-foreground">Bin: {b.binLocation}</div>}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{b.partSku}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {b.partName} {b.isSerialized ? '· Serialized' : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-medium">
                        {b.qtyOnHand} {b.partUom}
                      </td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">{b.qtyReserved}</td>
                      <td className="px-3 py-2.5 text-right font-semibold">{b.qtyAvailable}</td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">
                        {b.minParLevel} / {b.maxParLevel}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold ${ALERT_BADGE[b.alertSeverity]}`}>
                          {b.alertSeverity.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              openStockOp('SET_PAR', {
                                warehouseId: b.warehouseId,
                                partId: b.partId,
                                minParLevel: String(b.minParLevel),
                                maxParLevel: String(b.maxParLevel),
                                binLocation: b.binLocation ?? '',
                              })
                            }
                            className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted"
                            title="Set Min/Max Par Levels"
                          >
                            <Sliders className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openStockOp('ADJUST', {
                                warehouseId: b.warehouseId,
                                partId: b.partId,
                                newQtyOnHand: String(b.qtyOnHand),
                              })
                            }
                            className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted"
                          >
                            Count
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: WAREHOUSES & VANS */}
      {tab === 'warehouses' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => openWarehouseModal(null)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Warehouse or Technician Van
            </button>
          </div>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {warehouses.map((w) => (
              <div key={w.id} className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${WH_TYPE_BADGE[w.warehouseType]}`}>
                        {w.warehouseType}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground">{w.code}</span>
                    </div>
                    <h3 className="mt-1 text-sm font-semibold">{w.name}</h3>
                    {w.technicianName && (
                      <p className="text-xs text-muted-foreground">
                        Technician: <b>{w.technicianName}</b> ({w.technicianCode})
                      </p>
                    )}
                    {w.address && <p className="text-xs text-muted-foreground">{w.address}</p>}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openWarehouseModal(w)}
                      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteWarehouse(w.id)}
                      className="rounded p-1 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-2.5 text-center text-xs">
                  <div>
                    <div className="text-[10px] text-muted-foreground">SKUs</div>
                    <div className="font-semibold">{w.skuCount}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">Units</div>
                    <div className="font-semibold">{w.totalUnits}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">Value</div>
                    <div className="font-semibold">{fmtMoney(w.totalValueCost, ccy)}</div>
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className={w.lowStockCount > 0 ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-emerald-600 dark:text-emerald-400'}>
                    {w.lowStockCount > 0 ? `${w.lowStockCount} low-stock alert(s)` : 'Par levels healthy'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setStockWarehouseFilter(w.id);
                      setTab('stock');
                    }}
                    className="text-primary hover:underline"
                  >
                    View stock →
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: PARTS CATALOG */}
      {tab === 'catalog' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px]">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search SKU or description..."
                  className="w-full rounded-lg border border-border bg-card pl-8 pr-3 py-1.5 text-xs"
                />
              </div>
              <select
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value)}
                className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
              >
                <option value="">All Categories</option>
                {PART_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => openPartModal(null)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Part SKU
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/50 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2.5">SKU</th>
                  <th className="px-3 py-2.5">Part Name</th>
                  <th className="px-3 py-2.5">Category</th>
                  <th className="px-3 py-2.5 text-right">Unit Cost</th>
                  <th className="px-3 py-2.5 text-right">Sell Price</th>
                  <th className="px-3 py-2.5 text-right">Total Avail / On Hand</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredParts.map((p) => (
                  <tr key={p.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2.5 font-mono font-semibold">
                      {p.sku}
                      {p.isSerialized && (
                        <span className="ml-1.5 rounded bg-violet-500/15 px-1 py-0.5 text-[10px] text-violet-700 dark:text-violet-300">
                          S/N
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium">{p.name}</div>
                      {p.defaultSupplierName && (
                        <div className="text-[11px] text-muted-foreground">Supplier: {p.defaultSupplierName}</div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">{p.category.replace('_', ' ')}</td>
                    <td className="px-3 py-2.5 text-right">{fmtMoney(p.unitCost, p.currency)}</td>
                    <td className="px-3 py-2.5 text-right font-medium">{fmtMoney(p.unitSellPrice, p.currency)}</td>
                    <td className="px-3 py-2.5 text-right">
                      <b>{p.totalAvailable}</b> / {p.totalOnHand} {p.uom}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex gap-1">
                        <button
                          type="button"
                          onClick={() => openPartModal(p)}
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void deletePart(p.id)}
                          className="rounded p-1 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: WORK ORDER PARTS */}
      {tab === 'work_orders' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              Consumed parts automatically apply linked AMC/Warranty coverage and post into the request&apos;s{' '}
              <code>service_case_costs</code> ledger and Field Service Report PDF.
            </p>
            <button
              type="button"
              onClick={() => {
                setWoForm({
                  action: 'CONSUME',
                  ticketId: tickets[0]?.id ?? '',
                  warehouseId: warehouses[0]?.id ?? '',
                  partId: parts[0]?.id ?? '',
                  qty: '1',
                  serialNumber: '',
                  notes: '',
                });
                setWoModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              Reserve / Issue Part to Request
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/50 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2.5">Request</th>
                  <th className="px-3 py-2.5">Part & Serial</th>
                  <th className="px-3 py-2.5">Source Stock</th>
                  <th className="px-3 py-2.5 text-right">Qty</th>
                  <th className="px-3 py-2.5">AMC / Billing</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {woParts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                      No work order parts recorded yet.
                    </td>
                  </tr>
                ) : (
                  woParts.map((wp) => (
                    <tr key={wp.id} className="hover:bg-muted/30">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{wp.ticketReadableId ?? wp.ticketId.slice(0, 8)}</div>
                        <div className="max-w-[180px] truncate text-[11px] text-muted-foreground">{wp.ticketTitle}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{wp.partSku}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {wp.partName}
                          {wp.serialNumber ? ` · S/N: ${wp.serialNumber}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">{wp.warehouseName}</td>
                      <td className="px-3 py-2.5 text-right font-medium">
                        {wp.status === 'RESERVED' ? wp.qtyReserved : wp.qtyConsumed} {wp.partUom}
                      </td>
                      <td className="px-3 py-2.5">
                        {wp.coveredByContract ? (
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            <ShieldCheck className="h-3 w-3" />
                            AMC Covered ({wp.contractNumber ?? 'Contract'})
                          </span>
                        ) : (
                          <div>
                            <div className="font-semibold">{fmtMoney(wp.billableAmount, wp.currency)}</div>
                            {wp.discountPct > 0 && (
                              <div className="text-[10px] text-emerald-600">{wp.discountPct}% AMC discount</div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold">{wp.status}</span>
                        {wp.costLedgerLineId && (
                          <div className="mt-0.5 flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="h-2.5 w-2.5" /> Cost Ledger Posted
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex gap-1">
                          {wp.status === 'RESERVED' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void runWoPartAction(wp.id, 'CONSUME')}
                              className="rounded bg-primary/15 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/25"
                            >
                              Consume
                            </button>
                          )}
                          {(wp.status === 'RESERVED' || wp.status === 'CONSUMED') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void runWoPartAction(wp.id, 'RETURN')}
                              className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted"
                            >
                              Return
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: RMA RETURNS & STOCK MOVEMENTS */}
      {tab === 'rma' && (
        <div className="space-y-6">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Defective Part RMA Returns</h2>
              <button
                type="button"
                onClick={() => {
                  setRmaForm({
                    partId: parts[0]?.id ?? '',
                    warehouseId: warehouses[0]?.id ?? '',
                    ticketId: '',
                    qty: '1',
                    serialNumber: '',
                    defectReason: '',
                    vendorName: '',
                    vendorRmaNo: '',
                    deductFromStock: false,
                  });
                  setRmaModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                Log Defective RMA
              </button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-muted/50 text-[11px] uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5">RMA #</th>
                    <th className="px-3 py-2.5">Part & Serial</th>
                    <th className="px-3 py-2.5">Defect Reason</th>
                    <th className="px-3 py-2.5">Vendor</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-right">Workflow</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rmas.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                        No defective part RMA returns logged yet.
                      </td>
                    </tr>
                  ) : (
                    rmas.map((r) => (
                      <tr key={r.id} className="hover:bg-muted/30">
                        <td className="px-3 py-2.5 font-mono font-semibold">{r.rmaNumber}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium">
                            {r.partSku} × {r.qty}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {r.partName}
                            {r.serialNumber ? ` · S/N: ${r.serialNumber}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 max-w-[220px] truncate">{r.defectReason}</td>
                        <td className="px-3 py-2.5 text-muted-foreground">
                          {r.vendorName || '—'}
                          {r.vendorRmaNo ? ` (${r.vendorRmaNo})` : ''}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${RMA_BADGE[r.status]}`}>
                            {r.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="inline-flex gap-1">
                            {r.status === 'PENDING' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void advanceRmaStatus(r.id, 'APPROVED')}
                                className="rounded border border-border px-2 py-0.5 text-[11px] hover:bg-muted"
                              >
                                Approve
                              </button>
                            )}
                            {(r.status === 'PENDING' || r.status === 'APPROVED') && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void advanceRmaStatus(r.id, 'SHIPPED')}
                                className="rounded border border-border px-2 py-0.5 text-[11px] hover:bg-muted"
                              >
                                Mark Shipped
                              </button>
                            )}
                            {(r.status === 'APPROVED' || r.status === 'SHIPPED') && (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void advanceRmaStatus(r.id, 'CREDITED')}
                                  className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                                >
                                  Credited
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void advanceRmaStatus(r.id, 'REPLACED')}
                                  className="rounded bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300"
                                >
                                  Replaced
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Immutable Stock Movements Ledger */}
          <div className="space-y-3">
            <h2 className="text-sm font-semibold">Immutable Stock Movements Audit Ledger</h2>
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-muted/50 text-[11px] uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5">Timestamp</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5">Part</th>
                    <th className="px-3 py-2.5">Route (From → To)</th>
                    <th className="px-3 py-2.5 text-right">Qty</th>
                    <th className="px-3 py-2.5">Ref / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {movements.map((m) => (
                    <tr key={m.id} className="hover:bg-muted/30">
                      <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">
                        {formatAbuDhabiDateTime(m.createdAt)}
                      </td>
                      <td className="px-3 py-2">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${MOVEMENT_BADGE[m.movementType] ?? 'bg-muted'}`}>
                          {m.movementType}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="font-semibold">{m.partSku}</span> · {m.partName}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {m.fromWarehouseName ?? 'Supplier / External'} → {m.toWarehouseName ?? (m.ticketReadableId ? `Request ${m.ticketReadableId}` : 'Out')}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold">
                        {m.qty} {m.partUom}
                      </td>
                      <td className="px-3 py-2 max-w-[220px] truncate text-muted-foreground">
                        {m.referenceNo ? `[${m.referenceNo}] ` : ''}
                        {m.notes || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: WAREHOUSE / VAN */}
      {whModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={(e) => void saveWarehouse(e)} className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{whModal.editing ? 'Edit Warehouse / Van' : 'New Warehouse / Technician Van'}</h3>
              <button type="button" onClick={() => setWhModal({ open: false })}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">Type</label>
                <select
                  value={whForm.warehouseType}
                  onChange={(e) => setWhForm({ ...whForm, warehouseType: e.target.value as WarehouseType })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                >
                  {WAREHOUSE_TYPES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Code (optional)</label>
                <input
                  value={whForm.code}
                  disabled={Boolean(whModal.editing)}
                  onChange={(e) => setWhForm({ ...whForm, code: e.target.value })}
                  placeholder="WH_DXB_01"
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            </div>
            <div className="text-xs">
              <label className="mb-1 block font-medium">Name *</label>
              <input
                required
                value={whForm.name}
                onChange={(e) => setWhForm({ ...whForm, name: e.target.value })}
                placeholder="e.g. Dubai Central Parts Hub or Van — Ahmed"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              />
            </div>
            {whForm.warehouseType === 'VAN' && (
              <div className="text-xs">
                <label className="mb-1 block font-medium">Linked Technician</label>
                <select
                  value={whForm.technicianId}
                  onChange={(e) => setWhForm({ ...whForm, technicianId: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                >
                  <option value="">— Unassigned Van —</option>
                  {technicians.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.fullName} ({t.employeeCode})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="text-xs">
              <label className="mb-1 block font-medium">Address / Base Location</label>
              <input
                value={whForm.address}
                onChange={(e) => setWhForm({ ...whForm, address: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setWhModal({ open: false })} className="rounded-lg border border-border px-3 py-1.5 text-xs">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground">
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: PART CATALOG */}
      {partModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={(e) => void savePart(e)} className="w-full max-w-lg rounded-xl border border-border bg-card p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{partModal.editing ? 'Edit Part SKU' : 'New Part SKU'}</h3>
              <button type="button" onClick={() => setPartModal({ open: false })}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">SKU *</label>
                <input
                  required
                  disabled={Boolean(partModal.editing)}
                  value={partForm.sku}
                  onChange={(e) => setPartForm({ ...partForm, sku: e.target.value })}
                  placeholder="HVAC-CAP-45UF"
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Category</label>
                <select
                  value={partForm.category}
                  onChange={(e) => setPartForm({ ...partForm, category: e.target.value as PartCategory })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                >
                  {PART_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c.replace('_', ' ')}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="text-xs">
              <label className="mb-1 block font-medium">Part Name *</label>
              <input
                required
                value={partForm.name}
                onChange={(e) => setPartForm({ ...partForm, name: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              />
            </div>
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">UoM</label>
                <select
                  value={partForm.uom}
                  onChange={(e) => setPartForm({ ...partForm, uom: e.target.value as PartUom })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                >
                  {PART_UOMS.map((u) => (
                    <option key={u} value={u}>{u}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Unit Cost ({partForm.currency})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={partForm.unitCost}
                  onChange={(e) => setPartForm({ ...partForm, unitCost: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Sell Price ({partForm.currency})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={partForm.unitSellPrice}
                  onChange={(e) => setPartForm({ ...partForm, unitSellPrice: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">Default Supplier</label>
                <input
                  value={partForm.defaultSupplierName}
                  onChange={(e) => setPartForm({ ...partForm, defaultSupplierName: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Warranty (months)</label>
                <input
                  type="number"
                  min="0"
                  value={partForm.warrantyMonths}
                  onChange={(e) => setPartForm({ ...partForm, warrantyMonths: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={partForm.isSerialized}
                onChange={(e) => setPartForm({ ...partForm, isSerialized: e.target.checked })}
              />
              Serialized part (requires serial number on work-order consumption)
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPartModal({ open: false })} className="rounded-lg border border-border px-3 py-1.5 text-xs">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground">
                Save Part
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: STOCK OPERATIONS */}
      {opModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={(e) => void submitStockOp(e)} className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {opModal === 'RECEIVE' && 'Receive Stock into Warehouse'}
                {opModal === 'TRANSFER' && 'Atomic Warehouse / Van Transfer'}
                {opModal === 'ADJUST' && 'Cycle Count Stock Adjustment'}
                {opModal === 'SET_PAR' && 'Set Min / Max Par Levels'}
              </h3>
              <button type="button" onClick={() => setOpModal(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block font-medium">Part SKU *</label>
              <select
                required
                value={opForm.partId}
                onChange={(e) => setOpForm({ ...opForm, partId: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              >
                {parts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name}
                  </option>
                ))}
              </select>
            </div>

            {opModal === 'TRANSFER' ? (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium">From Location *</label>
                  <select
                    required
                    value={opForm.fromWarehouseId}
                    onChange={(e) => setOpForm({ ...opForm, fromWarehouseId: e.target.value })}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>[{w.warehouseType}] {w.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium">To Location / Van *</label>
                  <select
                    required
                    value={opForm.toWarehouseId}
                    onChange={(e) => setOpForm({ ...opForm, toWarehouseId: e.target.value })}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>[{w.warehouseType}] {w.name}</option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div>
                <label className="mb-1 block font-medium">Warehouse / Van *</label>
                <select
                  required
                  value={opForm.warehouseId}
                  onChange={(e) => setOpForm({ ...opForm, warehouseId: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>[{w.warehouseType}] {w.name}</option>
                  ))}
                </select>
              </div>
            )}

            {(opModal === 'RECEIVE' || opModal === 'TRANSFER') && (
              <div>
                <label className="mb-1 block font-medium">Quantity *</label>
                <input
                  required
                  type="number"
                  step="0.001"
                  min="0.001"
                  value={opForm.qty}
                  onChange={(e) => setOpForm({ ...opForm, qty: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            )}

            {opModal === 'ADJUST' && (
              <div>
                <label className="mb-1 block font-medium">New Counted On-Hand Qty *</label>
                <input
                  required
                  type="number"
                  step="0.001"
                  min="0"
                  value={opForm.newQtyOnHand}
                  onChange={(e) => setOpForm({ ...opForm, newQtyOnHand: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            )}

            {opModal === 'SET_PAR' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium">Min Par Level</label>
                  <input
                    type="number"
                    min="0"
                    value={opForm.minParLevel}
                    onChange={(e) => setOpForm({ ...opForm, minParLevel: e.target.value })}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium">Max Par Level</label>
                  <input
                    type="number"
                    min="0"
                    value={opForm.maxParLevel}
                    onChange={(e) => setOpForm({ ...opForm, maxParLevel: e.target.value })}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium">Reference / PO #</label>
                <input
                  value={opForm.referenceNo}
                  onChange={(e) => setOpForm({ ...opForm, referenceNo: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Notes</label>
                <input
                  value={opForm.notes}
                  onChange={(e) => setOpForm({ ...opForm, notes: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setOpModal(null)} className="rounded-lg border border-border px-3 py-1.5">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-1.5 font-medium text-primary-foreground">
                Confirm
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: WORK ORDER PART */}
      {woModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={(e) => void submitWorkOrderPart(e)} className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Reserve / Consume Part on Work Order</h3>
              <button type="button" onClick={() => setWoModalOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex gap-2">
              {(['CONSUME', 'RESERVE'] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => setWoForm({ ...woForm, action: a })}
                  className={`flex-1 rounded-lg border py-1.5 font-medium ${
                    woForm.action === a ? 'border-primary bg-primary/10 text-primary' : 'border-border'
                  }`}
                >
                  {a === 'CONSUME' ? 'Consume Now (+ Cost Ledger)' : 'Reserve for Visit'}
                </button>
              ))}
            </div>
            <div>
              <label className="mb-1 block font-medium">Service Request *</label>
              <select
                required
                value={woForm.ticketId}
                onChange={(e) => setWoForm({ ...woForm, ticketId: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              >
                {tickets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.readableId ?? t.id.slice(0, 8)} — {t.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-medium">Source Warehouse / Van *</label>
              <select
                required
                value={woForm.warehouseId}
                onChange={(e) => setWoForm({ ...woForm, warehouseId: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>[{w.warehouseType}] {w.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-medium">Part SKU *</label>
              <select
                required
                value={woForm.partId}
                onChange={(e) => setWoForm({ ...woForm, partId: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              >
                {parts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name} {p.isSerialized ? '(S/N required)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium">Qty *</label>
                <input
                  required
                  type="number"
                  step="0.001"
                  min="0.001"
                  value={woForm.qty}
                  onChange={(e) => setWoForm({ ...woForm, qty: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Serial Number</label>
                <input
                  value={woForm.serialNumber}
                  onChange={(e) => setWoForm({ ...woForm, serialNumber: e.target.value })}
                  placeholder="Required if serialized"
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setWoModalOpen(false)} className="rounded-lg border border-border px-3 py-1.5">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-1.5 font-medium text-primary-foreground">
                Submit
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: LOG RMA */}
      {rmaModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={(e) => void submitRma(e)} className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Log Defective Part RMA Return</h3>
              <button type="button" onClick={() => setRmaModalOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block font-medium">Part SKU *</label>
              <select
                required
                value={rmaForm.partId}
                onChange={(e) => setRmaForm({ ...rmaForm, partId: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              >
                {parts.map((p) => (
                  <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium">Qty *</label>
                <input
                  required
                  type="number"
                  min="1"
                  value={rmaForm.qty}
                  onChange={(e) => setRmaForm({ ...rmaForm, qty: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Serial Number</label>
                <input
                  value={rmaForm.serialNumber}
                  onChange={(e) => setRmaForm({ ...rmaForm, serialNumber: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-medium">Defect Reason *</label>
              <input
                required
                value={rmaForm.defectReason}
                onChange={(e) => setRmaForm({ ...rmaForm, defectReason: e.target.value })}
                placeholder="e.g. Burnt coil on commissioning / DOA optical port"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium">Vendor Name</label>
                <input
                  value={rmaForm.vendorName}
                  onChange={(e) => setRmaForm({ ...rmaForm, vendorName: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Vendor RMA Ref</label>
                <input
                  value={rmaForm.vendorRmaNo}
                  onChange={(e) => setRmaForm({ ...rmaForm, vendorRmaNo: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={rmaForm.deductFromStock}
                onChange={(e) => setRmaForm({ ...rmaForm, deductFromStock: e.target.checked })}
              />
              Deduct defective unit from selected warehouse stock (logs RMA_OUT movement)
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setRmaModalOpen(false)} className="rounded-lg border border-border px-3 py-1.5">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-1.5 font-medium text-primary-foreground">
                Create RMA
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
