export const dynamic = 'force-dynamic';

import type { Metadata, Viewport } from 'next';
import React from 'react';
import PortalShell from './portal-shell';

export const metadata: Metadata = {
  title: 'Fleet360 Customer Portal',
  description:
    'Raise and track Field Service & Transport requests, view live technician ETA, and download signed Field Service Reports.',
  manifest: '/manifest-customer-portal.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Customer Portal',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
  themeColor: '#2563eb',
};

export default function CustomerPortalLayout({ children }: { children: React.ReactNode }) {
  return <PortalShell>{children}</PortalShell>;
}
