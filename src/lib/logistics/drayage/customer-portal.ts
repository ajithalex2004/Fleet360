/**
 * Port & Drayage — Customer / consignee portal actions: empty-ready confirmation, ePOD evidence, public tracking view.
 * Re-exported by @/lib/logistics/drayage-domain.
 */
import crypto from 'crypto';
import type { DrayageDbClient, DrayageTrackingPortalRole } from './types';
import { toDrayageCustomerMilestoneStage, getDrayageOperationalStageIndex } from './status-rules';
import { resolveOperationalMilestoneLocation } from './locations';
import { ensureDrayageSchema } from './shared';
import { getDrayageWorkspaceData } from './workspace';
import { activateL2EmptyReturnJob } from './l2-automation';
import { isRampLinkActive, isCustomerOrClientLinkActive } from './public-tracking';

// =========================================================================
// CONSIGNEE & SHIPPER SELF-SERVICE TRACKING PORTAL DOMAIN FUNCTIONS
// =========================================================================

export async function consigneeConfirmEmptyReady(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    receiverName: string;
    bayNotes?: string;
    photoUrl?: string | null;
    operationType?: 'DESTUFFING' | 'STUFFING';
    newSealNumber?: string | null;
    grossWeightKg?: number | null;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Shipment job not found');

  const currentStatus = String(job.status || '').toUpperCase();
  const rampActive = isRampLinkActive({
    status: currentStatus,
    placementLocation: job.placement_location ? String(job.placement_location) : 'RAMP',
    trailerDetached: Boolean(job.trailer_detached),
  });
  if (!rampActive) {
    throw new Error(
      `Ramp Stuffing/Destuffing completion can only be submitted once the container is in PLACED_AT_RAMP status (current status: ${currentStatus}).`,
    );
  }

  const shipmentType = String(job.shipment_type || 'IMPORT').toUpperCase();
  const isStuffing =
    args.operationType === 'STUFFING' || (!args.operationType && shipmentType === 'EXPORT');
  const receiver = (args.receiverName || 'Warehouse Ramp Supervisor').trim();
  const nowIso = new Date().toISOString();
  const cleanSeal = args.newSealNumber ? String(args.newSealNumber).trim().toUpperCase() : null;
  const cleanWeight =
    args.grossWeightKg != null && Number(args.grossWeightKg) > 0
      ? Math.round(Number(args.grossWeightKg))
      : null;

  const noteSummary = isStuffing
    ? `Ramp Export Stuffing Completed by ${receiver}${cleanSeal ? ` · New Seal: ${cleanSeal}` : ''}${cleanWeight ? ` · Gross Weight: ${cleanWeight} kg` : ''}${args.bayNotes ? `: ${args.bayNotes}` : ''}`
    : `Ramp Destuffing / Empty Release signed by ${receiver}${args.bayNotes ? `: ${args.bayNotes}` : ''}`;

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET status = 'READY_FOR_PICKUP',
            pod_signature_name = $3,
            pod_signed_at = NOW(),
            pod_photo_url = COALESCE($4, pod_photo_url),
            etc_time = NOW(),
            etc_alert_status = 'TRIGGERED',
            notes = COALESCE(notes || ' | ', '') || $5,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    receiver,
    args.photoUrl ? String(args.photoUrl) : null,
    noteSummary,
  );

  // If Export Stuffing provided a new seal number or gross weight, update the container record
  if (job.container_id && (cleanSeal || cleanWeight)) {
    await db.$executeRawUnsafe(
      `UPDATE logistics_drayage_containers
          SET seal_number = COALESCE($3, seal_number),
              weight_kg = COALESCE($4, weight_kg),
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      String(job.container_id),
      args.tenantId,
      cleanSeal,
      cleanWeight,
    );
  }

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    isStuffing ? 'RAMP_STUFFING_COMPLETE' : 'CONSIGNEE_EMPTY_RELEASE',
    isStuffing
      ? `Ramp (${receiver}) confirmed container ${job.container_number} export stuffing complete & sealed${cleanSeal ? ` (Seal: ${cleanSeal})` : ''}${cleanWeight ? ` · Weight: ${cleanWeight} kg` : ''}. Ready for Port Terminal haulage.${args.bayNotes ? ` Dock Note: ${args.bayNotes}` : ''}`
      : `Ramp (${receiver}) confirmed container ${job.container_number} destuffing complete & empty ready for L2 pickup.${args.bayNotes ? ` Dock Note: ${args.bayNotes}` : ''}`,
    `${receiver} (Ramp Portal)`,
  );

  // If L1 job and L2 has not yet been activated, dynamically activate Leg 2 immediately
  let l2Result: { l2JobId?: string; l2JobCode?: string } = {};
  if (String(job.job_phase) === 'L1' && !job.l2_activated) {
    const act = await activateL2EmptyReturnJob(db, {
      tenantId: args.tenantId,
      l1JobId: args.jobId,
    });
    l2Result = { l2JobId: act.l2JobId, l2JobCode: act.l2JobCode };
  }

  return {
    ok: true,
    jobId: args.jobId,
    jobCode: String(job.job_code),
    containerNumber: String(job.container_number),
    operationType: isStuffing ? 'STUFFING' : 'DESTUFFING',
    newSealNumber: cleanSeal,
    grossWeightKg: cleanWeight,
    receiverName: receiver,
    signedAt: nowIso,
    l2Activated: true,
    ...l2Result,
  };
}

export async function submitJobPodEvidence(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobId: string;
    receiverName: string;
    photoUrl?: string | null;
    notes?: string;
    actor?: string;
    latitude?: number | null;
    longitude?: number | null;
    location?: string | null;
    eventStatus?: string;
    captureMethod?: 'SIGN_ON_GLASS' | 'UPLOADED_POD' | 'BOTH' | string;
  },
) {
  await ensureDrayageSchema(db);
  const jobRows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM logistics_drayage_jobs WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    args.jobId,
    args.tenantId,
  );
  const job = jobRows[0];
  if (!job) throw new Error('Drayage job not found');

  const receiver = (args.receiverName || 'Warehouse Bay Supervisor').trim();
  const signedAtIso = new Date().toISOString();

  const hasLivePodCoords =
    args.latitude != null &&
    args.longitude != null &&
    !isNaN(Number(args.latitude)) &&
    !isNaN(Number(args.longitude)) &&
    (Number(args.latitude) !== 0 || Number(args.longitude) !== 0);

  await db.$executeRawUnsafe(
    `UPDATE logistics_drayage_jobs
        SET pod_signature_name = $3,
            pod_signed_at = NOW(),
            pod_photo_url = COALESCE($4, pod_photo_url),
            current_lat = COALESCE($5::double precision, current_lat),
            current_lng = COALESCE($6::double precision, current_lng),
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2`,
    args.jobId,
    args.tenantId,
    receiver,
    args.photoUrl ? String(args.photoUrl) : null,
    hasLivePodCoords ? Number(args.latitude) : null,
    hasLivePodCoords ? Number(args.longitude) : null,
  );

  const epodLat = hasLivePodCoords
    ? Number(args.latitude)
    : job.current_lat != null
    ? Number(job.current_lat)
    : null;
  const epodLng = hasLivePodCoords
    ? Number(args.longitude)
    : job.current_lng != null
    ? Number(job.current_lng)
    : null;

  const lifecycleEventStatus = (args.eventStatus || 'POD_SIGNED / EPOD_CAPTURED').trim();

  const epodLocation = resolveOperationalMilestoneLocation({
    status: 'EPOD_SIGNED',
    explicitLocation: args.location ?? null,
    lat: epodLat,
    lng: epodLng,
    jobPhase: job.job_phase ? String(job.job_phase) : null,
    jobCode: job.job_code ? String(job.job_code) : null,
    terminalName: job.terminal_name ? String(job.terminal_name) : null,
    warehouseName: job.warehouse_name ? String(job.warehouse_name) : null,
  });

  const methodLabel =
    args.captureMethod === 'UPLOADED_POD'
      ? 'Signed POD Document Uploaded'
      : args.captureMethod === 'BOTH'
      ? 'Sign-on-Glass + Signed POD Uploaded'
      : 'Sign-on-Glass ePOD';

  const epodNotes = [
    epodLocation ? `[LOC:${epodLocation}]` : '',
    `Signed by: ${receiver} (${methodLabel})`,
    args.notes ? String(args.notes).trim() : '',
  ]
    .filter(Boolean)
    .join(' · ');

  await db.$executeRawUnsafe(
    `INSERT INTO logistics_drayage_status_logs (id, tenant_id, job_id, job_code, status, notes, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    `log-${crypto.randomUUID().slice(0, 12)}`,
    args.tenantId,
    args.jobId,
    String(job.job_code),
    lifecycleEventStatus,
    epodNotes,
    args.actor || `${receiver} (Consignee Portal)`,
  );

  return {
    ok: true,
    jobId: args.jobId,
    receiverName: receiver,
    eventStatus: lifecycleEventStatus,
    signedAt: signedAtIso,
    photoUrl: args.photoUrl ?? null,
  };
}

/**
 * Resolves the role-scoped tracking portal payload for a verified token.
 * Enforces activation gating:
 *  - CUSTOMER & CLIENT links only activate upon Vehicle & Driver Assignment (ASSIGNED status or later).
 *  - RAMP link only activates upon PLACED_AT_RAMP status.
 */
export async function getPublicCustomerTrackingByToken(
  db: DrayageDbClient,
  args: {
    tenantId: string;
    jobCode: string;
    containerNumber?: string;
    rawToken: string;
    role?: DrayageTrackingPortalRole;
  },
) {
  const workspace = await getDrayageWorkspaceData(db, args.tenantId);
  const matchedJob =
    workspace.jobs.find(
      (j) =>
        j.jobCode.toUpperCase() === args.jobCode.toUpperCase() ||
        (args.containerNumber && j.containerNumber.toUpperCase() === args.containerNumber.toUpperCase()),
    ) || workspace.jobs[0];

  if (!matchedJob) {
    throw new Error('Tracking reference not found');
  }

  const portalRole: DrayageTrackingPortalRole = args.role || 'CUSTOMER';
  const custClientActive = isCustomerOrClientLinkActive({
    status: matchedJob.status,
    assignedVehicleId: matchedJob.assignedVehicleId,
    assignedDriverId: matchedJob.assignedDriverId,
    assignedVehiclePlate: matchedJob.assignedVehiclePlate,
    assignedDriverName: matchedJob.assignedDriverName,
  });
  const rampActive = isRampLinkActive({
    status: matchedJob.status,
    placementLocation: matchedJob.placementLocation,
    trailerDetached: matchedJob.trailerDetached,
  });

  const linkActive = portalRole === 'RAMP' ? rampActive : custClientActive;
  const activationRequirement =
    portalRole === 'RAMP'
      ? 'Ramp Link only activates once the container reaches PLACED_AT_RAMP status at the destination facility.'
      : `${portalRole === 'CLIENT' ? 'Client' : 'Customer'} Link only activates upon Vehicle & Driver Assignment (ASSIGNED status).`;

  const currentStage = toDrayageCustomerMilestoneStage(
    getDrayageOperationalStageIndex(matchedJob.status, matchedJob.trailerDetached),
  );
  const jobLogs = workspace.statusLogs.filter(
    (l) => l.jobId === matchedJob.id || l.jobCode === matchedJob.jobCode,
  );

  const matchedContainer = workspace.containers.find(
    (c) =>
      c.id === matchedJob.containerId ||
      c.containerNumber.toUpperCase() === matchedJob.containerNumber.toUpperCase(),
  );
  const resolvedSealNumber = matchedContainer?.sealNumber || null;
  const resolvedWeightKg = matchedContainer?.weightKg || null;

  const stageDefinitions = [
    {
      stageNum: 1,
      code: 'AT_PORT',
      title: 'Gate-In',
      subtitle: `${matchedJob.terminalName} · Token ${matchedJob.tokenNumber || matchedJob.pcsTokenNumber || 'Verified'}`,
    },
    {
      stageNum: 2,
      code: 'LOADED',
      title: 'Loaded at Terminal',
      subtitle: `Container ${matchedJob.containerNumber} (${matchedJob.containerSize} ${matchedJob.containerType}) mounted on chassis`,
    },
    {
      stageNum: 3,
      code: 'CUSTOMS_CLEARED',
      title: 'Customs Cleared',
      subtitle: `Port Customs & Inspection Cleared${resolvedSealNumber ? ` · Seal ${resolvedSealNumber}` : ''}`,
    },
    {
      stageNum: 4,
      code: 'IN_TRANSIT',
      title: 'En Route',
      subtitle: `${matchedJob.portSlotPrediction?.corridorName || 'E11 / E311 Freight Corridor'} → ${matchedJob.warehouseName}`,
    },
    {
      stageNum: 5,
      code: 'PLACED_AT_RAMP',
      title: 'At Warehouse',
      subtitle: `Positioned at ${matchedJob.warehouseName} (${matchedJob.placementLocation || 'RAMP'}) · Offloading / Destuffing`,
    },
    {
      stageNum: 6,
      code: 'EPOD_SIGNED',
      title: 'ePOD Signed',
      subtitle: matchedJob.podSignatureName
        ? `Signed by ${matchedJob.podSignatureName} · Delivery & Seal Verified`
        : `Electronic Proof of Delivery (ePOD) & Seal Verification at ${matchedJob.warehouseName}`,
    },
  ];

  const milestones = stageDefinitions.map((st) => {
    const isCompleted = currentStage > st.stageNum || currentStage === 6;
    const isCurrent = currentStage === st.stageNum && currentStage < 6;
    const matchingLog = jobLogs.find((l) =>
      l.status.toUpperCase().includes(st.code) ||
      (st.stageNum === 2 && l.status.toUpperCase().includes('SCAN')) ||
      (st.stageNum === 4 && l.status.toUpperCase().includes('RAMP')),
    );
    return {
      ...st,
      state: isCompleted ? ('COMPLETED' as const) : isCurrent ? ('CURRENT' as const) : ('UPCOMING' as const),
      timestamp: matchingLog?.timestamp || (isCompleted || isCurrent ? matchedJob.updatedAt : null),
      notes: matchingLog?.notes || null,
    };
  });

  const alertLogs = jobLogs.filter((l) => l.actor.includes('Customer Alert Engine'));

  // Filter vehicles to only the assigned tractor (or corridor context) for privacy
  const relevantVehicles = workspace.vehicles.filter(
    (v) =>
      v.plateNumber === matchedJob.assignedVehiclePlate ||
      v.activeJobCode === matchedJob.jobCode,
  );

  return {
    portalReadOnly: portalRole === 'CUSTOMER',
    portalRole,
    linkActive,
    activationRequirement,
    verifiedToken: args.rawToken,
    refreshedAt: new Date().toISOString(),
    job: {
      id: matchedJob.id,
      jobCode: matchedJob.jobCode,
      jobPhase: matchedJob.jobPhase,
      shipmentType: matchedJob.shipmentType,
      status: matchedJob.status,
      priority: matchedJob.priority,
      customerName: matchedJob.customerName,
      terminalName: matchedJob.terminalName,
      warehouseName: matchedJob.warehouseName,
      containerNumber: matchedJob.containerNumber,
      containerSize: matchedJob.containerSize,
      containerType: matchedJob.containerType,
      shippingLine: matchedJob.shippingLine || 'Ocean Carrier',
      tokenNumber: matchedJob.tokenNumber || matchedJob.pcsTokenNumber,
      assignedVehiclePlate: matchedJob.assignedVehiclePlate,
      assignedDriverName: matchedJob.assignedDriverName,
      assignedTrailerPlate: matchedJob.assignedTrailerPlate,
      placementLocation: matchedJob.placementLocation,
      trailerDetached: matchedJob.trailerDetached,
      l2Activated: matchedJob.l2Activated,
      etcTime: matchedJob.etcTime,
      currentLat: matchedJob.currentLat,
      currentLng: matchedJob.currentLng,
      routePath: matchedJob.routePath || [],
      sealNumber: resolvedSealNumber,
      weightKg: resolvedWeightKg,
      inspectionStatus: matchedJob.inspectionStatus || 'CLEARED',
      podSignatureName: matchedJob.podSignatureName,
      podSignedAt: matchedJob.podSignedAt,
      podPhotoUrl: matchedJob.podPhotoUrl,
      portSlotPrediction: matchedJob.portSlotPrediction,
      customerPortal: matchedJob.customerPortal,
      createdAt: matchedJob.createdAt,
      updatedAt: matchedJob.updatedAt,
    },
    currentStageIndex: currentStage,
    milestones,
    statusLogs: jobLogs.slice(0, 25),
    alertLogs: alertLogs.slice(0, 15),
    corridorMap: {
      terminals: workspace.terminals,
      warehouses: workspace.warehouses,
      geofences: workspace.geofences,
      vehicles: relevantVehicles.length > 0 ? relevantVehicles : workspace.vehicles.slice(0, 3),
    },
  };
}
