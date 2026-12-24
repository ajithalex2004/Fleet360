/**
 * Global navigation registry — single source of truth for the collapsible
 * sidebar and the platform module tiles.
 *
 * Each MODULE has a top-level icon + landing href. Sub-pages drive the
 * second-level list (shown in the sidebar's flyout when collapsed, and
 * indented under the active module when expanded). Each sub-page click
 * opens a workspace tab.
 *
 * Adding a module here is sufficient — the sidebar picks it up, the tab
 * system can pin it, and (over time) the /platform tiles can read this
 * same array instead of duplicating it.
 */

import {
  LayoutDashboard,
  Headphones,
  Wrench,
  FileText,
  Car,
  Bus,
  School,
  Truck,
  Inbox,
  Siren,
  CarFront,
  UserCog,
  Building2,
  Smartphone,
  Banknote,
  Scale,
  AppWindow,
  BarChart3,
  Settings,
  Radio,
  Leaf,
  Package,
  Radar,
  Route,
  Gavel,
  Users,
  ClipboardList,
  MapPin,
  Receipt,
  ShieldCheck,
  Shield,
  CreditCard,
  BookOpen,
  RefreshCw,
  ArrowLeftRight,
  Fuel,
  AlertTriangle,
  GraduationCap,
  Trophy,
  Calendar,
  Workflow,
  Eye,
  Bell,
  Activity,
  Calculator,
  Repeat,
  Wallet,
  DollarSign,
  Lock,
  Network,
  FolderTree,
  Sliders,
  ListTree,
  KeyRound,
  FileSearch,
  Sparkles,
  MessageCircle,
  Tag,
  History,
  CheckCircle2,
  PieChart,
  Brain,
  GitMerge,
  Paperclip,
  Send,
  Pin,
  FileMinus,
  Target,
  BookText,
  TrendingUp,
  Clock,
  CalendarCheck2,
  Star,
  Gauge,
  Cpu,
  Briefcase,
  Globe,
  BusFront,
  UserCheck,
  FileCheck,
  Mail,
  Ambulance,
  type LucideIcon,
} from 'lucide-react';

export type NavCategory =
  | 'intelligence'
  | 'services'
  | 'operations'
  | 'assets'
  | 'governance'
  | 'finance'
  | 'admin';

export interface NavCategoryDef {
  id: NavCategory;
  label: string;
  shortLabel: string;
  icon: LucideIcon;
  description: string;
}

export const NAV_CATEGORIES: NavCategoryDef[] = [
  {
    id: 'intelligence',
    label: 'AI & Intelligence',
    shortLabel: 'Intelligence',
    icon: Sparkles,
    description: 'Autonomous copilot agents, platform governance & service triage',
  },
  {
    id: 'services',
    label: 'Transport Services',
    shortLabel: 'Services',
    icon: Bus,
    description: 'Staff transport, school buses, logistics, leasing & rental verticals',
  },
  {
    id: 'operations',
    label: 'Live Operations',
    shortLabel: 'Operations',
    icon: Radio,
    description: 'Central dispatch, private exchange marketplace & incident response',
  },
  {
    id: 'assets',
    label: 'Fleet & Assets',
    shortLabel: 'Assets',
    icon: CarFront,
    description: 'Vehicles, maintenance work orders, driver workforce & BLE tags',
  },
  {
    id: 'governance',
    label: 'Governance & ESG',
    shortLabel: 'Governance',
    icon: ShieldCheck,
    description: 'UAE compliance vault, sustainability carbon & performance BI',
  },
  {
    id: 'finance',
    label: 'Finance',
    shortLabel: 'Finance',
    icon: Banknote,
    description: 'Financial ledger, invoicing, tax, budgets & P&L',
  },
  {
    id: 'admin',
    label: 'Admin',
    shortLabel: 'Admin',
    icon: Settings,
    description: 'Company profile, hierarchy, users, roles & system configuration',
  },
];

export interface SubPage {
  /** Display label in the sidebar / tab. Sentence case. */
  label: string;
  /** Next.js route. The active sub-page is matched by exact pathname. */
  href: string;
  /** Optional Lucide icon — falls back to the parent module's icon in tabs. */
  icon?: LucideIcon;
  /**
   * Hide this sub-page from the sidebar unless the user has roleCode
   * 'SUPER_ADMIN'. The page itself is still reachable by URL (the API-side
   * permission checks remain authoritative); this just keeps the sidebar
   * uncluttered for tenant admins who can't act on it.
   */
  superOnly?: boolean;
  /**
   * Optional per-tenant admin navigation key (stored in `tenant_admin_nav_permissions`).
   * Controlled by Super Admin via Admin -> Tenants -> [Tenant] -> Admin Access.
   */
  navKey?: string;
  /**
   * When true, this sub-page is hidden from Tenant Admins by default unless
   * explicitly granted (`navPermissions[navKey] === true`) by a Super Admin.
   */
  defaultHiddenForTenantAdmin?: boolean;
  /**
   * Optional group heading (uppercase caption) rendered above this row and
   * every subsequent row that shares the same group value, until the group
   * changes or ends. Undefined leaves the item ungrouped (rendered flush at
   * the top of the module's list — used for Dashboard-style landing rows).
   * Order matters: sort sub-pages by group in the desired display order.
   */
  group?: string;
  children?: SubPage[];
}

export interface ModuleDef {
  id: string;
  /** Operational category in the sidebar & platform hub */
  category: NavCategory;
  /** Display label in the sidebar. Sentence case. */
  label: string;
  /** Landing href when the module is clicked directly. */
  href: string;
  icon: LucideIcon;
  /** Optional sub-pages (sidebar flyout / inline sub-list). */
  subPages?: SubPage[];
}

