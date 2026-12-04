import { describe, it, expect } from 'vitest';
import { resolveSafePostLoginPath } from '@/lib/auth/post-login-redirect';

describe('resolveSafePostLoginPath', () => {
  it('preserves valid same-origin return paths like /technician-app', () => {
    expect(resolveSafePostLoginPath('/technician-app', 'TENANT_ADMIN')).toBe('/technician-app');
    expect(resolveSafePostLoginPath('/service-tickets/dispatch', 'FLEET_MANAGER')).toBe('/service-tickets/dispatch');
  });

  it('routes FIELD_TECHNICIAN directly to /technician-app when no next param is present', () => {
    expect(resolveSafePostLoginPath(null, 'FIELD_TECHNICIAN')).toBe('/technician-app');
    expect(resolveSafePostLoginPath('', 'field_technician')).toBe('/technician-app');
  });

  it('defaults non-technician roles to /platform when no next param is present', () => {
    expect(resolveSafePostLoginPath(null, 'TENANT_ADMIN')).toBe('/platform');
    expect(resolveSafePostLoginPath(undefined, 'FLEET_MANAGER')).toBe('/platform');
    expect(resolveSafePostLoginPath(null, null)).toBe('/platform');
  });

  it('blocks open-redirect and unsafe paths', () => {
    for (const bad of [
      '//evil.example/phish',
      'https://evil.example/phish',
      'javascript:alert(1)',
      '/\\evil.example',
      '/api/auth/logout',
      '/login',
      '/login?next=/platform',
    ]) {
      expect(resolveSafePostLoginPath(bad, 'TENANT_ADMIN')).toBe('/platform');
      expect(resolveSafePostLoginPath(bad, 'FIELD_TECHNICIAN')).toBe('/technician-app');
    }
  });
});
