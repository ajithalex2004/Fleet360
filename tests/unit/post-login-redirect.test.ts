import { describe, it, expect } from 'vitest';
import {
  resolveMobileLoginSurface,
  resolveSafePostLoginPath,
} from '@/lib/auth/post-login-redirect';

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

describe('resolveMobileLoginSurface', () => {
  it('renders dedicated technician sign-in UI for /technician-app next paths, ?app=technician, or technician APK', () => {
    expect(resolveMobileLoginSurface({ nextParam: '/technician-app' })).toBe('technician');
    expect(resolveMobileLoginSurface({ nextParam: '/technician-app?tab=jobs' })).toBe('technician');
    expect(resolveMobileLoginSurface({ appParam: 'technician' })).toBe('technician');
    expect(resolveMobileLoginSurface({ nativeVariant: 'technician' })).toBe('technician');
  });

  it('renders dedicated driver sign-in UI for /driver-app next paths, ?app=driver, or driver APK', () => {
    expect(resolveMobileLoginSurface({ nextParam: '/driver-app' })).toBe('driver');
    expect(resolveMobileLoginSurface({ nextParam: '/driver-app/today' })).toBe('driver');
    expect(resolveMobileLoginSurface({ appParam: 'driver' })).toBe('driver');
    expect(resolveMobileLoginSurface({ nativeVariant: 'driver' })).toBe('driver');
  });

  it('keeps standard desktop web login for regular portal paths', () => {
    expect(resolveMobileLoginSurface({})).toBe('web');
    expect(resolveMobileLoginSurface({ nextParam: '/platform' })).toBe('web');
    expect(resolveMobileLoginSurface({ nextParam: '/service-tickets' })).toBe('web');
  });
});