export const MODULES: ModuleDef[] = [
  // ── 1. AI & INTELLIGENCE ──────────────────────────────────────────
  {
    id: 'agents',
    category: 'intelligence',
    label: 'AI agents',
    href: '/agents',
    icon: Sparkles,
  },
  {
    id: 'ai-platform',
    category: 'intelligence',
    label: 'AI platform',
    href: '/ai-platform',
    icon: Brain,
    subPages: [
      { label: 'Predictive maintenance', href: '/ai-platform/predictive', icon: Sparkles },
    ],
  },

  // ── 2. TRANSPORT SERVICES (LOB) ───────────────────────────────────
  {
    id: 'bus-ops',
    category: 'services',
    label: 'Staff transport',
    href: '/bus-ops',
    icon: Bus,
    subPages: [
      // Overview — no group; Dashboard sits flush at the top.
      { label: 'Dashboard',           href: '/bus-ops',                     icon: LayoutDashboard },

      // Planning — design-time network (what the service *looks like*).
      { label: 'Routes',              href: '/bus-ops/routes',              icon: Route,           group: 'Planning' },
      { label: 'Route Optimization',  href: '/bus-ops/route-planner',       icon: Route,           group: 'Planning' },
      { label: 'Schedules',           href: '/bus-ops/schedules',           icon: Calendar,        group: 'Planning' },
      { label: 'Schedule Templates',  href: '/bus-ops/schedule-templates',  icon: Repeat,          group: 'Planning' },
      { label: 'Planning Engine',     href: '/bus-ops/planning-engine',     icon: Sparkles,        group: 'Planning' },
      { label: 'Route Consolidation', href: '/bus-ops/route-consolidation', icon: GitMerge,        group: 'Planning' },
      { label: 'Transport Calendars', href: '/bus-ops/transport-calendars', icon: CalendarCheck2,  group: 'Planning' },

      // Operations — day-of-service execution.
      { label: 'Trip Monitor',           href: '/bus-ops/dispatch',            icon: Radio,           group: 'Operations' },
      { label: 'Bus & Limo Marketplace', href: '/bus-ops/marketplace',         icon: Gavel,           group: 'Operations' },
      { label: 'Outsource Management',   href: '/exchange/jobs',               icon: ArrowLeftRight,  group: 'Operations' },
      { label: 'SLA Monitor & Alerts', href: '/bus-ops/sla-monitor',        icon: Clock,           group: 'Operations' },
      { label: 'Optimisation Status', href: '/bus-ops/optimisation',        icon: Sparkles,        group: 'Operations' },
      { label: 'Demand forecast',     href: '/bus-ops/demand-forecast',     icon: TrendingUp,      group: 'Operations' },

      // Tracking — real-time telemetry / geospatial infrastructure.
      { label: 'Live Fleet Map',      href: '/bus-ops/live-map',            icon: Radar,           group: 'Tracking' },
      { label: 'Geofences',           href: '/bus-ops/geofences',           icon: MapPin,          group: 'Tracking' },
      { label: 'Gateways',            href: '/bus-ops/gateways',            icon: Network,         group: 'Tracking' },

      // Workforce — passengers + drivers + roster.
      { label: 'Passengers',          href: '/bus-ops/passengers',          icon: Users,           group: 'Workforce' },
      { label: 'Employees',           href: '/bus-ops/staff',               icon: Users,           group: 'Workforce' },
      { label: 'Drivers Performance', href: '/bus-ops/drivers',             icon: UserCog,         group: 'Workforce' },
      { label: 'Driver Fatigue & Rest', href: '/bus-ops/drivers/fatigue',   icon: Shield,          group: 'Workforce' },

      // Requests — inbound demand / exceptions.
      { label: 'Ad-hoc & Overtime',   href: '/bus-ops/adhoc-dispatch',      icon: ClipboardList,   group: 'Requests' },
      { label: 'Transport requests',  href: '/bus-ops/transport-requests',  icon: ClipboardList,   group: 'Requests' },
      { label: 'Incidents',           href: '/bus-ops/incidents',           icon: AlertTriangle,   group: 'Requests' },

      // Analytics — after-the-fact reporting.
      { label: 'Analytics',           href: '/bus-ops/analytics',           icon: BarChart3,       group: 'Analytics' },
      { label: 'Cost Allocation',     href: '/bus-ops/cost-allocation',     icon: Calculator,      group: 'Analytics' },
      { label: 'ESG Carbon Footprint', href: '/bus-ops/esg',                icon: Leaf,            group: 'Analytics' },
    ],
  },
  {
    id: 'school-bus',
    category: 'services',
    label: 'School bus',
    href: '/school-bus',
    icon: School,
    subPages: [
      { label: 'Dashboard',         href: '/school-bus',                   icon: LayoutDashboard },
      { label: 'Students',          href: '/school-bus/students',          icon: GraduationCap },
      { label: 'Attendance',        href: '/school-bus/attendance',        icon: CheckCircle2 },
      { label: 'Routes',            href: '/school-bus/routes',            icon: Route },
      { label: 'Route planner',     href: '/school-bus/route-planner',     icon: Route },
      { label: 'Stops',             href: '/school-bus/stops',             icon: MapPin },
      { label: 'Schedules',         href: '/school-bus/schedules',         icon: Calendar },
      { label: 'Trips',             href: '/school-bus/trips',             icon: Truck },
      { label: 'Live map',          href: '/school-bus/live-map',          icon: MapPin },
      { label: 'Allocations',       href: '/school-bus/allocations',       icon: Pin },
      { label: 'Seat availability', href: '/school-bus/seat-availability', icon: Calendar },
      { label: 'Attendants',        href: '/school-bus/attendants',        icon: Users },
      { label: 'Driver scores',     href: '/school-bus/driver-scores',     icon: Trophy },
      { label: 'Dispatch',          href: '/school-bus/dispatch',          icon: Radio },
      { label: 'Fees',              href: '/school-bus/fees',              icon: DollarSign },
      { label: 'Intelligence',      href: '/school-bus/intelligence',      icon: Brain },
      { label: 'Reports',           href: '/school-bus/reports',           icon: FileText },
      { label: 'Analytics',         href: '/school-bus/analytics',         icon: BarChart3 },
    ],
  },
  {
    id: 'logistics',
    category: 'services',
    label: 'Logistics',
    href: '/logistics',
    icon: Truck,
    subPages: [
      { label: 'Dashboard',           href: '/logistics',                   icon: LayoutDashboard },
      {
        label: 'Port & Container Drayage',
        href: '/logistics/drayage',
        icon: Package,
        children: [
          { label: 'Dashboard',               href: '/logistics/drayage',                    icon: LayoutDashboard },
          { label: 'Notifications',           href: '/logistics/drayage/notifications',      icon: Bell },
          { label: 'Create Jobs',             href: '/logistics/drayage/create-jobs',        icon: Package },
          { label: 'Job Assignment',          href: '/logistics/drayage/assignment',         icon: ClipboardList },
          { label: 'Job Tracking',            href: '/logistics/drayage/tracking',           icon: Activity },
          { label: 'Job History',             href: '/logistics/drayage/history',            icon: History },
          { label: 'Containers',              href: '/logistics/drayage/containers',         icon: Package },
          { label: 'Demurrage & Port Free-Days', href: '/logistics/drayage/demurrage-config', icon: Clock },
          { label: 'Payments',                href: '/logistics/drayage/payments',           icon: DollarSign },
          { label: 'Analytics',               href: '/logistics/drayage/analytics',          icon: BarChart3 },
          { label: 'Trailers',                href: '/logistics/drayage/trailers',           icon: Truck },
          { label: 'Client Master',           href: '/logistics/drayage/clients',            icon: Users },
          { label: 'Terminal & Consignee',    href: '/logistics/drayage/terminal-map',       icon: MapPin },
          { label: 'Reports',                 href: '/logistics/drayage/reports',            icon: FileText },
        ],
      },
      { label: 'Control tower',       href: '/logistics/control-tower',     icon: Radar },
      { label: 'Dispatch board',      href: '/logistics/dispatch',          icon: Route },
      { label: 'Freight marketplace', href: '/logistics/marketplace',       icon: Gavel },
      { label: 'Carrier network',     href: '/logistics/carriers',          icon: Building2 },
      { label: 'Shippers',            href: '/logistics/shippers',          icon: Users },
      { label: 'Shipper portal config', href: '/admin/shipper-portal-config', icon: Sliders,       navKey: 'shipper-portal-config' },
      { label: 'Shipping requests',   href: '/logistics/shipping-requests', icon: ClipboardList },
      { label: 'Route optimizer',     href: '/logistics/planner',           icon: Route },
      { label: 'Shipment orders',     href: '/logistics/trips',             icon: Truck },
      { label: 'Vehicles',            href: '/logistics/vehicles',          icon: CarFront },
      { label: 'Drivers',             href: '/logistics/drivers',           icon: UserCog },
      { label: 'Live tracking',       href: '/logistics/tracking',          icon: MapPin },
      { label: 'Freight quotes',      href: '/logistics/quotes',            icon: FileText },
      { label: 'Rate contracts',      href: '/logistics/rate-contracts',    icon: FileText },
      { label: 'Settlements',         href: '/logistics/settlements',       icon: Receipt },
      { label: 'Analytics',           href: '/logistics/analytics',         icon: BarChart3 },
    ],
  },
  {
    id: 'leasing',
    category: 'services',
    label: 'Leasing',
    href: '/leasing',
    icon: FileText,
    subPages: [
      { label: 'Dashboard',           href: '/leasing',                     icon: LayoutDashboard },
      { label: 'Inquiries',           href: '/leasing/inquiries',           icon: MessageCircle,  group: 'Sales' },
      { label: 'Lead channels',       href: '/leasing/lead-channels',       icon: Radio,           group: 'Sales' },
      { label: 'CRM & leads',         href: '/leasing/crm',                 icon: Target,          group: 'Sales' },
      { label: 'Quotations',          href: '/leasing/quotations',          icon: FileText,        group: 'Sales' },
      { label: 'Credit assessments',  href: '/leasing/credit-assessments',  icon: ShieldCheck,     group: 'Sales' },
      { label: 'Lease agreements',    href: '/leasing/contracts-v2',        icon: FileText,        group: 'Contracts' },
      { label: 'E-signing console',   href: '/admin/esign',                 icon: Eye,             group: 'Contracts', navKey: 'esign' },
      { label: 'Amendments',          href: '/leasing/amendments',          icon: RefreshCw,       group: 'Contracts' },
      { label: 'Renewals',            href: '/leasing/renewals',            icon: RefreshCw,       group: 'Contracts' },
      { label: 'Early terminations',  href: '/leasing/early-terminations',  icon: AlertTriangle,   group: 'Contracts' },
      { label: 'Transfers',           href: '/leasing/transfers',           icon: ArrowLeftRight,  group: 'Contracts' },
      { label: 'Drivers',             href: '/leasing/drivers',             icon: UserCog,         group: 'Fleet & drivers' },
      { label: 'Mileage',             href: '/leasing/mileage',             icon: Activity,        group: 'Fleet & drivers' },
      { label: 'Vehicle exchanges',   href: '/leasing/vehicle-exchange',    icon: Repeat,          group: 'Fleet & drivers' },
      { label: 'Handover',            href: '/leasing/handover',            icon: Send,            group: 'Fleet & drivers' },
      { label: 'Field operations',    href: '/leasing/field',               icon: Smartphone,      group: 'Fleet & drivers' },
      { label: 'Pre-billing',         href: '/leasing/pre-billing',         icon: Receipt,         group: 'Billing & records' },
      { label: 'Invoices',            href: '/leasing/invoices',            icon: CreditCard,      group: 'Billing & records' },
      { label: 'Documents',           href: '/leasing/documents',           icon: Paperclip,       group: 'Billing & records' },
      { label: 'Lessees',             href: '/leasing/lessees',             icon: Users,           group: 'Master data' },
      { label: 'Branch staff',        href: '/leasing/staff',               icon: Building2,       group: 'Master data' },
      { label: 'Bulk import',         href: '/leasing/import',              icon: Package,         group: 'Master data' },
      { label: 'Alerts',              href: '/leasing/alerts',              icon: Bell,            group: 'Monitoring' },
      { label: 'Analytics',           href: '/leasing/analytics',           icon: BarChart3,       group: 'Monitoring' },
    ],
  },
  {
    id: 'rental',
    category: 'services',
    label: 'Rent-a-Car',
    href: '/rental',
    icon: Car,
    subPages: [
      { label: 'Dashboard',                 href: '/rental',                  icon: LayoutDashboard },

      // Counter & Operations
      { label: 'Counter (Pick-Up & Return)', href: '/rental/counter',         icon: FileCheck,       group: 'Counter & Operations' },
      { label: 'Availability Calendar',     href: '/rental/availability',     icon: Calendar,        group: 'Counter & Operations' },
      { label: 'Extensions & Renewals',     href: '/rental/renewals',         icon: RefreshCw,       group: 'Counter & Operations' },
      { label: 'Inter-Branch Transfers',    href: '/rental/transfers',        icon: ArrowLeftRight,  group: 'Counter & Operations' },

      // Reservations & Sales
      { label: 'Bookings',                  href: '/rental/bookings',         icon: CalendarCheck2,  group: 'Reservations & Sales' },
      { label: 'AI Booking Copilot',        href: '/rental/bookings/copilot', icon: Sparkles,        group: 'Reservations & Sales' },
      { label: 'Inquiries',                 href: '/rental/inquiries',        icon: MessageCircle,   group: 'Reservations & Sales' },
      { label: 'Quotations',                href: '/rental/quotations',       icon: FileText,        group: 'Reservations & Sales' },
      { label: 'Agreements',                href: '/rental/agreements',       icon: FileText,        group: 'Reservations & Sales' },
      { label: 'E-signing console',         href: '/admin/esign',             icon: Eye,             group: 'Reservations & Sales', navKey: 'esign' },
      { label: 'Customers & B2B',           href: '/rental/customers',        icon: Users,           group: 'Reservations & Sales' },

      // Master Price List & Yield
      { label: 'Master Price List',         href: '/rental/rates',            icon: Tag,             group: 'Master Price List & Yield' },
      { label: 'Event Surge Calendar',      href: '/rental/rates/events',     icon: Calendar,        group: 'Master Price List & Yield' },
      { label: 'Yield Simulator',           href: '/rental/rates/yield',      icon: TrendingUp,      group: 'Master Price List & Yield' },
      { label: 'Ancillaries & Add-Ons',     href: '/rental/ancillaries',      icon: Package,         group: 'Master Price List & Yield' },

      // Billing & Claims
      { label: 'Invoices & Pre-Auths',      href: '/rental/invoices',         icon: Receipt,         group: 'Billing & Claims' },
      { label: 'Damage Claims',             href: '/rental/damage-claims',    icon: AlertTriangle,   group: 'Billing & Claims' },
      { label: 'AI Damage Triage',          href: '/rental/damage-claims/ai', icon: Sparkles,        group: 'Billing & Claims' },
      { label: 'Documents',                 href: '/rental/documents',        icon: Paperclip,       group: 'Billing & Claims' },

      // Network & Analytics
      { label: 'Branches',                  href: '/rental/branches',         icon: Building2,       group: 'Network & Analytics' },
      { label: 'Branch Staff',              href: '/rental/staff',            icon: UserCog,         group: 'Network & Analytics' },
      { label: 'OTA Channels',              href: '/rental/channels',         icon: Network,         group: 'Network & Analytics' },
      { label: 'Insurance Policies',        href: '/rental/insurance',        icon: Shield,          group: 'Network & Analytics' },
      { label: 'Expiry Alerts',             href: '/rental/alerts',           icon: Bell,            group: 'Network & Analytics' },
      { label: 'KPI & Analytics',           href: '/rental/analytics/kpi',    icon: BarChart3,       group: 'Network & Analytics' },
      { label: 'Branch Analytics',          href: '/rental/analytics',        icon: PieChart,        group: 'Network & Analytics' },
    ],
  },

  // ── 3. LIVE OPERATIONS & DISPATCH ────────────────────────────────
  {
    id: 'dispatch',
    category: 'operations',
    label: 'Dispatch',
    href: '/dispatch',
    icon: Radio,
    subPages: [
      { label: 'Dashboard',              href: '/dispatch',             icon: LayoutDashboard },
      { label: 'Command',                href: '/dispatch/command',     icon: Radio },
      { label: 'Jobs',                   href: '/dispatch/jobs',        icon: ClipboardList },
      { label: 'Bus & Limo Marketplace', href: '/dispatch/marketplace', icon: Gavel },
      { label: 'Ambulance',              href: '/dispatch/ambulance',   icon: Send },
      { label: 'School bus',             href: '/dispatch/school-bus',  icon: School },
      { label: 'Merge',                  href: '/dispatch/merge',       icon: Network },
      { label: 'Analytics',              href: '/dispatch/analytics',   icon: BarChart3 },
    ],
  },
  {
    id: 'exchange',
    category: 'operations',
    label: 'Fleet360 Exchange',
    href: '/exchange/dashboard',
    icon: ArrowLeftRight,
    subPages: [
      { label: 'Dashboard', href: '/exchange/dashboard', icon: LayoutDashboard },
      { label: 'Marketplace Feed', href: '/exchange/marketplace', icon: Globe, group: 'Sourcing' },
      { label: 'Jobs & Requests', href: '/exchange/jobs', icon: Briefcase, group: 'Sourcing' },
      { label: 'Quotations', href: '/exchange/quotations', icon: DollarSign, group: 'Sourcing' },
      { label: 'Performance Scorecard', href: '/exchange/scorecard', icon: Trophy, group: 'Operations' },
      { label: 'Settlement Statements', href: '/exchange/statements', icon: Receipt, group: 'Settlement' },
      { label: 'Fleet Register', href: '/exchange/fleet', icon: Truck, group: 'Network' },
      { label: 'Driver Roster', href: '/exchange/drivers', icon: Users, group: 'Network' },
      { label: 'Compliance Vault', href: '/exchange/compliance', icon: ShieldCheck, group: 'Network' },
      { label: 'Company Profile', href: '/exchange/profile', icon: Building2, group: 'Network' },
    ],
  },
  {
    id: 'incidents',
    category: 'operations',
    label: 'Incidents & ERS',
    href: '/incidents',
    icon: Siren,
    subPages: [
      { label: 'Dashboard',           href: '/incidents',         icon: LayoutDashboard },
      { label: 'Active incidents',    href: '/incidents/active',  icon: AlertTriangle },
      { label: 'Reports & analytics', href: '/incidents/reports', icon: FileText },
    ],
  },
  {
    id: 'ambulance',
    category: 'operations',
    label: 'Ambulance',
    href: '/ambulance',
    icon: Ambulance,
    subPages: [
      { label: 'Dashboard',                href: '/ambulance',              icon: LayoutDashboard },
      { label: 'Clinical call log',        href: '/ambulance/calls',        icon: ClipboardList },
      { label: 'Auto-dispatch CAD',        href: '/ambulance/dispatch',     icon: Radio },
      { label: 'Capabilities & readiness', href: '/ambulance/capabilities', icon: ShieldCheck },
      { label: 'EMS reports',              href: '/ambulance/reports',      icon: BarChart3 },
    ],
  },
  {
    // Field Service Management — the service desk (requests, SLAs, CSAT) and its
    // configuration. Keeps the 'service-tickets' id so existing permissions,
    // subscriptions and features are unchanged.
    id: 'service-tickets',
    category: 'operations',
    label: 'Field Service Management',
    href: '/service-tickets',
    icon: Headphones,
    subPages: [
      { label: 'Executive Dashboard', href: '/service-tickets/dashboard', icon: BarChart3 },
      { label: 'Service Requests', href: '/service-tickets', icon: LayoutDashboard },
      { label: 'Dispatch Board & Map', href: '/service-tickets/dispatch', icon: Calendar },
      { label: 'Route Optimizer & ERP', href: '/service-tickets/routes', icon: Route },
      { label: 'Technician Field App', href: '/service-tickets/field-app', icon: Smartphone },
      { label: 'Technician Mobile PWA', href: '/technician-app', icon: Smartphone },
      { label: 'Checklist Templates', href: '/service-tickets/checklists', icon: ClipboardList },
      { label: 'Technicians & Teams', href: '/service-tickets/technicians', icon: Users },
      { label: 'Inventory & Van Stock', href: '/service-tickets/inventory', icon: Package },
      { label: 'AMC & Warranties', href: '/service-tickets/contracts', icon: ShieldCheck },
      { label: 'Entities / Sites', href: '/service-tickets/sites', icon: MapPin },
      { label: 'Service Catalog & SLA', href: '/service-tickets/catalog', icon: ListTree },
      { label: 'SLA Matrix', href: '/service-tickets/sla', icon: Clock },
      { label: 'SLA Calendars & Webhooks', href: '/service-tickets/sla/config', icon: Bell },
      { label: 'Reports & Exports', href: '/service-tickets/reports', icon: FileText },
      { label: 'CSAT Analytics', href: '/service-tickets/csat', icon: Star },
      { label: 'WhatsApp console', href: '/admin/whatsapp', icon: MessageCircle, navKey: 'whatsapp' },
      { label: 'Service configuration', href: '/admin/service-config', icon: Sliders, navKey: 'service-config' },
    ],
  },
  {
    id: 'booking-portal',
    category: 'operations',
    label: 'Booking portal',
    href: '/booking-portal',
    icon: Smartphone,
    subPages: [
      { label: 'Dashboard',              href: '/booking-portal',             icon: LayoutDashboard },
      { label: 'New booking',            href: '/booking-portal/new',         icon: Send },
      { label: 'Service request',        href: '/booking-portal/service-request', icon: Wrench },
      { label: 'My bookings',            href: '/booking-portal/my-bookings', icon: BookOpen },
      { label: 'Approvals',              href: '/booking-portal/approvals',   icon: CheckCircle2 },
      { label: 'Customer requests',      href: '/booking-portal/customer-requests', icon: Inbox },
      { label: 'Limo & Bus Marketplace', href: '/booking-portal/marketplace', icon: Gavel },
    ],
  },
  {
    id: 'mobile-apps',
    category: 'operations',
    label: 'Mobile apps',
    href: '/mobile-apps',
    icon: AppWindow,
    subPages: [
      { label: 'PWA Gallery', href: '/mobile-apps', icon: AppWindow },
      { label: 'Technician App (FSM)', href: '/technician-app', icon: Wrench },
      { label: 'Driver App', href: '/driver-app', icon: Truck },
      { label: 'Booking App', href: '/m', icon: Smartphone },
      { label: 'STS Driver', href: '/bus-ops/driver', icon: BusFront },
      { label: 'STS Passenger', href: '/bus-ops/passenger', icon: UserCheck },
      { label: 'RAC Counter', href: '/rental/counter', icon: FileCheck },
      { label: 'Leasing Field', href: '/leasing/field', icon: Wrench },
      { label: 'SchoolBus Parent', href: '/school-bus/parent', icon: Users },
      { label: 'SchoolBus Driver', href: '/school-bus/driver', icon: BusFront },
    ],
  },

  // ── 4. FLEET, ASSETS & WORKFORCE ──────────────────────────────────
  {
    id: 'fleet',
    category: 'assets',
    label: 'Fleet & Assets',
    href: '/fleet',
    icon: CarFront,
    subPages: [
      { label: 'Dashboard',             href: '/fleet',                icon: LayoutDashboard, group: 'Fleet Operations' },
      { label: 'Vehicle master',        href: '/fleet/vehicles',       icon: Car,             group: 'Fleet Operations' },
      { label: 'Allocations',           href: '/fleet/allocations',    icon: Pin,             group: 'Fleet Operations' },
      { label: 'Transfers',             href: '/fleet/transfers',      icon: ArrowLeftRight,  group: 'Fleet Operations' },
      { label: 'Vehicle types',         href: '/fleet/vehicle-types',  icon: Tag,             group: 'Fleet Operations' },
      { label: 'Live Telematics & IoT', href: '/fleet/telematics',     icon: Radio,           group: 'Telematics & Health' },
      { label: 'CAN-bus diagnostics',   href: '/fleet/diagnostics',    icon: Cpu,             group: 'Telematics & Health' },
      { label: 'Work orders',           href: '/fleet/work-orders',    icon: Wrench,          group: 'Maintenance' },
      { label: 'Predictive maintenance', href: '/fleet/intelligence',  icon: Brain,           group: 'Maintenance' },
      { label: 'NUI Reason Master',     href: '/fleet/nui-reasons',    icon: BookOpen,        group: 'Maintenance', navKey: 'nui-reasons' },
      { label: 'Insurance',             href: '/fleet/insurance',      icon: Shield,          group: 'Compliance & Costs' },
      { label: 'Documents',             href: '/fleet/documents',      icon: FileText,        group: 'Compliance & Costs' },
      { label: 'Hours of service',      href: '/fleet/hos',            icon: Clock,           group: 'Compliance & Costs' },
      { label: 'Fuel logs',             href: '/fleet/fuel',           icon: Fuel,            group: 'Compliance & Costs' },
      { label: 'Traffic fines',         href: '/fleet/fines',          icon: AlertTriangle,   group: 'Compliance & Costs' },
      { label: 'TCO analysis',          href: '/fleet/tco',            icon: PieChart,        group: 'Compliance & Costs' },
    ],
  },
  {
    id: 'maintenance',
    category: 'assets',
    label: 'Maintenance',
    href: '/maintenance',
    icon: Wrench,
    subPages: [
      { label: 'Dashboard',           href: '/maintenance',                    icon: LayoutDashboard },
      { label: 'Requests list',       href: '/maintenance/requests',           icon: ClipboardList },
      { label: 'Maintenance history', href: '/maintenance/history',            icon: History },
      { label: 'Approvals',           href: '/maintenance/approvals',          icon: CheckCircle2 },
      { label: 'Analytics',           href: '/maintenance/analytics',          icon: BarChart3 },
      { label: 'Work orders',         href: '/maintenance/work-orders',        icon: Wrench },
      { label: 'PM plans',            href: '/maintenance/pm-plans',           icon: ClipboardList },
      { label: 'Schedule',            href: '/maintenance/schedule',           icon: Calendar },
      { label: 'Garage assignments',  href: '/maintenance/garage-assignments', icon: Building2 },
      { label: 'Predictive alerts',   href: '/maintenance/predictive-alerts',  icon: Sparkles },
      { label: 'Warranties',          href: '/maintenance/warranty',           icon: ShieldCheck },
      { label: 'Breakdowns',          href: '/maintenance/breakdown',          icon: AlertTriangle },
      { label: 'SLA',                 href: '/maintenance/sla',                icon: TrendingUp },
      { label: 'Risk scores',         href: '/maintenance/risk',               icon: Gauge },
      { label: 'NUI Reason Master',   href: '/fleet/nui-reasons',              icon: BookOpen, navKey: 'nui-reasons' },
    ],
  },
  {
    id: 'driver-mgmt',
    category: 'assets',
    label: 'Drivers',
    href: '/driver-mgmt',
    icon: UserCog,
    subPages: [
      { label: 'Dashboard',    href: '/driver-mgmt',             icon: LayoutDashboard },
      { label: 'Profiles',     href: '/driver-mgmt/profiles',    icon: Users },
      { label: 'Documents',    href: '/driver-mgmt/documents',   icon: FileText },
      { label: 'Shifts',       href: '/driver-mgmt/shifts',      icon: Calendar },
      { label: 'Training',     href: '/driver-mgmt/training',    icon: GraduationCap },
      { label: 'Performance',  href: '/driver-mgmt/performance', icon: Trophy },
    ],
  },
  {
    id: 'assets',
    category: 'assets',
    label: 'Assets',
    href: '/assets',
    icon: Package,
    subPages: [
      { label: 'Dashboard',      href: '/assets',                icon: LayoutDashboard },
      { label: 'Registry',       href: '/assets/registry',       icon: ClipboardList },
      { label: 'Categories',     href: '/assets/categories',     icon: Tag },
      { label: 'Stock',          href: '/assets/stock',          icon: Package },
      { label: 'Transactions',   href: '/assets/transactions',   icon: ArrowLeftRight },
      { label: 'Timeline',       href: '/assets/timeline',       icon: History },
      { label: 'Map',            href: '/assets/map',            icon: MapPin },
      { label: 'Dispatch',       href: '/assets/dispatch',       icon: Radio },
      { label: 'HVA',            href: '/assets/hva',            icon: Shield },
      { label: 'Medical',        href: '/assets/medical',        icon: Send },
      { label: 'Personnel',      href: '/assets/personnel',      icon: Users },
      { label: 'Returns',        href: '/assets/returns',        icon: ArrowLeftRight },
      { label: 'SPM',            href: '/assets/spm',            icon: Sliders },
      { label: 'BLE tags',       href: '/assets/ble-tags',       icon: Tag },
      { label: 'BLE zones',      href: '/assets/ble-zones',      icon: MapPin },
      { label: 'BLE gateways',   href: '/assets/ble-gateways',   icon: Network },
      { label: 'BLE detections', href: '/assets/ble-detections', icon: Activity },
      { label: 'BLE alerts',     href: '/assets/ble-alerts',     icon: Bell },
    ],
  },
  {
    id: 'locations',
    category: 'assets',
    label: 'Locations',
    href: '/locations',
    icon: MapPin,
  },

  // ── 5. GOVERNANCE, ESG & COMPLIANCE ───────────────────────────────
  {
    id: 'compliance',
    category: 'governance',
    label: 'Compliance',
    href: '/compliance',
    icon: ShieldCheck,
    subPages: [
      { label: 'Dashboard', href: '/compliance',           icon: LayoutDashboard },
      { label: 'Documents', href: '/compliance/documents', icon: FileText },
      { label: 'Insurance', href: '/compliance/insurance', icon: Shield },
      { label: 'Permits',   href: '/compliance/permits',   icon: FileText },
      { label: 'Salik',     href: '/compliance/salik',     icon: CreditCard },
    ],
  },
  {
    id: 'sustainability',
    category: 'governance',
    label: 'Sustainability',
    href: '/sustainability',
    icon: Leaf,
    subPages: [
      { label: 'Dashboard',      href: '/sustainability',                icon: LayoutDashboard },
      { label: 'Fleet carbon',   href: '/sustainability/fleet-carbon',   icon: Leaf },
      { label: 'Modal shift',    href: '/sustainability/modal-shift',    icon: ArrowLeftRight },
      { label: 'Paperless',      href: '/sustainability/paperless',      icon: FileText },
      { label: 'Certifications', href: '/sustainability/certifications', icon: ShieldCheck },
      { label: 'Reports',        href: '/sustainability/reports',        icon: BarChart3 },
      { label: 'Settings',       href: '/sustainability/settings',       icon: Settings },
    ],
  },
  {
    id: 'reports',
    category: 'governance',
    label: 'Reports',
    href: '/reports',
    icon: BarChart3,
    subPages: [
      { label: 'Dashboard',          href: '/reports',                    icon: LayoutDashboard },
      { label: 'Fleet utilisation',  href: '/reports/fleet-utilization',  icon: CarFront },
      { label: 'Revenue',            href: '/reports/revenue',            icon: DollarSign },
      { label: 'Maintenance',        href: '/reports/maintenance',        icon: Wrench },
      { label: 'Driver performance', href: '/reports/driver-performance', icon: Trophy },
      { label: 'Scheduled reports',  href: '/reports/scheduled',          icon: Calendar },
    ],
  },
  {
    id: 'vendors',
    category: 'admin',
    label: 'Vendors & Partners',
    href: '/vendors',
    icon: Building2,
    subPages: [
      { label: 'Overview',              href: '/vendors',              icon: LayoutDashboard },
      { label: 'Outsource Management',  href: '/exchange/jobs',        icon: ArrowLeftRight, group: 'Transport Outsourcing' },
      { label: 'Partner Marketplace',   href: '/exchange/marketplace', icon: Globe,          group: 'Transport Outsourcing' },
      { label: 'Partner Scorecards',    href: '/exchange/scorecard',   icon: Trophy,         group: 'Transport Outsourcing' },
      { label: 'Partner onboarding',    href: '/admin/partner-onboarding', icon: ShieldCheck, group: 'Transport Outsourcing', navKey: 'partner-onboarding' },
      { label: 'Settlements & Tax Invoices', href: '/exchange/statements', icon: Receipt,    group: 'Transport Outsourcing' },
      { label: 'Garage management',     href: '/vendors/garages',      icon: Building2,      group: 'Maintenance & Garages' },
      { label: 'Garage portal',         href: '/vendors/garage-portal', icon: Send,          group: 'Maintenance & Garages' },
    ],
  },
  {
    id: 'customer-mgmt',
    category: 'admin',
    label: 'Customers',
    href: '/customer-mgmt',
    icon: Building2,
    subPages: [
      { label: 'Customers',       href: '/customer-mgmt',           icon: Users },
      { label: 'Entities / Sites', href: '/customer-mgmt/sites',    icon: MapPin },
      { label: 'Hierarchy setup', href: '/customer-mgmt/hierarchy', icon: Network },
      { label: 'Customer Portal access', href: '/customer-mgmt/portal-access', icon: KeyRound },
      { label: 'Transport Services catalogue', href: '/customer-mgmt/transport-catalog', icon: Truck },
    ],
  },

  // ── 6. ENTERPRISE & ADMIN ─────────────────────────────────────────
  {
    id: 'finance',
    category: 'finance',
    label: 'Finance',
    href: '/finance',
    icon: Banknote,
    subPages: [
      { label: 'Dashboard',            href: '/finance',                     icon: LayoutDashboard },
      { label: 'Invoices',             href: '/finance/invoices',            icon: FileText },
      { label: 'Recurring invoices',   href: '/finance/recurring-invoices',  icon: Repeat },
      { label: 'Payments',             href: '/finance/payments',            icon: CreditCard },
      { label: 'Credit notes',         href: '/finance/credit-notes',        icon: FileMinus },
      { label: 'AR aging',             href: '/finance/ar-aging',            icon: Clock },
      { label: 'Collections',          href: '/finance/collections',         icon: MessageCircle },
      { label: 'Payment reminders',    href: '/finance/payment-reminders',   icon: Bell },
      { label: 'PDC register',         href: '/finance/pdc',                 icon: CreditCard },
      { label: 'Tax engine',           href: '/finance/tax',                 icon: Calculator },
      { label: 'VAT returns',          href: '/finance/vat',                 icon: Receipt },
      { label: 'VAT by branch',        href: '/finance/vat-branch',          icon: MapPin },
      { label: 'Branch P&L',           href: '/finance/branch-pl',           icon: PieChart },
      { label: 'Security deposits',    href: '/finance/deposits',            icon: Wallet },
      { label: 'Accounts payable',     href: '/finance/payables',            icon: FileText },
      { label: 'Expense management',   href: '/finance/expenses',            icon: DollarSign },
      { label: 'Bank reconciliation',  href: '/finance/bank-reconciliation', icon: Banknote },
      { label: 'Budget vs actual',     href: '/finance/budgets',             icon: Target },
      { label: 'Chart of accounts',    href: '/finance/coa',                 icon: BookOpen },
      { label: 'Journal entries',      href: '/finance/journal-entries',     icon: BookText },
      { label: 'General ledger',       href: '/finance/general-ledger',      icon: BookOpen },
      { label: 'Fixed assets',         href: '/finance/fixed-assets',        icon: Building2 },
      { label: 'Income statement',     href: '/finance/management-accounts', icon: TrendingUp },
      { label: 'Revenue analysis',     href: '/finance/revenue-analysis',    icon: BarChart3 },
      { label: 'Balance sheet',        href: '/finance/balance-sheet',       icon: Scale },
      { label: 'Corporate tax (UAE)',  href: '/finance/corporate-tax',       icon: Building2 },
      { label: 'Budget approvals',     href: '/finance/budget-approvals',    icon: CheckCircle2 },
      { label: 'Period locking',       href: '/finance/period-locks',        icon: Lock },
      { label: 'Audit log',            href: '/finance/audit-log',           icon: FileSearch },
      { label: 'Anomaly detection',    href: '/finance/anomalies',           icon: AlertTriangle },
    ],
  },
  {
    id: 'admin',
    category: 'admin',
    label: 'Admin',
    href: '/admin',
    icon: Settings,
    subPages: [
      // ── Platform Administration (Super Admin Only) ──
      { label: 'Tenants',                 href: '/admin/tenants',               icon: Building2,      group: 'Platform (Super Admin)', superOnly: true },
      { label: 'Module policies',         href: '/admin/module-policies',       icon: Sliders,        group: 'Platform (Super Admin)', superOnly: true },
      { label: 'System health',           href: '/admin/health',                icon: Activity,       group: 'Platform (Super Admin)', superOnly: true },
      { label: 'Platform settings',       href: '/admin/settings',              icon: Settings,       group: 'Platform (Super Admin)', superOnly: true },
      { label: 'Attachment types',        href: '/admin/attachment-types',      icon: Paperclip,      group: 'Platform (Super Admin)', superOnly: true },
      { label: 'Exchange partners',       href: '/admin/exchange-partners',     icon: ArrowLeftRight, group: 'Platform (Super Admin)', superOnly: true },
      { label: 'Platform billing (SaaS)', href: '/admin/billing',               icon: CreditCard,      group: 'Platform (Super Admin)', superOnly: true },

      // ── Organization & Masters (Tenant Admin) ──
      { label: 'Overview',                href: '/admin',                       icon: LayoutDashboard, group: 'Organization & Masters' },
      { label: 'Company profile',         href: '/admin/company-profile',       icon: Building2,       group: 'Organization & Masters', navKey: 'company-profile' },
      { label: 'Region, Department & Section', href: '/admin/hierarchy',       icon: FolderTree,      group: 'Organization & Masters', navKey: 'hierarchy' },
      { label: 'Departments',             href: '/admin/departments',           icon: FolderTree,      group: 'Organization & Masters', navKey: 'departments' },
      { label: 'Branches & regions',      href: '/admin/branches',              icon: Building2,       group: 'Organization & Masters', navKey: 'branches' },
      { label: 'NUI Reason Master',       href: '/admin/nui-reasons',           icon: BookOpen,        group: 'Organization & Masters', navKey: 'nui-reasons' },

      // ── Identity & Access (Tenant Admin) ──
      { label: 'Users',                   href: '/admin/users',                 icon: Users,           group: 'Identity & Access' },
      { label: 'Roles & permissions',     href: '/admin/roles',                 icon: Shield,          group: 'Identity & Access' },
      { label: 'Audit log',               href: '/admin/audit-logs',            icon: FileSearch,      group: 'Identity & Access', navKey: 'audit-logs' },

      // ── Operations & Workflows (Hidden from Tenant Admin by default; Super Admin grants via Admin Access) ──
      { label: 'Workflow management',     href: '/admin/workflows',             icon: Workflow,        group: 'Operations & Workflows', navKey: 'workflows', defaultHiddenForTenantAdmin: true },

      // ── Communications & Alerts (Hidden from Tenant Admin by default; Super Admin grants via Admin Access) ──
      { label: 'Notifications (Email/SMS)', href: '/admin/settings/notifications', icon: Bell,         group: 'Communications & Alerts', navKey: 'notifications', defaultHiddenForTenantAdmin: true },
      { label: 'Email templates',         href: '/admin/email-templates',       icon: Mail,            group: 'Communications & Alerts', navKey: 'email-templates', defaultHiddenForTenantAdmin: true },

      // ── Subscription & Integrations (Hidden from Tenant Admin by default; Super Admin grants via Admin Access) ──
      { label: 'Subscription & plan',     href: '/admin/subscription',          icon: CreditCard,      group: 'Subscription & Integrations', navKey: 'billing' },
      { label: 'Integrations',            href: '/admin/settings/integrations', icon: Sliders,         group: 'Subscription & Integrations', navKey: 'integrations', defaultHiddenForTenantAdmin: true },
    ],
  },
];

