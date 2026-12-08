'use client';

import { CustomerSitesMaster } from '@/components/customers/CustomerSitesMaster';

export default function FsmSitesMasterPage() {
  return (
    <div className="p-6 max-w-7xl mx-auto">
      <CustomerSitesMaster
        apiBase="/api/service-tickets/sites"
        backHref="/service-tickets"
        backLabel="Back to Service Requests"
        accent="violet"
      />
    </div>
  );
}
