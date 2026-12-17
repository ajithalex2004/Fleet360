# Fleet360 Field Service Management — 10-minute deck outline

**Title:** Fleet360 Field Service — From Request to Resolution
**Length:** 14 slides · 10 minutes (about 40–50 seconds a slide)
**Audience:** executives and operations leaders (live talk, with a demo after)
**Story:** Act I Concept → Act II Workflows → Act III Real-world use cases → Act IV Advanced insights
**Deck file:** `Fleet360-FSM-Presentation.pptx` (built by `tools/build.js`)

Every feature named here was checked in the code (`src/lib/service-tickets/*`, `src/app/technician-app`,
`src/app/customer-portal`, `src/app/api/service-tickets/*`, `src/lib/agents/*`).
Example figures (names, AED amounts, times) are marked "example" on the slides.

---

## Act I — The Concept (≈ 2:00)

### Slide 1 — Title · 0:30
- **Message:** One platform takes a service job from the customer's request to a signed, billed visit.
- **Speaker points:** Fleet360 already runs vehicles; FSM adds technicians, customers and AI on the same data.
  Three apps: Operations Console, Technician App, Customer Portal. Four chapters today.
- **Visual:** Dark title slide. Three app "chips" orbiting a central FSM hub, with an "AI" badge.
- **Animation:** Title fades in; hub zooms in; the three app chips float in one after another; the agenda appears.

### Slide 2 — The problem: four tools, no shared picture · 0:45
- **Message:** Field service breaks when the GPS, the complaint, the job sheet and the invoice live in different tools.
- **Speaker points:** GPS tracker (knows where the van is, not the job) · WhatsApp/calls (no contract context) ·
  paper/spreadsheets (manual assignment, lost spares) · separate ERP (late, leaky billing).
  Fleet360 puts all of it on one multi-tenant database: fleet + crew, sites & assets, van stock, AMCs & VAT billing.
- **Visual:** Split slide. Left: four red "silo" cards. Right: one gold "shared data core" with four green cards.
- **Animation:** Silos drop in → (click) an arrow sweeps across → the unified core zooms in → the outcome line fades in.

### Slide 3 — Three apps, one live engine · 0:45
- **Message:** Each user gets their own app; every tap syncs to the others in real time.
- **Speaker points:** Customer Portal (white-label web/PWA/APK, scoped catalogue, live tracking, CSAT, PDF reports) ·
  Operations Console (16 FSM screens: dispatch, zones, routes, AMCs, SLA, KPIs) ·
  Technician App (offline, EN/AR/UR, 250 m geofence check-in, QR, van stock, e-signature).
- **Visual:** Three columns with real screenshots: Customer Portal phone (branding-studio live preview), Operations Console FSM module menu, Technician App job list.
  A "real-time sync" band runs underneath (Email · WhatsApp · SMS alerts).
- **Animation:** Columns rise in left-to-right; the sync band wipes in last.

## Act II — Core Workflows (≈ 4:15)

### Slide 4 — The job lifecycle at a glance · 0:30
- **Message:** Six stages, with AI helping at each one.
- **Speaker points:** Intake → Assign → Route → Execute → Close & Bill → Learn. The next five slides follow this line.
- **Visual:** Horizontal 6-step track. Under each step, the AI agent or engine that helps (WhatsApp AI, Smart Assign,
  VRPTW optimiser, offline sync, entitlements & SLA, executive analytics).
- **Animation:** The track wipes left-to-right; each step pops in; the AI badges drop in under them.

### Slide 5 — Step 1 · Intake: every channel becomes a clean ticket · 0:50
- **Message:** Requests arrive from five channels and leave as one structured, prioritised ticket.
- **Speaker points:** White-label Customer Portal (site, contacts, assets auto-filled; only contracted services shown) ·
  WhatsApp AI Intake Agent (regex first, Gemini Flash second, under 300 ms, auto-reply with ticket ID + SLA) ·
  IoT/BMS alarms and email-to-ticket · AI auto-classification (tags, priority, department, ID like FSM-SRQ-YYMM-001, SLA clock starts) ·
  Branding studio: logo + colours once → web, PWA and 1-click Android APK.
- **Visual:** WhatsApp chat bubble turning into a ticket card + real screenshot of the White-Label Branding & APK studio.
- **Animation:** Channel icons fly in; (click) the WhatsApp bubble morphs (fade-out / zoom-in) into the ticket card.

### Slide 6 — Step 2 · Workforce: zones, skills and teams · 0:45
- **Message:** Dispatch is only as good as the picture of who can do what, and where.
- **Speaker points:** Service Zones drawn on Google Maps as a Circle (centre + radius) or a Polygon (point-in-polygon) ·
  12 trade skills L1–L4; 6 are regulated — expiring certs alert at 30 days, expired certs block dispatch ·
  Teams, shifts, leave, daily job caps, cost/bill rates · 6 FSM roles scoped to zones and teams.
- **Visual:** Real screenshot of Technicians, Teams & Zones (Google Maps zone coverage) + circle vs polygon icons; a certificate "blocked" badge.
- **Animation:** The map fades in; circle and polygon overlays zoom in; the skill/role chips appear in sequence.

### Slide 7 — Step 3 · Smart AI Dispatch · 0:55
- **Message:** Every technician is scored out of 100 in milliseconds, and Gemini explains the pick.
- **Speaker points:** Skills & certificates 35 · Availability & shift 25 · Department & zone 20 · Distance 20 ·
  Workload +4 / −6 / −15. Expired regulated certs are never eligible.
  "Ask Gemini" (fsm-smart-assign) gives a plain-English reason + a dispatch tip, using only eligible technicians.
  1-Click Smart Schedule puts the winner in the earliest free slot on the Gantt board.
