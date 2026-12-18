import type { Metadata, Viewport } from 'next';
import React from 'react';

export const metadata: Metadata = {
  title: 'Fleet360 Field Technician',
  description:
    'Offline-first field service technician mobile app — visits, GPS geofenced check-in, QR asset scan, SOP checklists, photos & e-Sign FSR.',
  manifest: '/manifest-technician.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Fleet360 Tech',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
  themeColor: '#059669',
};

export default function TechnicianAppLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
