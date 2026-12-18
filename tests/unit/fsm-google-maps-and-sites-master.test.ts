import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi } from 'vitest';
import type { TxClient } from '@/lib/rls';
import {
  CustomerContextError,
  listAllCustomerSites,
  createCustomerSite,
  updateCustomerSite,
  deleteCustomerSite,
} from '@/lib/service-tickets/customer-context';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('FSM Google Maps Site Tagging & Entities / Sites Master', () => {
  describe('UI & Navigation Wiring', () => {
    it('uses GoogleMapPickerModal instead of Mapbox LocationPickerModal in FSM Add Entity / Site dialog', () => {
      const formSrc = read('src/app/(app)/service-tickets/components/new-service-request-form.tsx');
      expect(formSrc).toContain("from '@/components/logistics/GoogleMapPickerModal'");
      expect(formSrc).toContain('<GoogleMapPickerModal');
      expect(formSrc).not.toContain('LocationPickerModal');
      expect(formSrc).toContain('href="/service-tickets/sites"');
    });

    it('uses GoogleMapPickerModal in the shared CustomerSitesMaster component', () => {
      const masterSrc = read('src/components/customers/CustomerSitesMaster.tsx');
      expect(masterSrc).toContain("from '@/components/logistics/GoogleMapPickerModal'");
      expect(masterSrc).toContain('<GoogleMapPickerModal');
      expect(masterSrc).not.toContain('LocationPickerModal');
      expect(masterSrc).toContain('https://www.google.com/maps?q=');
    });

    it('wires Entities / Sites Master pages, navigation sub-pages, and module headers across Customer Mgmt and FSM', () => {
      const custSitesPage = read('src/app/(app)/customer-mgmt/sites/page.tsx');
      expect(custSitesPage).toContain('apiBase="/api/customers/sites"');

      const fsmSitesPage = read('src/app/(app)/service-tickets/sites/page.tsx');
      expect(fsmSitesPage).toContain('apiBase="/api/service-tickets/sites"');

      const navSrc = read('src/lib/nav/modules.ts');
      expect(navSrc).toContain("href: '/customer-mgmt/sites'");
      expect(navSrc).toContain("href: '/service-tickets/sites'");

      const dirSrc = read('src/app/platform/modules-directory.ts');
      expect(dirSrc).toContain("href: '/customer-mgmt/sites'");

      const custHeaderSrc = read('src/app/(app)/customer-mgmt/page.tsx');
      expect(custHeaderSrc).toContain('href="/customer-mgmt/sites"');

      const fsmHeaderSrc = read('src/app/(app)/service-tickets/page.tsx');
      expect(fsmHeaderSrc).toContain("'/service-tickets/sites'");
      expect(fsmHeaderSrc).toContain('FSM Modules');
    });

    it('uses Google Maps on Dispatch Live Field Map, offers duration chips in Schedule Visit, and themes FSM pages for Light/Dark mode', () => {
      const liveMapSrc = read('src/app/(app)/service-tickets/components/fsm-live-field-map.tsx');
      expect(liveMapSrc).toContain("from '@/lib/google-maps-loader'");
      expect(liveMapSrc).toContain('loadGoogleMaps');
      expect(liveMapSrc).not.toContain('mapboxgl');
      expect(liveMapSrc).not.toContain('NEXT_PUBLIC_MAPBOX_TOKEN');

      const dispatchSrc = read('src/app/(app)/service-tickets/dispatch/page.tsx');
      expect(dispatchSrc).toContain('VISIT_DURATION_PRESETS');
      expect(dispatchSrc).toContain('30m');
      expect(dispatchSrc).toContain('1h');
      expect(dispatchSrc).toContain('2h');
      expect(dispatchSrc).toContain('4h');

      for (const rel of [
        'src/app/(app)/service-tickets/page.tsx',
        'src/app/(app)/service-tickets/catalog/page.tsx',
        'src/app/(app)/service-tickets/components/forward-ticket-modal.tsx',
      ]) {
        const src = read(rel);
        expect(src, `${rel} should not hardcode dark bg-slate-900`).not.toContain('bg-slate-900');
        expect(src, `${rel} should not hardcode dark bg-slate-800`).not.toContain('bg-slate-800');
      }
    });
  });

  describe('Customer Sites Master Domain CRUD', () => {
    const TENANT_ID = '45eb28d1-5b53-47ef-8d94-c3adbaec06f2';

    it('listAllCustomerSites hydrates customer codes with preserved hyphens, coordinates, and counts', async () => {
      const queryMock = vi.fn().mockResolvedValueOnce([
        {
          id: 'site-1',
          customer_id: 'cust-1',
          name: 'Burjeel Medical City — Mussafah',
          code: 'BMC-AUH-01',
          address: '28th Street, Mohamed Bin Zayed City',
          city: 'Abu Dhabi',
          latitude: '24.340112',
          longitude: '54.534981',
          contact_person: 'Facility Manager',
          contact_mobile: '+971501234567',
          contact_email: 'fm@burjeel.example',
          is_active: true,
          customer_name: 'Burjeel Holdings',
          customer_code: 'EXL-CORP-BRJ-27001',
          asset_count: '4',
          request_count: '12',
          created_at: '2026-12-08T06:00:00Z',
          updated_at: '2026-12-08T06:00:00Z',
        },
      ]);
      const tx = { $queryRawUnsafe: queryMock } as unknown as TxClient;

      const sites = await listAllCustomerSites(tx, TENANT_ID, {
        customerId: 'cust-1',
        includeInactive: false,
      });

      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(queryMock.mock.calls[0][1]).toBe(TENANT_ID);
      expect(queryMock.mock.calls[0][2]).toBe('cust-1');
      expect(queryMock.mock.calls[0][3]).toBe(false);

      expect(sites).toHaveLength(1);
      expect(sites[0]).toMatchObject({
        id: 'site-1',
        customerId: 'cust-1',
        customerName: 'Burjeel Holdings',
        customerCode: 'EXL-CORP-BRJ-27001',
        name: 'Burjeel Medical City — Mussafah',
        code: 'BMC-AUH-01',
        latitude: 24.340112,
        longitude: 54.534981,
        isActive: true,
        assetCount: 4,
        requestCount: 12,
      });
    });

    it('createCustomerSite validates coordinates and required site name', async () => {
      const customerRow = {
        id: 'cust-1',
        customer_code: 'EXL-CORP-BRJ-27001',
        name_en: 'Burjeel Holdings',
        contact_person: null,
        phone: null,
        mobile: null,
        email: null,
        address: null,
        city: 'Abu Dhabi',
      };
      const queryMock = vi.fn().mockResolvedValue([customerRow]);
      const tx = { $queryRawUnsafe: queryMock } as unknown as TxClient;

      await expect(
        createCustomerSite(tx, TENANT_ID, 'cust-1', { name: '   ' }),
      ).rejects.toThrow(CustomerContextError);

      await expect(
        createCustomerSite(tx, TENANT_ID, 'cust-1', {
          name: 'Invalid Coord Site',
          latitude: 125.5,
          longitude: 55.2,
        }),
      ).rejects.toThrow('Map location is not valid.');
    });

    it('updateCustomerSite updates site metadata, pin coordinates, and active status', async () => {
      const existingSiteRow = {
        id: 'site-1',
        customer_id: 'cust-1',
        name: 'Old Name',
        code: 'S-01',
        address: 'Old Address',
        city: 'Dubai',
        latitude: 25.2,
        longitude: 55.27,
        contact_person: 'Ali',
        contact_mobile: '+971500000001',
        contact_email: 'ali@example.com',
      };
      const hydratedMasterRow = {
        ...existingSiteRow,
        name: 'Updated Tower A',
        latitude: '25.197197',
        longitude: '55.274376',
        is_active: false,
        customer_name: 'Demo Corp',
        customer_code: 'DEMO-001',
        asset_count: 1,
        request_count: 3,
        created_at: '2026-12-08T06:00:00Z',
        updated_at: '2026-12-08T07:00:00Z',
      };

      const queryMock = vi
        .fn()
        .mockResolvedValueOnce([existingSiteRow]) // getCustomerSite
        .mockResolvedValueOnce([{ id: 'site-1' }]) // UPDATE
        .mockResolvedValueOnce([hydratedMasterRow]); // listAllCustomerSites
      const tx = { $queryRawUnsafe: queryMock } as unknown as TxClient;

      const updated = await updateCustomerSite(tx, TENANT_ID, 'site-1', {
        name: 'Updated Tower A',
        latitude: 25.197197,
        longitude: 55.274376,
        isActive: false,
      });

      expect(updated.name).toBe('Updated Tower A');
      expect(updated.latitude).toBe(25.197197);
      expect(updated.longitude).toBe(55.274376);
      expect(updated.isActive).toBe(false);
    });

    it('deleteCustomerSite soft-deletes within tenant scope and throws 404 if not found', async () => {
      const queryMock = vi
        .fn()
        .mockResolvedValueOnce([{ id: 'site-1', name: 'Warehouse 2' }])
        .mockResolvedValueOnce([]);
      const tx = { $queryRawUnsafe: queryMock } as unknown as TxClient;

      const deleted = await deleteCustomerSite(tx, TENANT_ID, 'site-1');
      expect(deleted).toEqual({ id: 'site-1', name: 'Warehouse 2' });
      expect(String(queryMock.mock.calls[0][0])).toContain('deleted_at = NOW()');

      await expect(deleteCustomerSite(tx, TENANT_ID, 'missing-site')).rejects.toThrow(
        'Entity / site not found.',
      );
    });
  });
});
