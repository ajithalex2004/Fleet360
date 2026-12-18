'use client';

import { CustomerSitesMaster } from '@/components/customers/CustomerSitesMaster';

export default function CustomerMgmtSitesPage() {
  return (
    <div className="p-2">
      <CustomerSitesMaster
        apiBase="/api/customers/sites"
        backHref="/customer-mgmt"
        backLabel="Back to Customers"
        accent="cyan"
      />
    </div>
  );
}
