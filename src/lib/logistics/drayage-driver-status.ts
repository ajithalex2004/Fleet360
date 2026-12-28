/**
 * The status line the driver sees at the top of a job in the Driver App
 * ("Container Picked & En Route to Warehouse", "Reached Location & Placed @ Ramp", ...).
 *
 * Shared by the Driver App and the dispatcher's Job Assignment page so both always show
 * the same wording. Pure and dependency-free: the Driver App is a static export bundled
 * into the APK, so this file must not import server code (Prisma, drayage-domain, ...).
 */

/** Start of the job references used from 1 Jan 2027, e.g. CNT-MRSK-27-10001 (see drayage/job-code.ts). */
export const DRAYAGE_CNT_CODE_PREFIX = "CNT-";

/**
 * Is this the code of an L2? DRY-L2-4939 or CNT-MRSK-27-10001-L2. In a CNT code only the ending counts:
 * CNT-L2X-27-10001 is an L1 of a customer whose Account Code starts with L2.
 */
export function isDrayageL2Code(jobCode: unknown): boolean {
  const code = String(jobCode ?? "").trim().toUpperCase();
  return code.startsWith(DRAYAGE_CNT_CODE_PREFIX)
    ? code.endsWith("-L2")
    : code.includes("-L2");
}

export type DrayageDriverStatusTone =
  | "amber"
  | "orange"
  | "blue"
  | "sky"
  | "cyan"
  | "purple"
  | "violet"
  | "indigo"
  | "emerald"
  | "teal"
  | "slate";

export interface DrayageDriverStatusJob {
  status?: string | null;
  jobPhase?: string | null;
  jobCode?: string | null;
  shipmentType?: string | null;
  placementLocation?: string | null;
  remainCoupled?: boolean | null;
  trailerDetached?: boolean | null;
}

export interface DrayageDriverStatus {
  tone: DrayageDriverStatusTone;
  label: string;
}

const COUPLED_PLACEMENT_STATUSES = new Set([
  "PLACED_AT_RAMP",
  "PLACED_AT_YARD",
  "REASSIGN_PLACED_AT_RAMP",
  "REASSIGN_PLACED_AT_YARD",
]);
const COUPLED_MOVEMENT_STATUSES = new Set([
  "UNLOAD_LOAD_COMPLETE",
  "SHUNTING_TO_YARD",
  "SHUNTING_TO_RAMP",
]);

/** Statuses where the driver's leg is finished, so the Driver App moves the job to History. */
export const DRAYAGE_DRIVER_HISTORY_STATUSES: ReadonlySet<string> = new Set([
  "COMPLETED",
  "EMPTY_DEPOSITED",
  "STREET_TURNED",
  "TRAILER_DETACHED",
  "CONTAINER_DETACHED",
  "REASSIGN_TRAILER_DETACHED",
  "READY_FOR_PICKUP",
  "CONTAINER_DROPPED",
  "FCL_REASSIGN",
  "MT_REASSIGN",
  "MT_REASSIGN TO YARD",
  "FCL_REASSIGN TO YARD",
  "FCL_REASSIGN TO RAMP",
  "MT_REASSIGN TO RAMP",
  "MT_REASSIGN_TO_YARD",
  "FCL_REASSIGN_TO_YARD",
  "FCL_REASSIGN_TO_RAMP",
  "MT_REASSIGN_TO_RAMP",
]);

/** Is the job's own truck still coupled to the container (Remain Coupled)? */
export function isDrayageDriverJobCoupled(
  job: DrayageDriverStatusJob | null | undefined,
): boolean {
  if (!job) return false;
  const s = (job.status || "").toUpperCase();
  if (COUPLED_MOVEMENT_STATUSES.has(s)) return true;
  return (
    Boolean(job.remainCoupled) &&
    !job.trailerDetached &&
    COUPLED_PLACEMENT_STATUSES.has(s)
  );
}

