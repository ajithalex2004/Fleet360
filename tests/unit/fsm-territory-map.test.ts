import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TERRITORY_RADIUS_KM,
  MAX_TERRITORY_RADIUS_KM,
  MIN_TERRITORY_RADIUS_KM,
  clampTerritoryRadiusKm,
  extractAreaNameFromGeocode,
  extractCityFromGeocode,
  metersToTerritoryKm,
  roundCoord,
  territoryColorAt,
  territoryKmToMeters,
  zoomForRadiusKm,
} from '@/lib/service-tickets/territory-map';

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
});
