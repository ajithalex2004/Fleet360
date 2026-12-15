import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TERRITORY_RADIUS_KM,
  MAX_TERRITORY_RADIUS_KM,
  MIN_TERRITORY_RADIUS_KM,
  clampTerritoryRadiusKm,
  computePolygonAreaKm2,
  computePolygonCentroid,
  extractAreaNameFromGeocode,
  extractCityFromGeocode,
  fromGeoJsonPolygon,
  metersToTerritoryKm,
  roundCoord,
  territoryColorAt,
  territoryKmToMeters,
  toGeoJsonPolygon,
  zoomForRadiusKm,
} from '@/lib/service-tickets/territory-map';
import { isPointInPolygon, matchTerritoryForSite, type FsmTerritory } from '@/lib/service-tickets/workforce';

describe('FSM territory Google Maps plotting helpers', () => {
  it('clamps and converts territory radius between kilometers and meters', () => {
    expect(clampTerritoryRadiusKm(12.34)).toBe(12.3);
    expect(clampTerritoryRadiusKm(0.1)).toBe(MIN_TERRITORY_RADIUS_KM);
    expect(clampTerritoryRadiusKm(999)).toBe(MAX_TERRITORY_RADIUS_KM);
    expect(clampTerritoryRadiusKm(NaN)).toBe(DEFAULT_TERRITORY_RADIUS_KM);
    expect(clampTerritoryRadiusKm(-5)).toBe(DEFAULT_TERRITORY_RADIUS_KM);

    expect(metersToTerritoryKm(15450)).toBe(15.5);
    expect(metersToTerritoryKm(200)).toBe(MIN_TERRITORY_RADIUS_KM);
    expect(territoryKmToMeters(15)).toBe(15000);
    expect(territoryKmToMeters(0.5)).toBe(500);
  });

  it('rounds coordinates to 5 decimal places and chooses appropriate zoom levels', () => {
    expect(roundCoord(25.080512345)).toBe(25.08051);
    expect(roundCoord(55.140398765)).toBe(55.1404);

    expect(zoomForRadiusKm(1)).toBe(14);
    expect(zoomForRadiusKm(5)).toBe(12);
    expect(zoomForRadiusKm(15)).toBe(11);
    expect(zoomForRadiusKm(30)).toBe(10);
    expect(zoomForRadiusKm(60)).toBe(9);
    expect(zoomForRadiusKm(150)).toBe(8);
  });

  it('extracts UAE city / emirate and area names from Google Geocoder results', () => {
    const dubaiMarinaResults = [
      {
        formatted_address: 'Dubai Marina - Dubai - United Arab Emirates',
        address_components: [
          { long_name: 'Dubai Marina', types: ['sublocality_level_1', 'sublocality', 'political'] },
          { long_name: 'Dubai', types: ['locality', 'political'] },
          { long_name: 'Dubai', types: ['administrative_area_level_1', 'political'] },
          { long_name: 'United Arab Emirates', types: ['country', 'political'] },
        ],
      },
    ];
    expect(extractCityFromGeocode(dubaiMarinaResults)).toBe('Dubai');
    expect(extractAreaNameFromGeocode(dubaiMarinaResults)).toBe('Dubai Marina');

    // Emirate fallback when locality is absent (common in Abu Dhabi industrial corridors)
    const mussafahResults = [
      {
        formatted_address: 'Mussafah Industrial - Abu Dhabi - United Arab Emirates',
        address_components: [
          { long_name: 'Mussafah', types: ['neighborhood', 'political'] },
          { long_name: 'Abu Dhabi', types: ['administrative_area_level_1', 'political'] },
        ],
      },
    ];
    expect(extractCityFromGeocode(mussafahResults)).toBe('Abu Dhabi');
    expect(extractAreaNameFromGeocode(mussafahResults)).toBe('Mussafah');

    expect(extractCityFromGeocode([])).toBeNull();
    expect(extractAreaNameFromGeocode(null)).toBeNull();
  });

  it('assigns deterministic colors from palette regardless of index', () => {
    expect(territoryColorAt(0)).toMatch(/^#[0-9a-f]{6}$/i);
    expect(territoryColorAt(0)).toBe(territoryColorAt(8));
    expect(territoryColorAt(-3)).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('converts Polygon Zone vertices to/from RFC 7946 GeoJSON and computes centroid & area', () => {
    const square = [
      { lat: 25.05, lng: 55.1 },
      { lat: 25.05, lng: 55.2 },
      { lat: 25.15, lng: 55.2 },
      { lat: 25.15, lng: 55.1 },
    ];
    const geo = toGeoJsonPolygon(square);
    expect(geo).not.toBeNull();
    expect(geo?.type).toBe('Polygon');
    // Closed ring has 5 pairs ([lng, lat])
    expect(geo?.coordinates[0]).toHaveLength(5);
    expect(geo?.coordinates[0][0]).toEqual([55.1, 25.05]);
    expect(geo?.coordinates[0][4]).toEqual([55.1, 25.05]);

    // Round-trip strips duplicate closing vertex
    const restored = fromGeoJsonPolygon(geo);
    expect(restored).toEqual(square);

    // Rejects polygons with fewer than 3 vertices
    expect(toGeoJsonPolygon(square.slice(0, 2))).toBeNull();

    const centroid = computePolygonCentroid(square);
    expect(centroid).toEqual({ lat: 25.1, lng: 55.15 });

    // 0.1 deg lat (~11.06 km) x 0.1 deg lng (~10.08 km at 25.1N) ~= 111.5 km²
    const areaKm2 = computePolygonAreaKm2(square);
    expect(areaKm2).toBeGreaterThan(105);
    expect(areaKm2).toBeLessThan(120);
  });

  it('performs accurate Point-in-Polygon matching for Polygon Zones', () => {
    const poly = [
      { lat: 25.05, lng: 55.1 },
      { lat: 25.05, lng: 55.2 },
      { lat: 25.15, lng: 55.2 },
      { lat: 25.15, lng: 55.1 },
    ];
    expect(isPointInPolygon(25.1, 55.15, poly)).toBe(true);
    expect(isPointInPolygon(25.25, 55.15, poly)).toBe(false);

    const zones: FsmTerritory[] = [
      {
        id: 'zone-poly',
        tenantId: 't-1',
        code: 'DXB_POLY',
        name: 'Dubai Marina Polygon',
        city: 'Dubai',
        shape: 'POLYGON',
        centerLat: 25.1,
        centerLng: 55.15,
        radiusKm: null,
        polygon: poly,
        isActive: true,
        technicianCount: 1,
        teamCount: 0,
        createdAt: '2026-12-15T00:00:00Z',
        updatedAt: '2026-12-15T00:00:00Z',
      },
    ];
    const inside = matchTerritoryForSite(25.08, 55.14, zones);
    expect(inside?.territory.id).toBe('zone-poly');
    expect(inside?.withinRadius).toBe(true);

    const outside = matchTerritoryForSite(25.22, 55.15, zones);
    expect(outside?.territory.id).toBe('zone-poly');
    expect(outside?.withinRadius).toBe(false);
  });
});
