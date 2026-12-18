'use client';

/**
 * /technician-app — Standalone Offline-First Technician Mobile PWA (PR 6)
 *
 * Sidebar-free mobile shell engineered for GCC field service technicians:
 *  - True IndexedDB (`idb`) offline cache for visits, checklists, tasks & large camera photos/e-signatures
 *  - Trilingual UI: English (LTR), Arabic (RTL), Urdu (RTL)
 *  - 250 m GPS geofenced check-in with override reason modal & live GPS heartbeat
 *  - Live camera QR / Barcode asset scanner (BarcodeDetector API + manual fallback)
 *  - Mobile camera Before/After JPEG compression + Dual e-Sign FSR + Binary PDF & Customer Email
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  CloudOff,
  Download,
  ExternalLink,
  FileSignature,
  Fingerprint,
  Globe,
  Loader2,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Moon,
  Navigation,
  Package,
  Pause,
  Play,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  UploadCloud,
  User,
  Wifi,
  WifiOff,
  Wrench,
  X,
} from 'lucide-react';
import {
  REMEDY_CODES,
  ROOT_CAUSE_CODES,
  evaluateChecklistCompletion,
  type ChecklistResponseItem,
  type FsmChecklistRun,
  type FsmChecklistTemplate,
  type FsmServiceReport,
  type FsmWorkTask,
  type FsmWorkVisit,
  type VisitStatus,
} from '@/lib/service-tickets/dispatch';
import type { FsmTechnician } from '@/lib/service-tickets/workforce';
import {
  buildNavigationDeepLink,
  getTechDir,
  getTechI18n,
  statusLabelFor,
  type TechAppLang,
} from '@/lib/service-tickets/technician-app-i18n';
import {
  clearFailedOfflineMutations,
  compressImageFileToJpegDataUrl,
  createTechUuid,
  enqueueOfflineMutation,
  flushOfflineMutationQueue,
  listOfflineMutations,
  readOfflineSnapshot,
  removeOfflineMutation,
  saveOfflineSnapshot,
  type TechOfflineMutation,
} from '@/lib/service-tickets/technician-offline-store';
import { SignaturePad } from '@/app/(app)/service-tickets/components/signature-pad';
import type { FsmStockBalance, FsmWorkOrderPart } from '@/lib/service-tickets/inventory';
import { clearClientSession, requestServerLogout } from '@/lib/client-session';
import { MobileSettingsMenu } from '@/components/mobile/MobileSettingsMenu';
import {
  detectBiometricCapability,
  disableDeviceBiometric,
  enrollDeviceBiometric,
  fetchBiometricStatus,
  saveRememberedEmail,
  type BiometricCapability,
} from '@/lib/auth/biometric-client';
import {
  resetAutoPushSessionCache,
  startAutoEnableMobilePush,
} from '@/lib/push/auto-enable';
import {
  COMPLETED_JOB_LOCK_MESSAGE,
  isFsmVisitLockedForRole,
} from '@/lib/auth/completed-job-lock';
import {
  formatAbuDhabiDateTime,
  formatAbuDhabiTime,
  formatAbuDhabiTimeRange,
} from '@/lib/time/abu-dhabi';

type BottomTab = 'jobs' | 'work' | 'sync' | 'profile';
type JobFilter = 'active' | 'completed' | 'all';

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

interface VisitDetailSnapshot {
  tasks: FsmWorkTask[];
  runs: FsmChecklistRun[];
  reports: FsmServiceReport[];
  templates: FsmChecklistTemplate[];
  scannedAssetTag: string;
}

const STATUS_PILL: Record<string, string> = {
  SCHEDULED: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30',
  DISPATCHED: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  EN_ROUTE: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30',
  ON_SITE: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  IN_PROGRESS: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  PAUSED: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30',
  COMPLETED: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  INCOMPLETE: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  CANCELLED: 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30',
};

const AVAILABILITY_OPTIONS = ['AVAILABLE', 'ON_JOB', 'EN_ROUTE', 'ON_BREAK', 'OFF_SHIFT'] as const;

export default function StandaloneTechnicianMobileApp() {
  const [lang, setLang] = useState<TechAppLang>('en');
  const [darkMode, setDarkMode] = useState(true);
  const [tab, setTab] = useState<BottomTab>('jobs');
  const [jobFilter, setJobFilter] = useState<JobFilter>('active');
  const [isOnline, setIsOnline] = useState(true);
  const [userRole, setUserRole] = useState<string>('');

  const [technicians, setTechnicians] = useState<FsmTechnician[]>([]);
  const [selectedTechId, setSelectedTechId] = useState('');
  const [visits, setVisits] = useState<FsmWorkVisit[]>([]);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [selectedVisitId, setSelectedVisitId] = useState('');
  const [loading, setLoading] = useState(true);

  const [tasks, setTasks] = useState<FsmWorkTask[]>([]);
  const [runs, setRuns] = useState<FsmChecklistRun[]>([]);
  const [templates, setTemplates] = useState<FsmChecklistTemplate[]>([]);
  const [reports, setReports] = useState<FsmServiceReport[]>([]);
  const [scannedAssetTag, setScannedAssetTag] = useState('');

  // Van / warehouse stock & consumed spare parts (Phase 2A)
  const [stockBalances, setStockBalances] = useState<FsmStockBalance[]>([]);
  const [usedParts, setUsedParts] = useState<FsmWorkOrderPart[]>([]);
  const [selectedStockKey, setSelectedStockKey] = useState('');
  const [partQty, setPartQty] = useState('1');
  const [partSerial, setPartSerial] = useState('');

  // Camera QR / Barcode & RFID / NFC Scanner state
  const [scanningQr, setScanningQr] = useState(false);
  const [scanningRfid, setScanningRfid] = useState(false);
  const [assetScanMethod, setAssetScanMethod] = useState<'QR_BARCODE' | 'RFID_NFC' | 'MANUAL' | null>(null);
  const [savedAssetTag, setSavedAssetTag] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const nfcAbortRef = useRef<AbortController | null>(null);
  const assetInputRef = useRef<HTMLInputElement | null>(null);

  // FSR form & photos
  const [workPerformed, setWorkPerformed] = useState('');
  const [rootCauseCode, setRootCauseCode] = useState<string>(ROOT_CAUSE_CODES[0]);
  const [remedyCode, setRemedyCode] = useState<string>(REMEDY_CODES[0]);
  const [recommendations, setRecommendations] = useState('');
  const [beforePhotos, setBeforePhotos] = useState<string[]>([]);
  const [afterPhotos, setAfterPhotos] = useState<string[]>([]);
  const [signerName, setSignerName] = useState('');
  const [signerTitle, setSignerTitle] = useState('');
  const [customerSig, setCustomerSig] = useState<string | null>(null);
  const [techSig, setTechSig] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Email FSR modal & PDF download state
  const [emailModalReport, setEmailModalReport] = useState<FsmServiceReport | null>(null);
  const [emailTo, setEmailTo] = useState('');
  const [emailSending, setEmailSending] = useState(false);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);

  // Geofence override modal
  const [geoPrompt, setGeoPrompt] = useState<{
    visit: FsmWorkVisit;
    message: string;
    lat: number;
    lng: number;
    reason: string;
  } | null>(null);

  // Offline queue & banner
  const [queue, setQueue] = useState<TechOfflineMutation[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [lastGps, setLastGps] = useState<{ lat: number; lng: number; at: string } | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  const t = useMemo(() => getTechI18n(lang), [lang]);
  const dir = useMemo(() => getTechDir(lang), [lang]);

  // Biometric Sign-In (Android BiometricPrompt / WebAuthn Face ID & Touch ID)
  const [bioCap, setBioCap] = useState<BiometricCapability>({
    available: false,
    mode: 'none',
    label: '',
  });
  const [bioEnrolled, setBioEnrolled] = useState(false);
  const [bioDeviceCount, setBioDeviceCount] = useState(0);
  const [bioEmail, setBioEmail] = useState('');
  const [bioBusy, setBioBusy] = useState(false);
  const [bioPromptDismissed, setBioPromptDismissed] = useState(true);

  const loadBiometricState = useCallback(async () => {
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem('fleet360_app_mode', 'technician');
        setBioPromptDismissed(localStorage.getItem('fleet360_tech_bio_dismissed') === 'true');
      }
      const [cap, status] = await Promise.all([
        detectBiometricCapability(),
        fetchBiometricStatus(),
      ]);
      setBioCap(cap);
      if (status) {
        setBioEnrolled(Boolean(status.hasBiometricRegistered));
        setBioDeviceCount(Number(status.credentialCount ?? 0));
        if (status.usernameHint) {
          setBioEmail(status.usernameHint);
          saveRememberedEmail('technician', status.usernameHint);
        }
      }
    } catch {
      // Offline or unavailable
    }
  }, []);

  useEffect(() => {
    void loadBiometricState();
  }, [loadBiometricState]);

  const handleEnableBiometric = async () => {
    setBioBusy(true);
    setBanner(null);
    try {
      const res = await enrollDeviceBiometric({
        surface: 'technician',
        appName: 'Fleet360 Field Technician',
        userLabel: bioEmail || activeTech?.fullName || 'Field Technician',
      });
      setBioEnrolled(true);
      setBioDeviceCount((prev) => Math.max(1, prev + 1));
      if (res.email) setBioEmail(res.email);
      setBanner({
        kind: 'ok',
        text: `Biometric sign-in enabled (${res.deviceName}). Next time tap Fingerprint / Face ID on login.`,
      });
      await loadBiometricState();
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not enable biometric sign-in.',
      });
    } finally {
      setBioBusy(false);
    }
  };

  const handleDisableBiometric = async () => {
    setBioBusy(true);
    setBanner(null);
    try {
      await disableDeviceBiometric({ surface: 'technician', all: true });
      setBioEnrolled(false);
      setBioDeviceCount(0);
      setBanner({ kind: 'ok', text: 'Biometric sign-in disabled for this account.' });
      await loadBiometricState();
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not disable biometric sign-in.',
      });
    } finally {
      setBioBusy(false);
    }
  };

  // Automatically enable Instant Dispatch Push Alerts (Native Android FCM + Browser Web Push)
  // from first login/mount with zero manual toggle required.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    return startAutoEnableMobilePush({
      appSurface: 'TECHNICIAN_APK',
      technicianId: selectedTechId || undefined,
    });
  }, [selectedTechId]);

  // Restore saved preferences & IndexedDB queue on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const savedLang = localStorage.getItem('fleet360_tech_lang') as TechAppLang | null;
    if (savedLang && ['en', 'ar', 'ur'].includes(savedLang)) setLang(savedLang);
    const savedTheme = localStorage.getItem('fleet360_tech_theme');
    if (savedTheme === 'light') setDarkMode(false);
    const cachedRole = localStorage.getItem('fleet360_user_role') || '';
    if (cachedRole) setUserRole(cachedRole);
    setIsOnline(navigator.onLine);
    void listOfflineMutations().then(setQueue);

    // Fetch authoritative caller role so only TENANT_ADMIN / SUPER_ADMIN can edit completed jobs
    void fetch('/api/auth/me', { cache: 'no-store', credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const resolvedRole = String(
          data?.user?.roleCode || data?.user?.role || data?.roleCode || data?.role || '',
        )
          .trim()
          .toUpperCase();
        if (resolvedRole) {
          setUserRole(resolvedRole);
          try {
            localStorage.setItem('fleet360_user_role', resolvedRole);
          } catch {}
        }
      })
      .catch(() => {});

    const onUp = () => setIsOnline(true);
    const onDown = () => setIsOnline(false);
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
    };
  }, []);

  // Sign out (Settings menu and the Profile tab's button)
  const handleTechLogout = () => {
    try {
      const w = window as unknown as { Fleet360Android?: { stopBackgroundService?: () => void } };
      w.Fleet360Android?.stopBackgroundService?.();
    } catch {}
    resetAutoPushSessionCache();
    requestServerLogout();
    clearClientSession();
    window.location.assign('/login?next=%2Ftechnician-app&logout=true');
  };

  const changeLang = (next: TechAppLang) => {
    setLang(next);
    if (typeof window !== 'undefined') localStorage.setItem('fleet360_tech_lang', next);
  };

  const toggleTheme = () => {
    setDarkMode((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') localStorage.setItem('fleet360_tech_theme', next ? 'dark' : 'light');
      return next;
    });
  };

  // Load technician roster (with IndexedDB offline cache)
  const loadRoster = useCallback(async () => {
    try {
      const res = await fetch('/api/service-tickets/technicians?activeOnly=true', { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        const list: FsmTechnician[] = Array.isArray(json.technicians) ? json.technicians : [];
        const currentTechId =
          typeof json.currentTechnicianId === 'string' && json.currentTechnicianId
            ? json.currentTechnicianId
            : null;
        setTechnicians(list);
        await saveOfflineSnapshot('technicians', list);
        if (list.length > 0) {
          setSelectedTechId((prev) => prev || currentTechId || list[0].id);
        }
        return;
      }
    } catch {
      // Fallback to IndexedDB cache
    }
    const cached = await readOfflineSnapshot<FsmTechnician[]>('technicians');
    if (cached?.data?.length) {
      setTechnicians(cached.data);
      setSelectedTechId((prev) => prev || cached.data[0].id);
    }
  }, []);

  // Load assigned visits for technician (with IndexedDB offline cache)
  const loadVisits = useCallback(async () => {
    setLoading(true);
    const cacheKey = `visits:${selectedTechId || 'all'}`;
    try {
      const url = selectedTechId
        ? `/api/service-tickets/visits?technicianId=${encodeURIComponent(selectedTechId)}`
        : '/api/service-tickets/visits';
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        const list: FsmWorkVisit[] = Array.isArray(json.visits) ? json.visits : [];
        setVisits(list);
        const snap = await saveOfflineSnapshot(cacheKey, list);
        setCachedAt(snap.cachedAt);
        if (list.length > 0) {
          setSelectedVisitId((prev) => (prev && list.some((v) => v.id === prev) ? prev : list[0].id));
        }
        return;
      }
    } catch {
      // Offline — read IndexedDB snapshot
    } finally {
      setLoading(false);
    }
    const cached = await readOfflineSnapshot<FsmWorkVisit[]>(cacheKey);
    if (cached) {
      setVisits(cached.data);
      setCachedAt(cached.cachedAt);
      if (cached.data.length > 0) {
        setSelectedVisitId((prev) => (prev && cached.data.some((v) => v.id === prev) ? prev : cached.data[0].id));
      }
    }
  }, [selectedTechId]);

  useEffect(() => {
    void loadRoster();
  }, [loadRoster]);

  useEffect(() => {
    void loadVisits();
  }, [loadVisits]);

  const selectedVisit = useMemo(
    () => visits.find((v) => v.id === selectedVisitId) ?? visits[0] ?? null,
    [visits, selectedVisitId]
  );

  // Completed jobs are completely locked for editing except for TENANT_ADMIN / SUPER_ADMIN
  const isVisitLocked = useMemo(
    () =>
      Boolean(
        selectedVisit &&
          isFsmVisitLockedForRole(selectedVisit.status, selectedVisit.ticketStatus, userRole),
      ),
    [selectedVisit, userRole],
  );

  // Load active visit workspace details (tasks, checklists, templates, FSRs) with IndexedDB cache
  const loadVisitDetails = useCallback(async () => {
    if (!selectedVisit) return;
    const cacheKey = `visit-detail:${selectedVisit.id}`;
    try {
      const [detailRes, tplRes] = await Promise.all([
        fetch(`/api/service-tickets/visits/${selectedVisit.id}`, { cache: 'no-store' }).then((r) =>
          r.ok ? r.json() : null
        ),
        fetch(
          `/api/service-tickets/checklists/templates?serviceTypeKey=${encodeURIComponent(selectedVisit.ticketType)}`,
          { cache: 'no-store' }
        ).then((r) => (r.ok ? r.json() : { templates: [] })),
      ]);
      if (detailRes) {
        const snap: VisitDetailSnapshot = {
          tasks: Array.isArray(detailRes.tasks) ? detailRes.tasks : [],
          runs: Array.isArray(detailRes.checklists) ? detailRes.checklists : [],
          reports: Array.isArray(detailRes.reports) ? detailRes.reports : [],
          templates: Array.isArray(tplRes.templates) ? tplRes.templates : [],
          scannedAssetTag: detailRes.visit?.scannedAssetTag ?? '',
        };
        setTasks(snap.tasks);
        setRuns(snap.runs);
        setReports(snap.reports);
        setTemplates(snap.templates);
        setScannedAssetTag(snap.scannedAssetTag);
        setSavedAssetTag(snap.scannedAssetTag);
        await saveOfflineSnapshot(cacheKey, snap);
        return;
      }
    } catch {
      // Offline fallback
    }
    const cached = await readOfflineSnapshot<VisitDetailSnapshot>(cacheKey);
    if (cached?.data) {
      setTasks(cached.data.tasks);
      setRuns(cached.data.runs);
      setReports(cached.data.reports);
      setTemplates(cached.data.templates);
      setScannedAssetTag(cached.data.scannedAssetTag);
      setSavedAssetTag(cached.data.scannedAssetTag);
    }
  }, [selectedVisit]);

  useEffect(() => {
    void loadVisitDetails();
  }, [loadVisitDetails]);

  // Load van/warehouse stock & work-order parts (with offline IndexedDB snapshot)
  const loadPartsContext = useCallback(async () => {
    const stockKey = `tech-stock:${selectedTechId || 'all'}`;
    try {
      const stockUrl = selectedTechId
        ? `/api/service-tickets/inventory/stock?technicianId=${encodeURIComponent(selectedTechId)}`
        : '/api/service-tickets/inventory/stock';
      let stockList: FsmStockBalance[] = [];
      const stockRes = await fetch(stockUrl, { cache: 'no-store' });
      if (stockRes.ok) {
        const json = await stockRes.json();
        stockList = Array.isArray(json.balances) ? json.balances : [];
      }
      // Fallback to all warehouses if this technician doesn't have a dedicated van stock yet
      if (stockList.length === 0 && selectedTechId) {
        const allRes = await fetch('/api/service-tickets/inventory/stock', { cache: 'no-store' });
        if (allRes.ok) {
          const allJson = await allRes.json();
          stockList = Array.isArray(allJson.balances) ? allJson.balances : [];
        }
      }
      const available = stockList.filter((b) => b.qtyAvailable > 0);
      setStockBalances(available);
      await saveOfflineSnapshot(stockKey, available);
      if (available.length > 0) {
        setSelectedStockKey((prev) => prev || `${available[0].warehouseId}::${available[0].partId}`);
      }
    } catch {
      const cached = await readOfflineSnapshot<FsmStockBalance[]>(stockKey);
      if (cached?.data) {
        setStockBalances(cached.data);
        if (cached.data.length > 0) {
          setSelectedStockKey((prev) => prev || `${cached.data[0].warehouseId}::${cached.data[0].partId}`);
        }
      }
    }

    if (!selectedVisit) return;
    const woKey = `wo-parts:${selectedVisit.ticketId}`;
    try {
      const res = await fetch(
        `/api/service-tickets/inventory/work-order-parts?ticketId=${encodeURIComponent(selectedVisit.ticketId)}`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        const json = await res.json();
        const list: FsmWorkOrderPart[] = Array.isArray(json.workOrderParts) ? json.workOrderParts : [];
        setUsedParts(list);
        await saveOfflineSnapshot(woKey, list);
        return;
      }
    } catch {
      // Offline fallback
    }
    const cachedWo = await readOfflineSnapshot<FsmWorkOrderPart[]>(woKey);
    if (cachedWo?.data) setUsedParts(cachedWo.data);
  }, [selectedTechId, selectedVisit]);

  useEffect(() => {
    void loadPartsContext();
  }, [loadPartsContext]);

  // Flush IndexedDB offline queue on demand or auto-reconnect
  const handleSyncQueue = useCallback(
    async (includeFailed = false) => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setBanner({ kind: 'warn', text: t.offline });
        return;
      }
      setSyncing(true);
      try {
        const res = await flushOfflineMutationQueue({ includeFailed });
        setQueue(res.remaining);
        if (res.syncedCount > 0) {
          setBanner({
            kind: 'ok',
            text: `Synced ${res.syncedCount} offline update(s)${res.failedCount ? ` (${res.failedCount} need review)` : ''}.`,
          });
          await loadVisits();
          await loadVisitDetails();
        } else if (res.failedCount > 0) {
          setBanner({ kind: 'err', text: `${res.failedCount} queued action(s) rejected by server.` });
        }
      } finally {
        setSyncing(false);
      }
    },
    [loadVisits, loadVisitDetails, t.offline]
  );

  useEffect(() => {
    if (isOnline && queue.some((q) => q.status === 'PENDING')) {
      void handleSyncQueue(false);
    }
  }, [isOnline, queue, handleSyncQueue]);

  // Capture real device GPS (native Android bridge first, then browser Geolocation).
  // Returns null when allowFallback is false and no live GPS fix is available so
  // passive background heartbeats never overwrite the Dispatch Live Map with mock coords.
  const readRealDeviceCoords = useCallback(async (): Promise<{
    latitude: number;
    longitude: number;
    accuracyM: number | null;
    batteryPct: number | null;
  } | null> => {
    if (typeof window !== 'undefined') {
      try {
        const w = window as unknown as {
          Fleet360Android?: { getLastKnownLocationJson?: () => string };
        };
        const nativeRaw = w.Fleet360Android?.getLastKnownLocationJson?.();
        if (nativeRaw) {
          const parsed = JSON.parse(nativeRaw) as {
            lat?: number;
            lng?: number;
            accuracyM?: number;
            batteryPct?: number;
          };
          if (
            typeof parsed.lat === 'number' &&
            typeof parsed.lng === 'number' &&
            Number.isFinite(parsed.lat) &&
            Number.isFinite(parsed.lng) &&
            (parsed.lat !== 0 || parsed.lng !== 0)
          ) {
            return {
              latitude: parsed.lat,
              longitude: parsed.lng,
              accuracyM: typeof parsed.accuracyM === 'number' && Number.isFinite(parsed.accuracyM) ? Math.round(parsed.accuracyM) : null,
              batteryPct: typeof parsed.batteryPct === 'number' && Number.isFinite(parsed.batteryPct) ? Math.round(parsed.batteryPct) : null,
            };
          }
        }
      } catch {
        // Fall through to browser geolocation
      }
    }

    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 5000,
          })
        );
        if (pos.coords.latitude !== 0 || pos.coords.longitude !== 0) {
          return {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracyM: Math.round(pos.coords.accuracy),
            batteryPct: null,
          };
        }
      } catch {
        // Permission denied or unavailable
      }
    }
    return null;
  }, []);

  // Capture GPS coordinates (real device GPS with optional fallback to site coords)
  const captureCoords = useCallback(
    async (fallbackLat?: number | null, fallbackLng?: number | null) => {
      const real = await readRealDeviceCoords();
      if (real) return real;
      return {
        latitude: fallbackLat ?? 25.2048,
        longitude: fallbackLng ?? 55.2708,
        accuracyM: 25,
        batteryPct: null as number | null,
      };
    },
    [readRealDeviceCoords],
  );

  // Generic offline-capable mutation runner
  const sendOrQueue = async (opts: {
    label: string;
    endpoint: string;
    method: 'POST' | 'PATCH';
    body: Record<string, unknown>;
    onSuccess?: (json: Record<string, unknown>) => Promise<void> | void;
    onConflict?: (json: Record<string, unknown>) => void;
  }) => {
    const idempotencyKey = createTechUuid();
    if (!isOnline) {
      await enqueueOfflineMutation({
        label: opts.label,
        endpoint: opts.endpoint,
        method: opts.method,
        body: opts.body,
        idempotencyKey,
      });
      setQueue(await listOfflineMutations());
      setBanner({ kind: 'warn', text: t.queueQueuedNotice });
      return;
    }

    try {
      const res = await fetch(opts.endpoint, {
        method: opts.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...opts.body, idempotencyKey }),
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.status === 409 && opts.onConflict) {
        opts.onConflict(json);
        return;
      }
      if (!res.ok) {
        setBanner({ kind: 'err', text: String(json.error || `HTTP ${res.status}`) });
        return;
      }
      if (opts.onSuccess) await opts.onSuccess(json);
    } catch {
      await enqueueOfflineMutation({
        label: opts.label,
        endpoint: opts.endpoint,
        method: opts.method,
        body: opts.body,
        idempotencyKey,
      });
      setQueue(await listOfflineMutations());
      setBanner({ kind: 'warn', text: t.queueQueuedNotice });
    }
  };

  // Visit state transition (with 250m geofence override handling)
  const runVisitTransition = async (
    visit: FsmWorkVisit,
    nextStatus: VisitStatus,
    extra?: { geofenceOverrideReason?: string; latitude?: number; longitude?: number }
  ) => {
    if (isFsmVisitLockedForRole(visit.status, visit.ticketStatus, userRole)) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    setSubmitting(true);
    setBanner(null);
    try {
      const coords =
        extra?.latitude !== undefined && extra?.longitude !== undefined
          ? { latitude: extra.latitude, longitude: extra.longitude, accuracyM: 20 }
          : await captureCoords(visit.siteLat, visit.siteLng);

      await sendOrQueue({
        label: `${visit.ticketReadableId ?? 'Visit'} → ${nextStatus}`,
        endpoint: `/api/service-tickets/visits/${visit.id}/transition`,
        method: 'POST',
        body: {
          status: nextStatus,
          technicianId: selectedTechId || undefined,
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracyM: coords.accuracyM,
          scannedAssetTag: scannedAssetTag.trim() || undefined,
          geofenceOverrideReason: extra?.geofenceOverrideReason,
        },
        onConflict: (json) => {
          setGeoPrompt({
            visit,
            message: String(json.error || 'Location is outside the 250 m site geofence.'),
            lat: coords.latitude,
            lng: coords.longitude,
            reason: '',
          });
        },
        onSuccess: async () => {
          setBanner({ kind: 'ok', text: `${visit.ticketReadableId ?? 'Visit'} → ${statusLabelFor(nextStatus, t)}` });
          await loadVisits();
          await loadVisitDetails();
        },
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Persist verified Asset ID / QR / RFID tag directly to the visit (offline-safe)
  const handleSaveAssetTag = useCallback(
    async (tagOverride?: string, methodOverride?: 'QR_BARCODE' | 'RFID_NFC' | 'MANUAL') => {
      if (!selectedVisit) return;
      if (isVisitLocked) {
        setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
        return;
      }
      const clean = (tagOverride ?? scannedAssetTag).trim();
      const method = methodOverride ?? assetScanMethod ?? 'MANUAL';
      setScannedAssetTag(clean);
      setAssetScanMethod(method);
      await sendOrQueue({
        label: clean ? `Verify Asset Tag ${clean}` : 'Clear Asset Tag',
        endpoint: `/api/service-tickets/visits/${selectedVisit.id}`,
        method: 'PATCH',
        body: { scannedAssetTag: clean || null, scanMethod: method },
        onSuccess: () => {
          setSavedAssetTag(clean);
          setBanner({
            kind: 'ok',
            text: clean ? `Asset tag verified & saved (${method.replace('_', '/')}): ${clean}` : 'Asset tag cleared.',
          });
        },
      });
    },
    [selectedVisit, isVisitLocked, scannedAssetTag, assetScanMethod, sendOrQueue],
  );

  // Live camera QR / Barcode scanner using BarcodeDetector (graceful fallback)
  const stopQrScanner = useCallback(() => {
    if (scanTimerRef.current) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    setScanningQr(false);
  }, []);

  const stopRfidScanner = useCallback(() => {
    if (nfcAbortRef.current) {
      try {
        nfcAbortRef.current.abort();
      } catch {
        // ignore
      }
      nfcAbortRef.current = null;
    }
    try {
      const w = window as unknown as { Fleet360Android?: { stopRfidScan?: () => void } };
      w.Fleet360Android?.stopRfidScan?.();
    } catch {
      // ignore
    }
    setScanningRfid(false);
  }, []);

  useEffect(
    () => () => {
      stopQrScanner();
      stopRfidScanner();
    },
    [stopQrScanner, stopRfidScanner],
  );

  useEffect(() => {
    if (isVisitLocked) {
      stopQrScanner();
      stopRfidScanner();
    }
  }, [isVisitLocked, stopQrScanner, stopRfidScanner]);

  // Listen for native Android RFID / NFC scans dispatched from MainActivity
  useEffect(() => {
    const onNativeRfid = (ev: Event) => {
      if (isVisitLocked) return;
      const detail = (ev as CustomEvent<{ tagId?: string; uid?: string }>).detail;
      const raw = (detail?.tagId || detail?.uid || '').trim();
      if (!raw) return;
      setScanningRfid(false);
      setScannedAssetTag(raw);
      setAssetScanMethod('RFID_NFC');
      void handleSaveAssetTag(raw, 'RFID_NFC');
    };
    window.addEventListener('fleet360:rfid-scan', onNativeRfid as EventListener);
    return () => window.removeEventListener('fleet360:rfid-scan', onNativeRfid as EventListener);
  }, [handleSaveAssetTag, isVisitLocked]);

  const startQrScanner = async () => {
    if (isVisitLocked) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    stopRfidScanner();
    try {
      const w = window as unknown as { Fleet360Android?: { requestCameraPermission?: () => void } };
      w.Fleet360Android?.requestCameraPermission?.();
    } catch {
      // ignore
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setBanner({ kind: 'warn', text: 'Camera unavailable in this browser — enter or scan Asset ID with external reader.' });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setScanningQr(true);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      }, 60);

      const DetectorCtor = (
        window as unknown as {
          BarcodeDetector?: (new (opts?: { formats: string[] }) => BarcodeDetectorLike) & {
            getSupportedFormats?: () => Promise<string[]>;
          };
        }
      ).BarcodeDetector;
      if (DetectorCtor) {
        const preferred = [
          'qr_code',
          'code_128',
          'code_39',
          'code_93',
          'ean_13',
          'ean_8',
          'upc_a',
          'upc_e',
          'data_matrix',
          'pdf417',
          'aztec',
          'itf',
        ];
        let formats = preferred;
        if (typeof DetectorCtor.getSupportedFormats === 'function') {
          try {
            const supported = await DetectorCtor.getSupportedFormats();
            const filtered = preferred.filter((f) => supported.includes(f));
            if (filtered.length > 0) formats = filtered;
          } catch {
            // use preferred list
          }
        }
        const detector = new DetectorCtor({ formats });
        scanTimerRef.current = window.setInterval(async () => {
          if (!videoRef.current || videoRef.current.readyState < 2) return;
          try {
            const codes = await detector.detect(videoRef.current);
            const raw = codes[0]?.rawValue?.trim();
            if (raw) {
              stopQrScanner();
              setScannedAssetTag(raw);
              setAssetScanMethod('QR_BARCODE');
              void handleSaveAssetTag(raw, 'QR_BARCODE');
            }
          } catch {
            // keep scanning
          }
        }, 350);
      } else {
        setBanner({
          kind: 'warn',
          text: 'Live barcode detection is not supported in this browser — use Chrome/Android or an external barcode/RFID reader.',
        });
      }
    } catch {
      setBanner({ kind: 'warn', text: 'Camera permission denied — type asset tag or use RFID/external scanner.' });
      stopQrScanner();
    }
  };

  const startRfidScanner = async () => {
    if (isVisitLocked) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    stopQrScanner();
    // 1. Native Android NFC / HF RFID bridge (Capacitor APK)
    try {
      const w = window as unknown as { Fleet360Android?: { startRfidScan?: () => string } };
      if (w.Fleet360Android?.startRfidScan) {
        const res = JSON.parse(w.Fleet360Android.startRfidScan() || '{}') as { ok?: boolean; status?: string };
        if (res.ok) {
          setScanningRfid(true);
          setBanner({ kind: 'ok', text: t.rfidListening });
          return;
        }
        if (res.status === 'NFC_DISABLED') {
          setBanner({ kind: 'warn', text: 'NFC / RFID is disabled in Android Settings. Enable NFC or use a Bluetooth/USB RFID reader.' });
          assetInputRef.current?.focus();
          return;
        }
      }
    } catch {
      // fall through to Web NFC
    }

    // 2. Web NFC API (Chrome Android PWA)
    type WebNdefReader = {
      scan: (opts?: { signal?: AbortSignal }) => Promise<void>;
      onreading: ((ev: { serialNumber?: string; message?: { records?: Array<{ data?: DataView; recordType?: string }> } }) => void) | null;
      onreadingerror: (() => void) | null;
    };
    const NdefCtor = (window as unknown as { NDEFReader?: new () => WebNdefReader }).NDEFReader;
    if (NdefCtor) {
      try {
        const ac = new AbortController();
        nfcAbortRef.current = ac;
        const reader = new NdefCtor();
        await reader.scan({ signal: ac.signal });
        setScanningRfid(true);
        setBanner({ kind: 'ok', text: t.rfidListening });
        reader.onreading = (ev) => {
          let decoded = '';
          const records = ev.message?.records ?? [];
          for (const rec of records) {
            if (rec.data) {
              try {
                const txt = new TextDecoder().decode(rec.data).trim();
                if (txt) {
                  decoded = txt;
                  break;
                }
              } catch {
                // ignore
              }
            }
          }
          const raw = (decoded || ev.serialNumber || '').trim();
          if (raw) {
            stopRfidScanner();
            setScannedAssetTag(raw);
            setAssetScanMethod('RFID_NFC');
            void handleSaveAssetTag(raw, 'RFID_NFC');
          }
        };
        reader.onreadingerror = () => {
          setBanner({ kind: 'warn', text: 'Could not read RFID / NFC tag — hold steady and try again.' });
        };
        return;
      } catch {
        stopRfidScanner();
      }
    }

    // 3. Bluetooth / USB UHF RFID HID Keyboard Wedge Mode
    setScanningRfid(true);
    setBanner({
      kind: 'ok',
      text: 'RFID / Barcode Reader ready — scan tag with Bluetooth/USB UHF reader (or enable NFC on Android).',
    });
    window.setTimeout(() => assetInputRef.current?.focus(), 50);
  };

  // Toggle sub-task completion
  const handleToggleTask = async (task: FsmWorkTask) => {
    if (isVisitLocked) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    const nextStatus = task.status === 'COMPLETED' ? 'OPEN' : 'COMPLETED';
    setTasks((prev) => prev.map((tk) => (tk.id === task.id ? { ...tk, status: nextStatus } : tk)));
    await sendOrQueue({
      label: `Task "${task.title}" → ${nextStatus}`,
      endpoint: '/api/service-tickets/tasks',
      method: 'PATCH',
      body: { id: task.id, status: nextStatus },
      onSuccess: () => void loadVisitDetails(),
    });
  };

  // Start / update checklist run
  const handleStartChecklist = async (templateId: string) => {
    if (!selectedVisit) return;
    if (isVisitLocked) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    await sendOrQueue({
      label: 'Start SOP Checklist',
      endpoint: '/api/service-tickets/checklists/runs',
      method: 'POST',
      body: {
        ticketId: selectedVisit.ticketId,
        visitId: selectedVisit.id,
        templateId,
      },
      onSuccess: () => void loadVisitDetails(),
    });
  };

  const handleUpdateChecklistItem = async (
    run: FsmChecklistRun,
    itemId: string,
    value: boolean | string | number
  ) => {
    if (isVisitLocked) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    const updatedResponses: ChecklistResponseItem[] = run.responses.map((r) =>
      r.itemId === itemId ? { ...r, value } : r
    );
    const evalSummary = evaluateChecklistCompletion(updatedResponses);
    setRuns((prev) =>
      prev.map((r) => (r.id === run.id ? { ...r, responses: updatedResponses, status: evalSummary.status } : r))
    );
    await sendOrQueue({
      label: `Checklist "${run.templateName}"`,
      endpoint: '/api/service-tickets/checklists/runs',
      method: 'POST',
      body: {
        id: run.id,
        ticketId: run.ticketId,
        visitId: run.visitId,
        responses: updatedResponses,
        completedBy: selectedTechId || undefined,
      },
    });
  };

  // Log part consumed from technician van or depot stock (offline-capable with idempotencyKey!)
  const handleConsumePart = async () => {
    if (!selectedVisit || !selectedStockKey) return;
    if (isVisitLocked) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    const [warehouseId, partId] = selectedStockKey.split('::');
    const bal = stockBalances.find((b) => b.warehouseId === warehouseId && b.partId === partId);
    const qty = Number(partQty);
    if (!warehouseId || !partId || !Number.isFinite(qty) || qty <= 0) return;
    if (bal?.isSerialized && !partSerial.trim()) {
      setBanner({ kind: 'warn', text: `Serial number required for ${bal.partSku}.` });
      return;
    }
    const idempotencyKey = createTechUuid();
    await sendOrQueue({
      label: `Part ${bal?.partSku ?? 'SKU'} ×${qty}`,
      endpoint: '/api/service-tickets/inventory/work-order-parts',
      method: 'POST',
      body: {
        action: 'CONSUME',
        ticketId: selectedVisit.ticketId,
        visitId: selectedVisit.id,
        warehouseId,
        partId,
        qty,
        serialNumber: partSerial.trim() || undefined,
        consumedByTechId: selectedTechId || undefined,
        idempotencyKey,
      },
      onSuccess: () => {
        setPartQty('1');
        setPartSerial('');
        setBanner({ kind: 'ok', text: `Logged ${bal?.partSku ?? 'part'} ×${qty} & updated stock.` });
        void loadPartsContext();
      },
    });
  };

  // Mobile camera Before/After compressed JPEG capture
  const handlePhotoCapture = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'before' | 'after'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (isVisitLocked) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    try {
      const dataUrl = await compressImageFileToJpegDataUrl(file, 1024, 0.72);
      if (kind === 'before') setBeforePhotos((prev) => [...prev.slice(0, 5), dataUrl]);
      else setAfterPhotos((prev) => [...prev.slice(0, 5), dataUrl]);
    } catch {
      setBanner({ kind: 'err', text: 'Could not read captured photo.' });
    }
  };

  // Authenticated FSR PDF download (supports cookie sessions, Bearer tokens & Android WebView)
  const handleDownloadPdf = async (report: FsmServiceReport) => {
    setDownloadingPdfId(report.id);
    setBanner(null);
    const filename = `${(report.reportNumber || 'FSR-Report').replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;
    try {
      const headers: Record<string, string> = {};
      try {
        const token = localStorage.getItem('fleet360_session_token');
        if (token) headers.Authorization = `Bearer ${token}`;
      } catch {
        // ignore storage errors
      }
      const res = await fetch(
        `/api/service-tickets/service-reports/${report.id}/pdf?download=1&lang=${lang === 'ar' ? 'ar' : 'en'}`,
        { headers, credentials: 'include' }
      );
      if (res.status === 401) {
        setBanner({ kind: 'err', text: 'Your session expired — please sign in again to download the PDF.' });
        return;
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        setBanner({
          kind: 'err',
          text: String(errJson?.error || errJson?.message || `PDF download failed (HTTP ${res.status})`),
        });
        return;
      }

      const blob = await res.blob();

      // If running inside Android WebView bridge, save natively into Downloads/Fleet360 and open
      const w = window as unknown as {
        Fleet360Android?: { saveAndOpenPdf?: (name: string, b64: string) => string };
      };
      if (w.Fleet360Android?.saveAndOpenPdf) {
        const base64Data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const result = typeof reader.result === 'string' ? reader.result : '';
            const idx = result.indexOf(',');
            resolve(idx >= 0 ? result.slice(idx + 1) : result);
          };
          reader.onerror = () => reject(new Error('Failed to encode PDF'));
          reader.readAsDataURL(blob);
        });
        const nativeRes = JSON.parse(w.Fleet360Android.saveAndOpenPdf(filename, base64Data) || '{}') as {
          ok?: boolean;
          savedToDownloads?: boolean;
        };
        if (nativeRes.ok) {
          setBanner({
            kind: 'ok',
            text: nativeRes.savedToDownloads ? `Saved ${filename} to Downloads/Fleet360.` : `Opened ${filename}.`,
          });
          return;
        }
      }

      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15_000);
      setBanner({ kind: 'ok', text: `Downloaded ${filename}.` });
    } catch {
      setBanner({ kind: 'err', text: 'Network error downloading PDF — check your connection and try again.' });
    } finally {
      setDownloadingPdfId(null);
    }
  };

  // Submit dual e-Sign FSR (offline-capable!)
  const handleSubmitFsr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVisit || !workPerformed.trim()) return;
    if (isVisitLocked) {
      setBanner({ kind: 'warn', text: COMPLETED_JOB_LOCK_MESSAGE });
      return;
    }
    setSubmitting(true);
    setBanner(null);
    try {
      await sendOrQueue({
        label: `Sign & Submit FSR (${selectedVisit.ticketReadableId ?? 'Visit'})`,
        endpoint: '/api/service-tickets/service-reports',
        method: 'POST',
        body: {
          ticketId: selectedVisit.ticketId,
          visitId: selectedVisit.id,
          workPerformed: workPerformed.trim(),
          rootCauseCode,
          remedyCode,
          recommendations: recommendations.trim() || undefined,
          beforePhotoUrls: beforePhotos,
          afterPhotoUrls: afterPhotos,
          customerSignerName: signerName.trim() || undefined,
          customerSignerTitle: signerTitle.trim() || undefined,
          customerSignatureUrl: customerSig ?? undefined,
          technicianSignatureUrl: techSig ?? undefined,
          completeVisit: true,
        },
        onSuccess: async () => {
          setBanner({ kind: 'ok', text: 'Field Service Report signed & saved!' });
          setWorkPerformed('');
          setRecommendations('');
          setBeforePhotos([]);
          setAfterPhotos([]);
          setSignerName('');
          setSignerTitle('');
          setCustomerSig(null);
          setTechSig(null);
          await loadVisits();
          await loadVisitDetails();
        },
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Send live GPS heartbeat / availability update
  const handleGpsHeartbeat = async (availabilityStatus?: string) => {
    if (!selectedTechId) return;
    const coords = await captureCoords(selectedVisit?.siteLat, selectedVisit?.siteLng);
    setLastGps({ lat: coords.latitude, lng: coords.longitude, at: new Date().toISOString() });
    await sendOrQueue({
      label: availabilityStatus ? `Status → ${availabilityStatus}` : 'Live GPS Heartbeat',
      endpoint: '/api/service-tickets/technicians/location',
      method: 'POST',
      body: {
        technicianId: selectedTechId,
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracyM: coords.accuracyM,
        batteryPct: coords.batteryPct,
        availabilityStatus,
      },
      onSuccess: async () => {
        setBanner({
          kind: 'ok',
          text: availabilityStatus
            ? `Status updated to ${availabilityStatus}`
            : `GPS synced (${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)})`,
        });
        await loadRoster();
      },
    });
  };

  // Keep native Android background service synced in Technician Mode (routing GPS
  // heartbeats to /api/service-tickets/technicians/location instead of driver telemetry)
  // AND transmit automatic 60-second foreground live GPS heartbeats in PWA/WebView.
  useEffect(() => {
    if (typeof window === 'undefined' || !selectedTechId) return;
    const matchedTech = technicians.find((tc) => tc.id === selectedTechId);
    const techName = matchedTech?.fullName || '';

    try {
      localStorage.setItem('fleet360_app_mode', 'technician');
      localStorage.setItem('fleet360_tech_id', selectedTechId);
      const w = window as unknown as {
        Fleet360Android?: {
          syncTechnicianSession?: (token: string, apiHost: string, techId: string, name: string) => void;
        };
      };
      if (w.Fleet360Android?.syncTechnicianSession) {
        const storedToken = localStorage.getItem('fleet360_session_token') || '';
        const host =
          window.location.origin && window.location.origin.startsWith('http')
            ? window.location.origin
            : '';
        w.Fleet360Android.syncTechnicianSession(storedToken, host, selectedTechId, techName);
      }
    } catch {
      // Non-fatal in desktop/PWA environments
    }

    let cancelled = false;
    let lastSentMs = 0;
    const postLiveCoords = async (coords: {
      latitude: number;
      longitude: number;
      accuracyM?: number | null;
      batteryPct?: number | null;
    }) => {
      if (cancelled || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      const now = Date.now();
      if (now - lastSentMs < 15_000) return;
      lastSentMs = now;
      try {
        const token = localStorage.getItem('fleet360_session_token');
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch('/api/service-tickets/technicians/location', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            technicianId: selectedTechId,
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracyM: coords.accuracyM,
            batteryPct: coords.batteryPct,
          }),
        });
        if (res.ok && !cancelled) {
          setLastGps({ lat: coords.latitude, lng: coords.longitude, at: new Date().toISOString() });
        }
      } catch {
        // Silent — next heartbeat tick or native foreground service will retry
      }
    };

    const sendPassiveHeartbeat = async () => {
      if (cancelled || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      const real = await readRealDeviceCoords();
      if (!real || cancelled) return;
      await postLiveCoords(real);
    };

    void sendPassiveHeartbeat();
    const timer = window.setInterval(() => {
      void sendPassiveHeartbeat();
    }, 30_000);

    let geoWatchId: number | null = null;
    if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      try {
        geoWatchId = navigator.geolocation.watchPosition(
          (pos) => {
            const { latitude, longitude, accuracy } = pos.coords;
            if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
            if (latitude === 0 && longitude === 0) return;
            void postLiveCoords({
              latitude,
              longitude,
              accuracyM: Number.isFinite(accuracy) ? Math.round(accuracy) : undefined,
            });
          },
          () => {
            // Silent — interval + native service continue
          },
          { enableHighAccuracy: true, maximumAge: 15_000, timeout: 20_000 },
        );
      } catch {
        // ignore geolocation watcher errors
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        lastSentMs = 0;
        void sendPassiveHeartbeat();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      if (geoWatchId !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        try {
          navigator.geolocation.clearWatch(geoWatchId);
        } catch {}
      }
    };
  }, [selectedTechId, technicians, readRealDeviceCoords]);

  // Email FSR PDF from mobile
  const handleEmailFsr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailModalReport || !emailTo.trim()) return;
    setEmailSending(true);
    try {
      const res = await fetch(`/api/service-tickets/service-reports/${emailModalReport.id}/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipients: emailTo, lang: lang === 'ar' ? 'ar' : 'en' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setBanner({
        kind: json.sent ? 'ok' : 'warn',
        text: json.sent
          ? `Emailed ${emailModalReport.reportNumber}.pdf to ${emailTo}`
          : `PDF ready — email transport returned "${json.reason || 'not_configured'}".`,
      });
      setEmailModalReport(null);
      setEmailTo('');
      await loadVisitDetails();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Email failed' });
    } finally {
      setEmailSending(false);
    }
  };

  const filteredVisits = useMemo(() => {
    return visits.filter((v) => {
      if (jobFilter === 'completed') return v.status === 'COMPLETED';
      if (jobFilter === 'active') return v.status !== 'COMPLETED' && v.status !== 'CANCELLED';
      return true;
    });
  }, [visits, jobFilter]);

  const activeTech = technicians.find((tc) => tc.id === selectedTechId) ?? null;

  const nextActionFor = (v: FsmWorkVisit): { status: VisitStatus; label: string; color: string } | null => {
    switch (v.status) {
      case 'SCHEDULED':
      case 'DISPATCHED':
        return { status: 'EN_ROUTE', label: t.startTravel, color: 'bg-cyan-600 hover:bg-cyan-500' };
      case 'EN_ROUTE':
        return { status: 'ON_SITE', label: t.arriveOnSite, color: 'bg-sky-600 hover:bg-sky-500' };
      case 'ON_SITE':
        return { status: 'IN_PROGRESS', label: t.startWork, color: 'bg-emerald-600 hover:bg-emerald-500' };
      case 'PAUSED':
        return { status: 'IN_PROGRESS', label: t.resumeWork, color: 'bg-emerald-600 hover:bg-emerald-500' };
      case 'IN_PROGRESS':
        return { status: 'COMPLETED', label: t.completeJob, color: 'bg-emerald-600 hover:bg-emerald-500' };
      default:
        return null;
    }
  };

  return (
    <div className={darkMode ? 'dark' : ''} dir={dir}>
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 pb-24">
        {/* Compact Mobile Sticky Header */}
        <header className="sticky top-0 z-30 backdrop-blur-md bg-white/90 dark:bg-slate-900/90 border-b border-slate-200 dark:border-slate-800 px-4 py-3">
          <div className="max-w-lg mx-auto flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {/* eslint-disable-next-line @next/next/no-img-element -- also loaded inside the technician APK WebView */}
              <img
                src="/logo-fleet360.png"
                alt="Fleet360"
                className="w-10 h-10 rounded-xl bg-white object-contain p-0.5 shadow-sm ring-1 ring-black/5 shrink-0"
              />
              <div className="min-w-0">
                <h1 className="text-sm font-bold leading-tight truncate">{t.appTitle}</h1>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {activeTech ? `${activeTech.fullName} · ${activeTech.employeeCode}` : t.appSubtitle}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setTab('sync')}
                className={`px-2 py-1 rounded-full text-[10px] font-bold inline-flex items-center gap-1 border ${
                  isOnline
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40'
                }`}
              >
                {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                <span>{isOnline ? t.online : t.offline}</span>
                {queue.length > 0 && (
                  <span className="ml-0.5 px-1.5 rounded-full bg-amber-500 text-white text-[9px]">
                    {queue.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => changeLang(lang === 'en' ? 'ar' : lang === 'ar' ? 'ur' : 'en')}
                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[10px] font-bold uppercase"
                title="Switch Language (EN / AR / UR)"
              >
                {lang}
              </button>

              <button
                type="button"
                onClick={() => void loadVisits()}
                className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
                title="Refresh"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>

              {/* Settings: My Profile (opens the Profile tab), Change Password, Logout */}
              <MobileSettingsMenu
                onLogout={handleTechLogout}
                onOpenProfile={() => setTab('profile')}
                language={lang}
                buttonClassName="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
              />
            </div>
          </div>
        </header>

        {/* Main Mobile Viewport */}
        <main className="max-w-lg mx-auto px-4 pt-4 space-y-4">
          {banner && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 ${
                banner.kind === 'ok'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                  : banner.kind === 'warn'
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
              }`}
            >
              <span>{banner.text}</span>
              <button type="button" onClick={() => setBanner(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* ── TAB 1: MY JOBS ───────────────────────────────────────────── */}
          {tab === 'jobs' && (
            <div className="space-y-3">
              {/* 1-Tap Biometric Setup Prompt Banner (when hardware supports biometrics & not yet enrolled) */}
              {bioCap.available && !bioEnrolled && !bioPromptDismissed && (
                <div className="rounded-2xl border border-emerald-500/35 bg-gradient-to-r from-emerald-500/15 to-teal-500/10 p-3.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow">
                      <Fingerprint className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        Enable Fingerprint / Face ID
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                        1-tap biometric sign-in next time you open the app
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={bioBusy}
                      onClick={() => void handleEnableBiometric()}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold disabled:opacity-50"
                    >
                      {bioBusy ? 'Setting up…' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBioPromptDismissed(true);
                        try {
                          localStorage.setItem('fleet360_tech_bio_dismissed', 'true');
                        } catch {}
                      }}
                      className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-white"
                      aria-label="Dismiss biometric prompt"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Technician selector + Filter pills */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {t.selectTechnician}
                  </label>
                  {cachedAt && (
                    <span className="text-[10px] text-slate-400 tabular-nums">
                      {t.cachedSnapshot}: {formatAbuDhabiTime(cachedAt)}
                    </span>
                  )}
                </div>
                <select
                  value={selectedTechId}
                  onChange={(e) => setSelectedTechId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-semibold"
                >
                  {technicians.length === 0 && <option value="">All Technicians</option>}
                  {technicians.map((tc) => (
                    <option key={tc.id} value={tc.id}>
                      {tc.fullName} ({tc.employeeCode}) — {tc.availabilityStatus}
                    </option>
                  ))}
                </select>

                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    { key: 'active', label: t.filterActive },
                    { key: 'completed', label: t.filterCompleted },
                    { key: 'all', label: t.filterAll },
                  ] as const).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setJobFilter(f.key)}
                      className={`py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                        jobFilter === f.key
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredVisits.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-800 p-8 text-center space-y-1.5">
                  <Smartphone className="w-8 h-8 text-slate-400 mx-auto" />
                  <div className="text-sm font-bold">{t.noJobsTitle}</div>
                  <p className="text-xs text-slate-500">{t.noJobsHint}</p>
                </div>
              ) : (
                filteredVisits.map((v) => {
                  const navUrl = buildNavigationDeepLink({
                    lat: v.siteLat,
                    lng: v.siteLng,
                    address: v.siteAddress || v.siteName,
                  });
                  const cardLocked = isFsmVisitLockedForRole(v.status, v.ticketStatus, userRole);
                  const nextAction = cardLocked ? null : nextActionFor(v);
                  return (
                    <div
                      key={v.id}
                      className={`rounded-2xl border p-4 bg-white dark:bg-slate-900 space-y-3 shadow-sm ${
                        selectedVisit?.id === v.id
                          ? 'border-emerald-500 ring-1 ring-emerald-500/30'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-[11px] font-mono font-bold text-emerald-600 dark:text-emerald-400">
                            <span>{v.ticketReadableId ?? v.ticketId.slice(0, 8)}</span>
                            <span className="text-slate-400">· #{v.visitNumber}</span>
                            <span className="text-rose-500 font-sans">{v.ticketPriority}</span>
                          </div>
                          <h2 className="text-sm font-bold mt-0.5 leading-snug">{v.ticketTitle}</h2>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {cardLocked && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                              <Lock className="w-2.5 h-2.5" /> Locked
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${
                              STATUS_PILL[v.status] ?? STATUS_PILL.SCHEDULED
                            }`}
                          >
                            {statusLabelFor(v.status, t)}
                          </span>
                        </div>
                      </div>

                      <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1">
                        {(v.siteName || v.siteAddress) && (
                          <div className="flex items-start gap-1.5">
                            <MapPin className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                            <span>{[v.siteName, v.siteAddress].filter(Boolean).join(' — ')}</span>
                          </div>
                        )}
                        <div className="text-[11px] tabular-nums text-slate-500">
                          {formatAbuDhabiTimeRange(v.scheduledStartAt, v.scheduledEndAt)}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {nextAction && (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void runVisitTransition(v, nextAction.status)}
                            className={`flex-1 py-2.5 px-3 rounded-xl text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 ${nextAction.color} disabled:opacity-50`}
                          >
                            <Play className="w-3.5 h-3.5" /> {nextAction.label}
                          </button>
                        )}
                        {!cardLocked && v.status === 'IN_PROGRESS' && (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void runVisitTransition(v, 'PAUSED')}
                            className="py-2.5 px-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold inline-flex items-center gap-1"
                          >
                            <Pause className="w-3.5 h-3.5" /> {t.pauseWork}
                          </button>
                        )}
                        {navUrl && (
                          <a
                            href={navUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="py-2.5 px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1"
                          >
                            <Navigation className="w-3.5 h-3.5 text-sky-500" /> {t.navigate}
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedVisitId(v.id);
                            setTab('work');
                          }}
                          className="py-2.5 px-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-bold"
                        >
                          {t.openJob}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* ── TAB 2: ACTIVE JOB WORKSPACE ──────────────────────────────── */}
          {tab === 'work' && (
            <div className="space-y-4">
              {!selectedVisit ? (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-800 p-8 text-center text-xs text-slate-500">
                  {t.noActiveJobHint}
                </div>
              ) : (
                <>
                  {/* Active Visit Banner */}
                  <div className="rounded-2xl bg-gradient-to-br from-emerald-700 to-teal-800 text-white p-4 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] opacity-90">
                      <span className="font-mono font-bold">
                        {selectedVisit.ticketReadableId ?? selectedVisit.ticketId.slice(0, 8)} · Visit #
                        {selectedVisit.visitNumber}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-white/20 font-bold text-[10px]">
                        {statusLabelFor(selectedVisit.status, t)}
                      </span>
                    </div>
                    <h2 className="text-base font-bold">{selectedVisit.ticketTitle}</h2>
                    {selectedVisit.siteName && (
                      <p className="text-xs opacity-90 flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5" /> {selectedVisit.siteName}
                      </p>
                    )}
                    <p className="text-[11px] opacity-85 tabular-nums">
                      {formatAbuDhabiTimeRange(selectedVisit.scheduledStartAt, selectedVisit.scheduledEndAt)}
                    </p>
                  </div>

                  {isVisitLocked && (
                    <div
                      role="status"
                      data-testid="completed-job-lock-banner"
                      className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200"
                    >
                      <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                      <div className="space-y-0.5">
                        <div className="font-bold">Completed Job — Locked for Editing</div>
                        <p className="text-[11px] opacity-90">
                          All fields, checklists, parts, photos, and signatures are locked after completion. Only a Tenant Admin can edit completed jobs.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* QR / Barcode / RFID / NFC Asset Verification */}
                  <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold flex items-center gap-1.5">
                        <QrCode className="w-4 h-4 text-emerald-500" /> {t.assetScanTitle}
                      </h3>
                      {savedAssetTag && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold">
                          <CheckCircle2 className="w-3 h-3" />
                          {assetScanMethod ? assetScanMethod.replace('_', '/') : 'VERIFIED'}
                        </span>
                      )}
                    </div>
                    {isVisitLocked ? (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2 text-xs font-mono text-slate-600 dark:text-slate-300 flex items-center justify-between">
                        <span>{savedAssetTag || scannedAssetTag || 'No asset tag recorded'}</span>
                        <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => (scanningQr ? stopQrScanner() : void startQrScanner())}
                            className={`py-2 px-2.5 rounded-xl text-[11px] font-bold inline-flex items-center justify-center gap-1.5 ${
                              scanningQr
                                ? 'bg-rose-600 text-white'
                                : 'bg-indigo-600 text-white'
                            }`}
                          >
                            <Camera className="w-3.5 h-3.5" /> {scanningQr ? t.stopCamera : t.scanQrCamera}
                          </button>
                          <button
                            type="button"
                            onClick={() => (scanningRfid ? stopRfidScanner() : void startRfidScanner())}
                            className={`py-2 px-2.5 rounded-xl text-[11px] font-bold inline-flex items-center justify-center gap-1.5 ${
                              scanningRfid
                                ? 'bg-amber-600 text-white'
                                : 'bg-cyan-600 text-white'
                            }`}
                          >
                            <Radio className={`w-3.5 h-3.5 ${scanningRfid ? 'animate-pulse' : ''}`} />
                            {scanningRfid ? t.stopRfid : t.scanRfid}
                          </button>
                        </div>
                        {scanningQr && (
                          <div className="relative rounded-xl overflow-hidden border border-indigo-500/50 bg-black">
                            <video ref={videoRef} playsInline muted className="w-full h-48 object-cover" />
                            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                              <div className="w-44 h-28 rounded-xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
                            </div>
                            <div className="absolute bottom-2 inset-x-0 text-center text-[10px] font-semibold text-white/90">
                              Align QR code or Asset Barcode inside frame
                            </div>
                          </div>
                        )}
                        {scanningRfid && (
                          <div className="flex items-center gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-[11px] text-cyan-700 dark:text-cyan-200">
                            <Radio className="w-4 h-4 animate-ping shrink-0 text-cyan-500" />
                            <span>{t.rfidListening}</span>
                          </div>
                        )}
                        <div className="flex gap-2">
                          <input
                            ref={assetInputRef}
                            type="text"
                            value={scannedAssetTag}
                            onChange={(e) => {
                              setScannedAssetTag(e.target.value);
                              if (!scanningRfid) setAssetScanMethod('MANUAL');
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                const mode = scanningRfid ? 'RFID_NFC' : 'MANUAL';
                                if (scanningRfid) stopRfidScanner();
                                void handleSaveAssetTag(e.currentTarget.value, mode);
                              }
                            }}
                            placeholder={t.assetTagPlaceholder}
                            className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveAssetTag()}
                            className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold shrink-0"
                          >
                            {t.saveAssetTag}
                          </button>
                        </div>
                      </>
                    )}
                  </section>

                  {/* Sub-Tasks */}
                  <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
                    <h3 className="text-xs font-bold">{t.subTasksTitle} ({tasks.length})</h3>
                    {tasks.length === 0 ? (
                      <p className="text-xs text-slate-500">{t.noSubTasks}</p>
                    ) : (
                      tasks.map((tk) => (
                        <button
                          key={tk.id}
                          type="button"
                          disabled={isVisitLocked}
                          onClick={() => void handleToggleTask(tk)}
                          className={`w-full flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-left text-xs ${
                            isVisitLocked ? 'opacity-75 cursor-not-allowed' : ''
                          }`}
                        >
                          {tk.status === 'COMPLETED' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                          ) : (
                            <Circle className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          <span className={tk.status === 'COMPLETED' ? 'line-through text-slate-400' : 'font-medium'}>
                            {tk.title}
                          </span>
                        </button>
                      ))
                    )}
                  </section>

                  {/* Digital Checklists */}
                  <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                    <h3 className="text-xs font-bold flex items-center gap-1.5">
                      <ClipboardCheck className="w-4 h-4 text-indigo-500" /> {t.checklistsTitle}
                    </h3>
                    {!isVisitLocked && templates.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {templates.map((tpl) => (
                          <button
                            key={tpl.id}
                            type="button"
                            onClick={() => void handleStartChecklist(tpl.id)}
                            className="px-2.5 py-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold inline-flex items-center gap-1"
                          >
                            <Plus className="w-3 h-3" /> {tpl.name}
                          </button>
                        ))}
                      </div>
                    )}
                    {runs.length === 0 && isVisitLocked && (
                      <p className="text-xs text-slate-500">No checklists recorded before job completion.</p>
                    )}
                    {runs.map((run) => {
                      const summary = evaluateChecklistCompletion(run.responses);
                      return (
                        <div
                          key={run.id}
                          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-2.5"
                        >
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold">{run.templateName}</span>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                              {run.status} ({summary.answeredCount}/{summary.totalCount})
                            </span>
                          </div>
                          {run.responses.map((item) => (
                            <div key={item.itemId} className="space-y-1.5 border-t border-slate-200 dark:border-slate-800 pt-2">
                              <div className="text-xs font-medium">{item.label}</div>
                              {item.type === 'BOOL' ? (
                                <div className="grid grid-cols-2 gap-2">
                                  <button
                                    type="button"
                                    disabled={isVisitLocked}
                                    onClick={() => void handleUpdateChecklistItem(run, item.itemId, true)}
                                    className={`py-2 rounded-lg text-xs font-bold border disabled:opacity-65 disabled:cursor-not-allowed ${
                                      item.value === true
                                        ? 'bg-emerald-600 text-white border-emerald-600'
                                        : 'border-slate-300 dark:border-slate-700'
                                    }`}
                                  >
                                    {t.passYes}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isVisitLocked}
                                    onClick={() => void handleUpdateChecklistItem(run, item.itemId, false)}
                                    className={`py-2 rounded-lg text-xs font-bold border disabled:opacity-65 disabled:cursor-not-allowed ${
                                      item.value === false
                                        ? 'bg-rose-600 text-white border-rose-600'
                                        : 'border-slate-300 dark:border-slate-700'
                                    }`}
                                  >
                                    {t.failNo}
                                  </button>
                                </div>
                              ) : (
                                <input
                                  type={item.type === 'NUMBER' ? 'number' : 'text'}
                                  disabled={isVisitLocked}
                                  readOnly={isVisitLocked}
                                  value={item.value !== null && item.value !== undefined ? String(item.value) : ''}
                                  onChange={(e) =>
                                    void handleUpdateChecklistItem(
                                      run,
                                      item.itemId,
                                      item.type === 'NUMBER' ? Number(e.target.value) : e.target.value
                                    )
                                  }
                                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs disabled:opacity-65 disabled:cursor-not-allowed"
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </section>

                  {/* Van Stock & Spare Parts Used (Phase 2A) */}
                  <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                    <h3 className="text-xs font-bold flex items-center gap-1.5">
                      <Package className="w-4 h-4 text-teal-500" /> {t.partsUsedTitle}
                    </h3>

                    {!isVisitLocked && stockBalances.length > 0 && (
                      <div className="space-y-2 text-xs">
                        <select
                          value={selectedStockKey}
                          onChange={(e) => setSelectedStockKey(e.target.value)}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                        >
                          {stockBalances.map((b) => (
                            <option key={`${b.warehouseId}::${b.partId}`} value={`${b.warehouseId}::${b.partId}`}>
                              [{b.warehouseType === 'VAN' ? 'VAN' : b.warehouseCode}] {b.partSku} — {b.partName} ({b.qtyAvailable} {b.partUom})
                            </option>
                          ))}
                        </select>
                        <div className="grid grid-cols-3 gap-2">
                          <input
                            type="number"
                            min="0.1"
                            step="0.5"
                            value={partQty}
                            onChange={(e) => setPartQty(e.target.value)}
                            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                          />
                          <input
                            type="text"
                            value={partSerial}
                            onChange={(e) => setPartSerial(e.target.value)}
                            placeholder={t.serialPlaceholder}
                            className="col-span-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleConsumePart()}
                          className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                        >
                          <Plus className="w-3.5 h-3.5" /> {t.logPartBtn}
                        </button>
                      </div>
                    )}

                    {usedParts.length === 0 ? (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">{t.noPartsUsed}</p>
                    ) : (
                      <div className="space-y-1.5">
                        {usedParts.map((wp) => (
                          <div
                            key={wp.id}
                            className="flex items-center justify-between rounded-xl bg-slate-50 dark:bg-slate-800/70 px-3 py-2 text-[11px]"
                          >
                            <div className="min-w-0 pr-2">
                              <div className="font-bold truncate">
                                {wp.partSku} × {wp.status === 'RESERVED' ? wp.qtyReserved : wp.qtyConsumed} {wp.partUom}
                              </div>
                              <div className="text-slate-500 dark:text-slate-400 truncate">
                                {wp.partName}
                                {wp.serialNumber ? ` · S/N ${wp.serialNumber}` : ''}
                              </div>
                            </div>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                wp.coveredByContract
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              {wp.coveredByContract ? 'AMC' : `${wp.currency} ${wp.billableAmount}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Before / After Compressed Camera Photos */}
                  <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                    <h3 className="text-xs font-bold flex items-center gap-1.5">
                      <Camera className="w-4 h-4 text-sky-500" /> {t.photosTitle}
                    </h3>
                    {isVisitLocked ? (
                      (() => {
                        const savedBefore = reports.flatMap((r) => r.beforePhotoUrls ?? []);
                        const savedAfter = reports.flatMap((r) => r.afterPhotoUrls ?? []);
                        if (savedBefore.length === 0 && savedAfter.length === 0) {
                          return (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Photos are locked after job completion.
                            </p>
                          );
                        }
                        return (
                          <div className="grid grid-cols-3 gap-2">
                            {savedBefore.map((src, i) => (
                              <div key={`rb-${i}`} className="relative rounded-lg overflow-hidden border border-slate-300 dark:border-slate-700">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={src} alt={`Before ${i + 1}`} className="w-full h-20 object-cover" />
                              </div>
                            ))}
                            {savedAfter.map((src, i) => (
                              <div key={`ra-${i}`} className="relative rounded-lg overflow-hidden border border-emerald-500/50">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={src} alt={`After ${i + 1}`} className="w-full h-20 object-cover" />
                              </div>
                            ))}
                          </div>
                        );
                      })()
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="cursor-pointer py-2.5 px-3 rounded-xl border border-dashed border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-xs font-bold text-center">
                            {t.addBeforePhoto}
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              className="hidden"
                              onChange={(e) => void handlePhotoCapture(e, 'before')}
                            />
                          </label>
                          <label className="cursor-pointer py-2.5 px-3 rounded-xl border border-dashed border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-bold text-center">
                            {t.addAfterPhoto}
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              className="hidden"
                              onChange={(e) => void handlePhotoCapture(e, 'after')}
                            />
                          </label>
                        </div>
                        {(beforePhotos.length > 0 || afterPhotos.length > 0) && (
                          <div className="grid grid-cols-3 gap-2">
                            {beforePhotos.map((src, i) => (
                              <div key={`b-${i}`} className="relative rounded-lg overflow-hidden border border-slate-300 dark:border-slate-700">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={src} alt={`Before ${i + 1}`} className="w-full h-20 object-cover" />
                                <button
                                  type="button"
                                  onClick={() => setBeforePhotos((p) => p.filter((_, idx) => idx !== i))}
                                  className="absolute top-1 right-1 p-0.5 rounded bg-black/70 text-white"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                            {afterPhotos.map((src, i) => (
                              <div key={`a-${i}`} className="relative rounded-lg overflow-hidden border border-emerald-500/50">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={src} alt={`After ${i + 1}`} className="w-full h-20 object-cover" />
                                <button
                                  type="button"
                                  onClick={() => setAfterPhotos((p) => p.filter((_, idx) => idx !== i))}
                                  className="absolute top-1 right-1 p-0.5 rounded bg-black/70 text-white"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </section>

                  {/* e-Sign Field Service Report (FSR) */}
                  <form
                    onSubmit={handleSubmitFsr}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
                  >
                    <h3 className="text-xs font-bold flex items-center gap-1.5">
                      <FileSignature className="w-4 h-4 text-emerald-500" /> {t.fsrTitle}
                    </h3>

                    {isVisitLocked ? (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-2">
                        <Lock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span>
                          Field Service Report inputs and e-signatures are locked because this job is completed.
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-2.5 text-xs">
                        <div>
                          <label className="block font-semibold mb-1">{t.workPerformedLabel}</label>
                          <textarea
                            rows={3}
                            value={workPerformed}
                            onChange={(e) => setWorkPerformed(e.target.value)}
                            placeholder={t.workPerformedPlaceholder}
                            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                            required
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block font-semibold mb-1">{t.rootCauseLabel}</label>
                            <select
                              value={rootCauseCode}
                              onChange={(e) => setRootCauseCode(e.target.value)}
                              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-2"
                            >
                              {ROOT_CAUSE_CODES.map((c) => (
                                <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">{t.remedyLabel}</label>
                            <select
                              value={remedyCode}
                              onChange={(e) => setRemedyCode(e.target.value)}
                              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-2"
                            >
                              {REMEDY_CODES.map((c) => (
                                <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={signerName}
                            onChange={(e) => setSignerName(e.target.value)}
                            placeholder={t.customerNameLabel}
                            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                          />
                          <input
                            type="text"
                            value={signerTitle}
                            onChange={(e) => setSignerTitle(e.target.value)}
                            placeholder={t.customerTitleLabel}
                            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                          />
                        </div>

                        <SignaturePad label={t.customerSignature} value={customerSig} onChange={setCustomerSig} />
                        <SignaturePad label={t.technicianSignature} value={techSig} onChange={setTechSig} />

                        <button
                          type="submit"
                          disabled={submitting}
                          className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-50"
                        >
                          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSignature className="w-4 h-4" />}
                          {t.submitFsrBtn}
                        </button>
                      </div>
                    )}

                    {reports.length > 0 && (
                      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                        <div className="text-[11px] font-bold text-slate-500 uppercase">{t.submittedReports}</div>
                        {reports.map((r) => (
                          <div
                            key={r.id}
                            className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                                  {r.reportNumber}
                                </div>
                                <div className="text-[10px] text-slate-500 tabular-nums">
                                  {formatAbuDhabiDateTime(r.signedAt ?? r.createdAt)}
                                  {r.customerSignerName ? ` · Signed by ${r.customerSignerName}` : ''}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={downloadingPdfId === r.id}
                                  onClick={() => void handleDownloadPdf(r)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  {downloadingPdfId === r.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Download className="w-3 h-3" />
                                  )}{' '}
                                  {t.downloadPdf}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEmailModalReport(r);
                                    setEmailTo((r.emailedTo ?? []).join(', '));
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  <Mail className="w-3 h-3" /> {t.emailPdf}
                                </button>
                              </div>
                            </div>
                            {r.workPerformed && (
                              <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                                {r.workPerformed}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </form>
                </>
              )}
            </div>
          )}

          {/* ── TAB 3: INDEXEDDB OFFLINE SYNC QUEUE ─────────────────────── */}
          {tab === 'sync' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold flex items-center gap-1.5">
                    <UploadCloud className="w-4 h-4 text-emerald-500" /> {t.syncQueueTitle}
                  </h2>
                  <span className="text-xs font-bold tabular-nums">{queue.length}</span>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={!isOnline || syncing || queue.length === 0}
                    onClick={() => void handleSyncQueue(true)}
                    className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} /> {t.syncNow}
                  </button>
                  {queue.some((q) => q.status === 'FAILED') && (
                    <button
                      type="button"
                      onClick={async () => {
                        await clearFailedOfflineMutations();
                        setQueue(await listOfflineMutations());
                      }}
                      className="px-3 py-2.5 rounded-xl border border-rose-500/40 text-rose-600 dark:text-rose-400 text-xs font-bold"
                    >
                      {t.clearFailed}
                    </button>
                  )}
                </div>
              </div>

              {queue.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-800 p-8 text-center space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                  <p className="text-xs text-slate-500">{t.queueEmpty}</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {queue.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold">{item.label}</span>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              item.status === 'FAILED'
                                ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {item.status}
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              await removeOfflineMutation(item.id);
                              setQueue(await listOfflineMutations());
                            }}
                            className="p-1 text-slate-400 hover:text-rose-500"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="text-[10px] text-slate-500 tabular-nums">
                        {formatAbuDhabiDateTime(item.queuedAt, { includeSeconds: true })} · retries: {item.retryCount}
                      </div>
                      {item.lastError && <div className="text-[11px] text-rose-500">{item.lastError}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── TAB 4: PROFILE, DUTY STATUS, BIOMETRICS & LANGUAGE SETTINGS ── */}
          {tab === 'profile' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
                <h2 className="text-sm font-bold flex items-center gap-1.5">
                  <User className="w-4 h-4 text-emerald-500" /> {t.profileTitle}
                </h2>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-500">{t.availabilityLabel}</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {AVAILABILITY_OPTIONS.map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => void handleGpsHeartbeat(st)}
                        className={`py-2 px-2 rounded-xl text-[10px] font-bold border ${
                          activeTech?.availabilityStatus === st
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {st.replace('_', ' ')}
                      </button>
                    ))}
                  </div>
                  {lastGps && (
                    <p className="text-[11px] text-slate-500 tabular-nums pt-0.5">
                      Live GPS active: {lastGps.lat.toFixed(5)}, {lastGps.lng.toFixed(5)} · {formatAbuDhabiTime(lastGps.at, { includeSeconds: true })}
                    </p>
                  )}
                </div>

                {/* Biometric Sign-In (Fingerprint / Face ID) */}
                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-slate-500 flex items-center gap-1.5">
                      <Fingerprint className="w-3.5 h-3.5 text-emerald-500" /> Biometric Sign-In (Fingerprint / Face ID)
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        bioEnrolled
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      <ShieldCheck className="w-3 h-3" />
                      {bioEnrolled ? `Enabled (${bioDeviceCount})` : 'Not Enabled'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {bioCap.available
                      ? bioEnrolled
                        ? 'Your device biometric is active. Next time you sign out, tap Fingerprint / Face ID on the login screen.'
                        : 'Register your device fingerprint or face unlock for fast, secure 1-tap sign-in.'
                      : 'Biometric hardware is not configured or supported on this device/browser.'}
                  </p>
                  {bioCap.available && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={bioBusy}
                        onClick={() => void handleEnableBiometric()}
                        className="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                      >
                        <Fingerprint className="w-3.5 h-3.5" />
                        {bioBusy
                          ? 'Waiting for biometric…'
                          : bioEnrolled
                            ? 'Re-register This Device'
                            : 'Enable Fingerprint / Face ID'}
                      </button>
                      {bioEnrolled && (
                        <button
                          type="button"
                          disabled={bioBusy}
                          onClick={() => void handleDisableBiometric()}
                          className="px-3 py-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs font-bold disabled:opacity-50"
                        >
                          Disable
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="text-xs font-semibold text-slate-500 flex items-center gap-1">
                    <Globe className="w-3.5 h-3.5" /> {t.languageLabel}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {([
                      { key: 'en', label: 'English' },
                      { key: 'ar', label: 'العربية' },
                      { key: 'ur', label: 'اردو' },
                    ] as const).map((l) => (
                      <button
                        key={l.key}
                        type="button"
                        onClick={() => changeLang(l.key)}
                        className={`py-2 rounded-xl text-xs font-bold border ${
                          lang === l.key
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    {darkMode ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
                    {darkMode ? 'Light Mode' : 'Dark Mode'}
                  </button>
                  <div className="flex items-center gap-2">
                    {!(typeof window !== 'undefined' && (window as unknown as { Fleet360Android?: unknown }).Fleet360Android) && (
                      <Link
                        href="/service-tickets"
                        className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1"
                      >
                        {t.desktopPortalLink} <ExternalLink className="w-3 h-3" />
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={handleTechLogout}
                      className="px-3 py-2 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign Out
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>

        {/* Bottom Mobile Navigation Bar */}
        <nav className="fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 px-2 py-2">
          <div className="max-w-lg mx-auto grid grid-cols-4 gap-1">
            {([
              { key: 'jobs', label: t.tabJobs, icon: Wrench, badge: filteredVisits.length },
              { key: 'work', label: t.tabWork, icon: ClipboardCheck, badge: 0 },
              { key: 'sync', label: t.tabSync, icon: CloudOff, badge: queue.length },
              { key: 'profile', label: t.tabProfile, icon: User, badge: 0 },
            ] as const).map((item) => {
              const Icon = item.icon;
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setTab(item.key)}
                  className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl text-[10px] font-bold transition-colors ${
                    active
                      ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <Icon className="w-4 h-4 mb-0.5" />
                  <span className="truncate max-w-full px-1">{item.label}</span>
                  {item.badge > 0 && (
                    <span className="absolute top-1 right-4 px-1.5 rounded-full bg-emerald-600 text-white text-[9px] tabular-nums">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        {/* Geofence Override Modal */}
        {geoPrompt && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 space-y-3 shadow-2xl text-xs">
              <div className="flex items-center gap-2 font-bold text-amber-600 dark:text-amber-400 text-sm">
                <AlertTriangle className="w-5 h-5" /> {t.geofenceTitle}
              </div>
              <p className="text-slate-600 dark:text-slate-300">{geoPrompt.message}</p>
              <input
                value={geoPrompt.reason}
                onChange={(e) => setGeoPrompt({ ...geoPrompt, reason: e.target.value })}
                placeholder={t.geofencePlaceholder}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setGeoPrompt(null)}
                  className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  disabled={!geoPrompt.reason.trim()}
                  onClick={async () => {
                    const p = geoPrompt;
                    setGeoPrompt(null);
                    await runVisitTransition(p.visit, 'ON_SITE', {
                      latitude: p.lat,
                      longitude: p.lng,
                      geofenceOverrideReason: p.reason.trim(),
                    });
                  }}
                  className="px-4 py-2 rounded-xl bg-amber-600 text-white font-bold disabled:opacity-50"
                >
                  {t.geofenceConfirm}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Email FSR PDF Modal */}
        {emailModalReport && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <form
              onSubmit={handleEmailFsr}
              className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 space-y-3 shadow-2xl text-xs"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">{t.emailPdf}: {emailModalReport.reportNumber}</h3>
                <button type="button" onClick={() => setEmailModalReport(null)}>
                  <X className="w-4 h-4" />
                </button>
              </div>
              <input
                type="text"
                value={emailTo}
                onChange={(e) => setEmailTo(e.target.value)}
                placeholder="customer@company.ae"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                required
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEmailModalReport(null)}
                  className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={emailSending}
                  className="px-4 py-2 rounded-xl bg-indigo-600 text-white font-bold inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" /> {emailSending ? 'Sending…' : t.emailPdf}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