/** Look up a module by id. */
export function getModule(id: string | null | undefined): ModuleDef | undefined {
  return id ? MODULES.find(m => m.id === id) : undefined;
}

/** Get all modules belonging to a specific category */
export function getModulesByCategory(category: NavCategory): ModuleDef[] {
  return MODULES.filter(m => m.category === category);
}

/**
 * Match a pathname to the module that owns it. Picks the LONGEST href
 * prefix match so e.g. /logistics/marketplace resolves to `logistics`,
 * not the platform root. Returns null for unknown / non-module routes.
 */
export function moduleFromPathname(pathname: string | null | undefined): ModuleDef | null {
  if (!pathname) return null;
  let best: ModuleDef | null = null;
  for (const m of MODULES) {
    if (pathname === m.href || pathname.startsWith(m.href + '/')) {
      if (!best || m.href.length > best.href.length) best = m;
    }
  }
  return best;
}

/**
 * Match a pathname to the specific sub-page within its module (if any).
 * Returns the sub-page label + href so the tab system can pin a friendly name.
 * Falls back to the module-level label when no sub-page matches.
 */
export function resolveRoute(pathname: string): { moduleId: string; label: string; href: string; icon: LucideIcon } | null {
  const mod = moduleFromPathname(pathname);
  if (!mod) return null;
  for (const s of mod.subPages ?? []) { const child = s.children?.find(c => c.href === pathname); if (child) return { moduleId: mod.id, label: child.label, href: child.href, icon: child.icon ?? s.icon ?? mod.icon }; }
  const sub = mod.subPages?.find(s => s.href === pathname);
  if (sub) return { moduleId: mod.id, label: sub.label, href: sub.href, icon: sub.icon ?? mod.icon };
  return { moduleId: mod.id, label: mod.label, href: mod.href, icon: mod.icon };
}
