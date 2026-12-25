/**
 * src/services/maintenance-api.ts
 *
 * Canonical typed REST client for Fleet360 Vehicle Master, Workshop,
 * Maintenance Requests, Garages, Quotations, Work Orders, Service Requests,
 * and Alert Configurations.
 *
 * Replaces the legacy `src/services/mockData.ts` and `src/services/api.ts`
 * modules with zero mock arrays and zero hardcoded localhost URLs.
 */

import type {
  Alert,
  Driver,
  Garage,
  MaintenanceRequest,
  Quotation,
  ServiceRequest,
  User,
  Vehicle,
  WorkOrder,
} from '@/types/maintenance';

/** What the server said went wrong, for showing to the user; `fallback` when it did not say. */
export const apiErrorMessage = (e: unknown, fallback: string): string =>
  (e instanceof Error && (e as Error & { userMessage?: string }).userMessage) || fallback;

async function requestJson<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const clean = endpoint.replace(/^\/+/, '');
  const res = await fetch(`/api/${clean}`, {
    cache: 'no-store',
    ...init,
  });

  if (!res.ok) {
    let details = `Status: ${res.status}`;
    let userMessage: string | undefined;
    try {
      const text = await res.text();
      if (text) details += `, Details: ${text}`;
      // 4xx messages are written for the user; a 500's is not.
      const said = res.status < 500 ? (JSON.parse(text) as { error?: unknown }).error : undefined;
      if (typeof said === 'string') userMessage = said;
    } catch {
      // Ignore secondary body-read errors
    }
    const method = init?.method ?? 'GET';
    throw Object.assign(new Error(`Failed to ${method} ${clean} (${details})`), { userMessage });
  }

  return (await res.json()) as T;
}

export const api = {
  get: <T = unknown>(endpoint: string): Promise<T> => requestJson<T>(endpoint),
  post: <T = unknown>(endpoint: string, data: unknown): Promise<T> =>
    requestJson<T>(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  patch: <T = unknown>(endpoint: string, data: unknown): Promise<T> =>
    requestJson<T>(endpoint, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  put: <T = unknown>(endpoint: string, data: unknown): Promise<T> =>
    requestJson<T>(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  delete: <T = unknown>(endpoint: string): Promise<T> =>
    requestJson<T>(endpoint, {
      method: 'DELETE',
    }),
};

// Vehicles
export const getVehicles = () => api.get<Vehicle[]>('vehicles');
export const getVehicleById = (id: string) => api.get<Vehicle>(`vehicles/${id}`);
export const createVehicle = (vehicle: Omit<Vehicle, 'id'>) => api.post<Vehicle>('vehicles', vehicle);
export const updateVehicle = (id: string, updates: Partial<Vehicle>) => api.patch<Vehicle>(`vehicles/${id}`, updates);
export const deleteVehicle = (id: string) => api.delete<unknown>(`vehicles/${id}`);

// Drivers
export const getDrivers = () => api.get<Driver[]>('drivers');
export const getDriverById = (id: string) => api.get<Driver>(`drivers/${id}`);
export const createDriver = (driver: Omit<Driver, 'id'>) => api.post<Driver>('drivers', driver);
export const updateDriver = (id: string, updates: Partial<Driver>) => api.patch<Driver>(`drivers/${id}`, updates);
export const deleteDriver = (id: string) => api.delete<unknown>(`drivers/${id}`);

// Users
export const getUsers = () => api.get<User[]>('users');
export const createUser = (user: Omit<User, 'id'>) => api.post<User>('users', user);
export const updateUser = (id: string, updates: Partial<User>) => api.patch<User>(`users/${id}`, updates);
export const deleteUser = (id: string) => api.delete<unknown>(`users/${id}`);

// Garages
export const getGarages = () => api.get<Garage[]>('garages');
export const createGarage = (garage: Garage) => api.post<Garage>('garages', garage);
export const updateGarage = (id: string, garage: Garage) => api.put<Garage>(`garages/${id}`, garage);
export const deleteGarage = (id: string) => api.delete<unknown>(`garages/${id}`);

// Maintenance Requests
export const getMaintenanceRequests = () => api.get<MaintenanceRequest[]>('maintenance-requests');
export const getMaintenanceRequestById = (id: string) => api.get<MaintenanceRequest>(`maintenance-requests/${id}`);
export const createMaintenanceRequest = (
  request: Omit<MaintenanceRequest, 'id' | 'status' | 'comments'>,
) => api.post<MaintenanceRequest>('maintenance-requests', request);
export const updateMaintenanceRequest = (id: string, updates: Partial<MaintenanceRequest>) =>
  api.patch<MaintenanceRequest>(`maintenance-requests/${id}`, updates);

// Quotations
export const createQuotation = (quotation: Partial<Quotation>) => api.post<Quotation>('quotations', quotation);
export const updateQuotation = (id: string, updates: Partial<Quotation>) =>
  api.patch<Quotation>(`quotations/${id}`, updates);

// Work Orders
export const createWorkOrder = (workOrder: Omit<WorkOrder, 'id'>) =>
  api.post<WorkOrder>('work-orders', workOrder);

// Alerts
export const getAlerts = () => api.get<Alert[]>('alerts');
export const createAlert = (alert: Omit<Alert, 'id'>) => api.post<Alert>('alerts', alert);
export const updateAlert = (id: string, updates: Partial<Alert>) => api.patch<Alert>(`alerts/${id}`, updates);

// Service Requests
export const getServiceRequests = async (): Promise<ServiceRequest[]> => {
  const requests = await api.get<ServiceRequest[]>('service-requests');
  return requests.map((r) => ({
    ...r,
    date: r.date.toString().split('T')[0],
  }));
};

export const createServiceRequest = (request: ServiceRequest) =>
  api.post<ServiceRequest>('service-requests', {
    ...request,
    date: new Date(request.date).toISOString(),
  });

export const updateServiceRequest = (updatedRequest: ServiceRequest) =>
  api.patch<ServiceRequest>(`service-requests/${updatedRequest.id}`, {
    ...updatedRequest,
    date: new Date(updatedRequest.date).toISOString(),
  });

// Alert Configs
export const getAlertConfigs = () => api.get<Record<string, unknown>[]>('alert-configs');
export const createAlertConfig = (config: Record<string, unknown>) =>
  api.post<Record<string, unknown>>('alert-configs', config);
export const updateAlertConfig = (id: string, updates: Record<string, unknown>) =>
  api.patch<Record<string, unknown>>(`alert-configs/${id}`, updates);
export const deleteAlertConfig = (id: string) => api.delete<unknown>(`alert-configs/${id}`);

// File Upload
export const uploadFile = async (file: File): Promise<Record<string, unknown>> => {
  const formData = new FormData();
  formData.append('file', file);

  const response = await fetch('/api/upload', {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    throw new Error('File upload failed');
  }

  return (await response.json()) as Record<string, unknown>;
};