- **Visual:** Stacked 100-point bar; ranking of three example technicians; Gemini quote; real screenshots of the dispatch form's "Ranked Best-Fit" list and the Gantt board.
- **Animation:** Score segments wipe in; (click) ranking bars grow and the winner highlights; Gemini quote floats in.

### Slide 8 — Step 4 · Route and execute in the field · 0:55
- **Message:** The optimiser plans the day; the technician app runs the visit, even offline.
- **Speaker points:** VRPTW route optimiser: skills, zones, shifts and arrival windows; 2-opt improvement; distance / time / balanced modes; one click publishes to technicians ·
  Technician app: En route (live GPS + ETA) → 250 m geofence check-in → QR asset scan + checklists → van-stock parts →
  before/after photos + dual e-signature → instant PDF Field Service Report. Offline queue in IndexedDB; EN / AR / UR.
- **Visual:** Route Optimizer screenshot (left) + Technician App job screen in Arabic (right) with the 6 visit steps between them.
- **Animation:** The route line draws (wipe); the visit steps tick in one by one; an "offline" badge pulses (zoom).

### Slide 9 — Step 5 · SLA, contracts and billing · 0:50
- **Message:** No missed SLAs, no billing disputes, no leaked revenue.
- **Speaker points:** 3-milestone SLA clock: Response → On-site (stamped by geofence) → Resolution; business hours and UAE holidays; pause with a reason ·
  Entitlement resolver: AMC covered / warranty / chargeable ·
  Job cost ledger: labour + van-stock parts → margin → 5% UAE VAT invoice, Peppol PINT-AE ready.
- **Visual:** SLA timeline with three milestones; three entitlement chips; a small invoice card (example amounts).
- **Animation:** The SLA bar fills milestone by milestone; (click) entitlement decision lands; invoice lines appear and total zooms.

## Act III — Real-World Use Cases (≈ 1:45)

### Slide 10 — Use case 1 · Hospital chiller fault, fixed in 1 h 43 m · 0:55
- **Message:** A hospital FM contract runs end to end without a phone call or a paper form.
- **Speaker points (example timeline):** 08:02 branded app request → 08:05 polygon zone + AI pick (L3 HVAC, 2.8 km) →
  08:38 geofence check-in, offline in the basement, pump from van stock, e-signature → 09:45 PDF report, AMC covered, 4-hour SLA met, 5★.
- **Visual:** Four-card clock timeline with a result strip (3 min to dispatch · SLA met · zero paper · white-label).
- **Animation:** Timeline line wipes; each time card drops in on cue; the result strip counts in.

### Slide 11 — Use case 2 · Where fleet and field service meet · 0:50
- **Message:** Only an FSM built on a fleet platform can rescue a broken-down vehicle and its passengers.
- **Speaker points:** Reactive: driver SOS / telematics fault → incident-triage agent → critical towing ticket → Context 360 drawer →
  towing dispatched (20–35 min ETA) → linked workshop job → towing-recovery engine swaps in a replacement vehicle and keeps the booking billed.
  Proactive: 5 telematics connectors (Teltonika, Ruptela, Wialon, Geotab, Samsara) → predictive & preventive maintenance agents → off-peak service jobs.
- **Visual:** Two lanes: "Reactive rescue" (4 steps) and "Proactive prevention" (3 steps).
- **Animation:** Reactive lane plays step by step; (click) proactive lane slides in underneath.

## Act IV — Advanced Insights (≈ 2:00)

### Slide 12 — The AI agents and copilots behind FSM · 0:50
- **Message:** Rules first, AI second — every AI call is governed.
- **Speaker points:** WhatsApp AI Intake Agent · AI Triage & Automation Engine · Smart Assign Copilot ·
  Route Optimisation (VRPTW) · Predictive & Preventive Maintenance agents · Ops Assistant & Incident Triage copilots.
  One aiGateway: Gemini Flash with automatic multi-provider fallback (then plain rules), tenant isolation (RLS), role check before each run, no made-up IDs, safety rules never bypassed, full audit and cost tracking.
- **Visual:** 2×3 agent grid, each with icon + role; the governance band underneath.
- **Animation:** Agents zoom in one by one; the governance band wipes in with check marks.

### Slide 13 — Executive insights: from dispatch to margin · 0:45
- **Message:** Every tap in the field becomes a live management number.
- **Speaker points:** First-time fix rate · 3-milestone SLA compliance · mean time to resolve · CSAT & NPS ·
  sliced by zone, team, customer, contract · job-level margin · one-click CSV/PDF reports.
- **Visual:** Executive Dashboard + CSAT Analytics screenshots (live demo tenant), four KPI tiles (illustrative targets).
- **Animation:** KPI tiles count in (zoom); screenshots fade in; insight callout floats in.

### Slide 14 — Close: one platform, built to scale · 0:35
- **Message:** Fleet core + Technician App + Customer Portal + governed AI = field service that runs itself.
- **Speaker points:** Recap the four chapters in one line each; invite questions and the live demo.
- **Visual:** Dark close slide mirroring slide 1, with four recap tiles and "Q&A · Live demo".
- **Animation:** Recap tiles appear in turn; the closing line fades in.

---

## Speaker notes

Speaker notes for every slide are written in plain, simple language inside the deck (Notes pane),
with `[Click]` cues where the next animation needs a click. They total about 1,380 words, roughly 10 minutes at a normal pace.

## Screenshots

All from production (tenant "XL AI Smart Mobility"), captured 2026-12-17 in `screenshots/`. Checked for personal data;
no customer emails or phone numbers appear. The demo tenant has only a few jobs, so live numbers are small.

## Rebuild

```
cd docs/fsm-presentation/tools
node build.js
powershell -File render.ps1        # PNG per slide into ../preview
```
