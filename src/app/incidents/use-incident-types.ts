'use client';
/** The tenant's active incident types (Incidents › Incident Types), built-ins until loaded. */
import { useEffect, useState } from 'react';
import { BUILT_IN_TYPES } from '@/lib/incidents/types';

export interface IncidentTypeOption { code: string; name: string }

const FALLBACK: IncidentTypeOption[] = BUILT_IN_TYPES.map((t) => ({ code: t.code, name: t.name }));

export function useIncidentTypes(): IncidentTypeOption[] {
  const [types, setTypes] = useState<IncidentTypeOption[]>(FALLBACK);
  useEffect(() => {
    let live = true;
    fetch('/api/incidents/types?active=1', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && Array.isArray(d?.types) && d.types.length) {
          setTypes(d.types.map((t: IncidentTypeOption) => ({ code: t.code, name: t.name })));
        }
      })
      .catch(() => { /* keep built-ins */ });
    return () => { live = false; };
  }, []);
  return types;
}
