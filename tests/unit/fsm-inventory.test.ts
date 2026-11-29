import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import {
  STARTER_PARTS_CATALOG,
  canTransitionRmaStatus,
  computeAvailableQty,
  computeWorkOrderPartPricing,
  evaluateReplenishmentAlert,
  validatePartInput,
  validateTransferInput,
  validateWarehouseInput,
} from '@/lib/service-tickets/inventory';
import { checkFsmPermission } from '@/lib/service-tickets/workforce';
import { renderPdf } from '@/lib/pdf/render';
import { FieldServiceReportPdf } from '@/lib/pdf/templates/field-service-report';

describe('FSM Inventory & Technician Van Stock (Phase 2A — PR 7)', () => {
  it('computes available stock & par-level replenishment alerts accurately', () => {
    expect(computeAvailableQty(10, 3)).toBe(7);
    expect(computeAvailableQty(2, 5)).toBe(0);

    // No par configured -> OK
    expect(
      evaluateReplenishmentAlert({ qtyOnHand: 0, qtyReserved: 0, minParLevel: 0, maxParLevel: 0 }),
    ).toMatchObject({ severity: 'OK', belowPar: false, suggestedRestockQty: 0 });

    // Above par -> OK
    expect(
      evaluateReplenishmentAlert({ qtyOnHand: 15, qtyReserved: 3, minParLevel: 10, maxParLevel: 30 }),
    ).toMatchObject({ qtyAvailable: 12, severity: 'OK', belowPar: false });

    // Low (between 50% and 100% of min par)
    expect(
      evaluateReplenishmentAlert({ qtyOnHand: 10, qtyReserved: 2, minParLevel: 10, maxParLevel: 25 }),
    ).toMatchObject({ qtyAvailable: 8, severity: 'LOW', belowPar: true, deficit: 2, suggestedRestockQty: 17 });

    // Critical (<= 50% of min par)
    expect(
      evaluateReplenishmentAlert({ qtyOnHand: 6, qtyReserved: 2, minParLevel: 10, maxParLevel: 20 }),
    ).toMatchObject({ qtyAvailable: 4, severity: 'CRITICAL', belowPar: true, deficit: 6, suggestedRestockQty: 16 });

    // Out of stock (available == 0)
    expect(
      evaluateReplenishmentAlert({ qtyOnHand: 3, qtyReserved: 3, minParLevel: 5, maxParLevel: 15 }),
    ).toMatchObject({ qtyAvailable: 0, severity: 'OUT_OF_STOCK', belowPar: true, suggestedRestockQty: 15 });
  });

  it('calculates work order parts pricing honoring AMC comprehensive, OEM warranty, consumables & discounts', () => {
    // 1. Active AMC Comprehensive covering spare parts -> billable 0, payer TENANT
    const amcPart = computeWorkOrderPartPricing({
      partCategory: 'SPARE_PART',
      unitCost: 50,
      unitSellPrice: 120,
      qty: 2,
      contract: {
        contractId: 'c1',
        contractType: 'AMC_COMPREHENSIVE',
        status: 'ACTIVE',
        partsCovered: true,
        consumablesCovered: false,
        partsDiscountPct: 0,
      },
    });
    expect(amcPart).toMatchObject({
      coveredByContract: true,
      billableAmount: 0,
      discountPct: 100,
      payerType: 'TENANT',
      customerRechargeStatus: 'NOT_APPLICABLE',
    });

    // 2. Consumable under same AMC (consumablesCovered = false, partsDiscountPct = 15)
    const consumable = computeWorkOrderPartPricing({
      partCategory: 'CONSUMABLE',
      unitCost: 40,
      unitSellPrice: 100,
      qty: 2,
      contract: {
        contractId: 'c1',
        contractType: 'AMC_COMPREHENSIVE',
        status: 'ACTIVE',
        partsCovered: true,
        consumablesCovered: false,
        partsDiscountPct: 15,
      },
    });
    expect(consumable).toMatchObject({
      coveredByContract: false,
      grossAmount: 200,
      discountPct: 15,
      billableAmount: 170,
      payerType: 'CUSTOMER',
      customerRechargeStatus: 'PENDING',
    });

    // 3. OEM Warranty covering spare parts -> payer WARRANTY
    const oemPart = computeWorkOrderPartPricing({
      partCategory: 'ASSEMBLY',
      unitCost: 210,
      unitSellPrice: 390,
      qty: 1,
      contract: {
        contractId: 'c2',
        contractType: 'OEM_WARRANTY',
        status: 'ACTIVE',
        partsCovered: true,
        consumablesCovered: true,
        partsDiscountPct: 0,
      },
    });
    expect(oemPart).toMatchObject({
      coveredByContract: true,
      billableAmount: 0,
      payerType: 'WARRANTY',
      customerRechargeStatus: 'NOT_APPLICABLE',
    });

    // 4. Walk-in / Expired contract -> full retail chargeable to CUSTOMER
    const expiredContract = computeWorkOrderPartPricing({
      partCategory: 'SPARE_PART',
      unitCost: 50,
      unitSellPrice: 120,
      qty: 3,
      contract: {
        contractId: 'c3',
        contractType: 'AMC_COMPREHENSIVE',
        status: 'EXPIRED',
        partsCovered: true,
        consumablesCovered: true,
        partsDiscountPct: 50,
      },
    });
    expect(expiredContract).toMatchObject({
      coveredByContract: false,
      billableAmount: 360,
      discountPct: 0,
      payerType: 'CUSTOMER',
      customerRechargeStatus: 'PENDING',
    });
  });

  it('validates warehouse, part, transfer inputs and RMA workflow transitions', () => {
    expect(validateWarehouseInput({ name: 'Dubai Central Depot', warehouseType: 'CENTRAL' })).toBeNull();
    expect(validateWarehouseInput({ name: '', warehouseType: 'VAN' })).toContain('required');
    expect(validateWarehouseInput({ name: 'Bad', warehouseType: 'SHIP' })).toContain('Warehouse type');

    expect(
      validatePartInput({ sku: 'HVAC-CAP-45', name: 'Capacitor', category: 'SPARE_PART', uom: 'EA', unitCost: 10, unitSellPrice: 25 }),
    ).toBeNull();
    expect(validatePartInput({ sku: '', name: 'Capacitor' })).toContain('SKU');
    expect(validatePartInput({ sku: 'X', name: 'X', unitCost: -1 })).toContain('Unit cost');

    expect(
      validateTransferInput({ fromWarehouseId: 'a', toWarehouseId: 'a', partId: 'p', qty: 1 }),
    ).toContain('different');
    expect(
      validateTransferInput({ fromWarehouseId: 'a', toWarehouseId: 'b', partId: 'p', qty: 0 }),
    ).toContain('greater than zero');
    expect(
      validateTransferInput({ fromWarehouseId: 'a', toWarehouseId: 'b', partId: 'p', qty: 2 }),
    ).toBeNull();

    expect(canTransitionRmaStatus('PENDING', 'APPROVED')).toBe(true);
    expect(canTransitionRmaStatus('APPROVED', 'SHIPPED')).toBe(true);
    expect(canTransitionRmaStatus('SHIPPED', 'CREDITED')).toBe(true);
    expect(canTransitionRmaStatus('CREDITED', 'PENDING')).toBe(false);
    expect(canTransitionRmaStatus('REJECTED', 'SHIPPED')).toBe(false);

    expect(STARTER_PARTS_CATALOG.length).toBeGreaterThanOrEqual(8);
    expect(STARTER_PARTS_CATALOG.some((p) => p.isSerialized)).toBe(true);
  });

  it('enforces granular FSM RBAC separation between inventory:manage and inventory:consume', () => {
    // Field Technician can consume van stock but cannot administer warehouse catalog
    expect(
      checkFsmPermission({
        platformRole: 'USER',
        fsmScopes: [{ fsmRole: 'FSM_TECHNICIAN', territoryId: null, teamId: null }],
        action: 'inventory:consume',
      }).allowed,
    ).toBe(true);
    expect(
      checkFsmPermission({
        platformRole: 'USER',
        fsmScopes: [{ fsmRole: 'FSM_TECHNICIAN', territoryId: null, teamId: null }],
        action: 'inventory:manage',
      }).allowed,
    ).toBe(false);

    // Dispatcher can manage & consume
    expect(
      checkFsmPermission({
        platformRole: 'USER',
        fsmScopes: [{ fsmRole: 'FSM_DISPATCHER', territoryId: null, teamId: null }],
        action: 'inventory:manage',
      }).allowed,
    ).toBe(true);

    // Viewer is denied both
    expect(
      checkFsmPermission({
        platformRole: 'USER',
        fsmScopes: [{ fsmRole: 'FSM_VIEWER', territoryId: null, teamId: null }],
        action: 'inventory:consume',
      }).allowed,
    ).toBe(false);
  });

  it('renders a binary Field Service Report PDF including Spare Parts & Materials Consumed', async () => {
    const buf = await renderPdf(
      createElement(FieldServiceReportPdf, {
        lang: 'en',
        data: {
          id: '11111111-1111-4111-8111-111111111111',
          reportNumber: 'FSR-2026-0099',
          createdAt: '2026-11-29T10:00:00Z',
          signedAt: '2026-11-29T11:30:00Z',
          vendor: { name: 'Fleet360 FSM Services' },
          ticket: {
            id: '22222222-2222-4222-8222-222222222222',
            readableId: 'TKT-9099',
            title: 'Chiller Compressor Fault & ONT Swap',
            ticketType: 'MAINTENANCE',
            priority: 'High',
            status: 'Resolved',
            customerName: 'Emaar Facilities',
            siteName: 'Downtown Tower 2',
          },
          workPerformed: 'Replaced dual run capacitor and swapped defective GPON ONT from van stock.',
          checklists: [],
          partsUsed: [
            {
              sku: 'HVAC-CAP-45UF',
              name: 'Dual Run Capacitor 45/5 uF',
              qty: 1,
              uom: 'EA',
              warehouseName: 'Van - Ahmed',
              coveredByContract: true,
              billableAmount: 0,
              currency: 'AED',
            },
            {
              sku: 'TEL-ONT-GPON4',
              name: 'GPON ONT 4-Port',
              qty: 1,
              uom: 'EA',
              serialNumber: 'ONT-99887766',
              warehouseName: 'Van - Ahmed',
              coveredByContract: false,
              billableAmount: 390,
              currency: 'AED',
            },
          ],
          beforePhotoUrls: [],
          afterPhotoUrls: [],
          customerSignerName: 'Tariq Al Mansoori',
          leadTechnicianName: 'Ahmed Hassan',
        },
      }),
    );

    expect(buf.byteLength).toBeGreaterThan(1500);
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});
