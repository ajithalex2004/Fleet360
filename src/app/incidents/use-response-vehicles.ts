'use client';
/** The tenant's response vehicles, whether each is free, and where it last was. */
import { useCallback, useEffect, useState } from 'react';
import type { ResponseVehicleView } from '@/lib/incidents/vehicle-list';

export interface ResponseVehicles {
  vehicles: ResponseVehicleView[]; types: Array<{ id: string; name: string }>;
  loading: boolean; error: string; reload: () => Promise<void>;
}

/** `enabled: false` loads nothing (the caller already has the list). */
export function useResponseVehicles(enabled = true): ResponseVehicles {
  const [vehicles, setVehicles] = useState<ResponseVehicleView[]>([]);
  const [types, setTypes] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/incidents/response-vehicles', { cache: 'no-store' });
      const d = await res.json();
      if (!res.ok || d.available === false) { setError(d.error ?? 'Response vehicles are unavailable'); setVehicles([]); return; }
      setVehicles(d.vehicles ?? []);
      setTypes(d.vehicleTypes ?? []);
    } catch { setError('Network error'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (enabled) void reload(); }, [enabled, reload]);

  return { vehicles, types, loading, error, reload };
}
