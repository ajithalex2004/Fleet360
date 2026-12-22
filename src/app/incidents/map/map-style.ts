/** Colours and layer toggles shared by the Incidents map and its side list. */
import type { MapVehicle } from '@/lib/incidents/map';

export const SEVERITY_COLOR: Record<string, string> = {
  CRITICAL: '#DC2626', HIGH: '#EA580C', MEDIUM: '#D97706', LOW: '#2563EB',
};

/** Green free, amber on an incident, grey unavailable or not communicating. */
export function vehicleColor(v: Pick<MapVehicle, 'state' | 'online'>): string {
  if (!v.online) return '#64748B';
  return v.state === 'FREE' ? '#10B981' : v.state === 'BUSY' ? '#F59E0B' : '#94A3B8';
}

export interface MapLayers { incidents: boolean; freeVehicles: boolean; busyVehicles: boolean; zones: boolean; geofences: boolean }