/** Status shown to the driver (texts from the L1 → L2 Workflow with Remain Coupled). */
export function getDrayageDriverStatus(
  job: DrayageDriverStatusJob,
): DrayageDriverStatus {
  const s = (job.status || "ASSIGNED").toUpperCase();
  const isL2 =
    job.jobPhase === "L2" ||
    isDrayageL2Code(job.jobCode);
  const isExport = job.shipmentType === "EXPORT";
  const coupled = isDrayageDriverJobCoupled(job);
  const origin = (job.placementLocation || "").toUpperCase();
  const coupledWorkLabel = isExport
    ? "Coupled, Loading in Progress"
    : "Coupled, Unloading in Progress";

  if (s.includes("REASSIGN")) {
    // MT_Reassign to Yard, FCL_Reassign to Ramp, ... (after a detach, the driver's leg is done)
    const prefix = s.startsWith("MT") ? "MT" : "FCL";
    const dir = s.includes("YARD")
      ? " to Yard"
      : s.includes("RAMP")
        ? " to Ramp"
        : "";
    if (
      s !== "REASSIGN_PLACED_AT_RAMP" &&
      s !== "REASSIGN_PLACED_AT_YARD" &&
      s !== "REASSIGN_TRAILER_DETACHED"
    ) {
      return { tone: "emerald", label: `${prefix} Reassign${dir}` };
    }
  }

  switch (s) {
    case "ASSIGNED":
    case "PENDING":
      return { tone: "amber", label: "Assigned" };
    case "RE-ASSIGNED":
      return { tone: "orange", label: "Re-assigned" };
    case "ACCEPTED":
      return { tone: "blue", label: "Accepted & Moving to Container Location" };
    case "AWAITING_CONTAINER":
      return { tone: "sky", label: "Reached Terminal & Waiting for Container" };
    case "CONTAINER_PICKED":
    case "LOADED":
      return {
        tone: "cyan",
        label: isL2 ? "Container Picked (L2)" : "Container Picked",
      };
    case "TRAILER_ATTACHED":
      if (isL2) return { tone: "cyan", label: "Container Picked (L2)" };
      return {
        tone: "cyan",
        label:
          origin === "YARD"
            ? "Trailer Attached & Moving to Ramp"
            : "Trailer attached & Moving to Yard",
      };
    case "UNDER_INSPECTION":
      return {
        tone: "purple",
        label: isL2 ? "Under Inspection" : "Waiting for Inspection",
      };
    case "AWAITING_TOKEN":
      return { tone: "amber", label: "Waiting for Port Token" };
    case "AWAITING_POD":
      return { tone: "violet", label: "Awaiting POD" };
    case "EN_ROUTE_WAREHOUSE":
      return {
        tone: "indigo",
        label: "Container Picked & En Route to Warehouse",
      };
    case "EN_ROUTE_TERMINAL":
      return { tone: "indigo", label: "En Route to Terminal" };
    case "IN_TRANSIT":
      return {
        tone: "indigo",
        label: isL2
          ? "En Route to Terminal"
          : "Container Picked & En Route to Warehouse",
      };
    case "ARRIVED_AT_PORT":
    case "AT_PORT":
    case "EMPTY_AT_PORT":
      return { tone: "amber", label: "At Port Terminal" };
    case "PLACED_AT_RAMP":
      return coupled
        ? { tone: "teal", label: coupledWorkLabel }
        : { tone: "emerald", label: "Reached Location & Placed @ Ramp" };
    case "PLACED_AT_YARD":
      return coupled
        ? { tone: "teal", label: "Coupled at Yard" }
        : { tone: "amber", label: "Reached Customer Loc, Placed @ Yard" };
    case "REASSIGN_PLACED_AT_RAMP":
      return coupled
        ? { tone: "teal", label: coupledWorkLabel }
        : { tone: "emerald", label: "Placed @ Ramp (shunted)" };
    case "REASSIGN_PLACED_AT_YARD":
      return coupled
        ? { tone: "teal", label: "Coupled at Yard, Awaiting Return" }
        : { tone: "amber", label: "Placed @ Yard (shunted)" };
    case "UNLOAD_LOAD_COMPLETE":
      return {
        tone: "teal",
        label: isExport
          ? "Loading Completed, Awaiting Return"
          : "Unloading Completed, Awaiting Return",
      };
    case "SHUNTING_TO_YARD":
      return { tone: "amber", label: "Shunting to Yard" };
    case "SHUNTING_TO_RAMP":
      return { tone: "emerald", label: "Shunting to Ramp" };
    case "TRAILER_DETACHED":
    case "CONTAINER_DETACHED":
      if (origin === "YARD")
        return { tone: "emerald", label: "Trailer Detached @ Yard" };
      return {
        tone: "emerald",
        label: isExport
          ? "Trailer Detached, Loading in Progress"
          : "Trailer Detached, Unloading in Progress",
      };
    case "REASSIGN_TRAILER_DETACHED":
      return { tone: "emerald", label: "Detached at Ramp" };
    case "READY_FOR_PICKUP":
      return { tone: "emerald", label: "Ready for Pickup" };
    case "CONTAINER_DROPPED":
    case "COMPLETED":
    case "EMPTY_DEPOSITED":
      return { tone: "emerald", label: "Job Completed" };
    default:
      return { tone: "slate", label: s.replace(/_/g, " ") };
  }
}

/**
 * Status chip wording for the dispatcher's Job Assignment grid: the Driver App wording, except where the
 * driver's view hides something the dispatcher needs. A driver only sees jobs already assigned to them,
 * so the Driver App calls PENDING "Assigned"; for dispatch it is a job with no vehicle yet.
 */
export function getDrayageDispatcherStatus(
  job: DrayageDriverStatusJob,
): DrayageDriverStatus {
  const s = (job.status || "").trim().toUpperCase();
  if (s === "PENDING") return { tone: "amber", label: "Pending Assignment" };
  return getDrayageDriverStatus(job);
}

/**
 * Status shown to people for a stored status code. The code UNLOAD_LOAD_COMPLETE stays in the database; it is
 * shown as UNLOADING COMPLETED (import) or LOADING COMPLETED (export). Every other status is returned as is.
 */
export function formatDrayageStatusLabel(status: string | null | undefined, shipmentType?: string | null): string {
  const raw = String(status ?? '');
  if (raw.trim().toUpperCase() === 'UNLOAD_LOAD_COMPLETE') {
    return String(shipmentType || '').toUpperCase() === 'EXPORT' ? 'LOADING COMPLETED' : 'UNLOADING COMPLETED';
  }
  return raw;
}
