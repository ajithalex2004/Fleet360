import React from 'react';
import AmbulanceShell from './ambulance-shell';

export default function AmbulanceLayout({ children }: { children: React.ReactNode }) {
  return <AmbulanceShell>{children}</AmbulanceShell>;
}
