import { MaintenanceStatus } from '@/types/maintenance';

/**
 * Workflow State Machine - Client-safe utilities
 * Pure functions for status transitions and display - safe for client components
 */

// Define valid status transitions
// Kept in sync with the authoritative server-side map in workflowStateMachine.ts
// (this file is the client-safe subset — no event bus / side effects), except
// that it leaves out what a user cannot pick from a menu.
const STATUS_TRANSITIONS: Record<MaintenanceStatus, MaintenanceStatus[]> = {
    [MaintenanceStatus.SUBMITTED]: [
        MaintenanceStatus.REQUESTED,
        MaintenanceStatus.ACCEPTED,
        MaintenanceStatus.REJECTED
    ],
    [MaintenanceStatus.REQUESTED]: [
        MaintenanceStatus.ACCEPTED,
        MaintenanceStatus.REJECTED,
        MaintenanceStatus.RE_ASSIGN
    ],
    [MaintenanceStatus.ACCEPTED]: [MaintenanceStatus.UNDER_ESTIMATION],
    [MaintenanceStatus.RE_ASSIGN]: [MaintenanceStatus.REQUESTED],
    [MaintenanceStatus.REJECTED]: [], // Terminal state
    [MaintenanceStatus.UNDER_ESTIMATION]: [MaintenanceStatus.PENDING_ESTIMATION_APPROVAL],
    [MaintenanceStatus.PENDING_ESTIMATION_APPROVAL]: [
        MaintenanceStatus.ESTIMATION_APPROVED,
        MaintenanceStatus.UNDER_ESTIMATION // Back to estimation if rejected
    ],
    [MaintenanceStatus.ESTIMATION_APPROVED]: [
        MaintenanceStatus.PENDING_OPERATIONS_ACK,
        MaintenanceStatus.UNDER_MAINTENANCE // Skip ack if not required
    ],
    [MaintenanceStatus.PENDING_OPERATIONS_ACK]: [
        MaintenanceStatus.PENDING_MAINTENANCE_APPROVAL,
        MaintenanceStatus.UNDER_MAINTENANCE
    ],
    [MaintenanceStatus.PENDING_MAINTENANCE_APPROVAL]: [
        MaintenanceStatus.UNDER_MAINTENANCE,
        MaintenanceStatus.REJECTED_BY_MAINTENANCE
    ],
    [MaintenanceStatus.REJECTED_BY_MAINTENANCE]: [
        MaintenanceStatus.ACCEPTED // Retry path
    ],
    [MaintenanceStatus.UNDER_MAINTENANCE]: [MaintenanceStatus.REPAIR_COMPLETED],
    [MaintenanceStatus.REPAIR_COMPLETED]: [MaintenanceStatus.QUALITY_INSPECTION],
    [MaintenanceStatus.QUALITY_INSPECTION]: [
        // Ready For Service is set by recording a passed inspection on the
        // work order, never picked from a menu (lib/maintenance/quality-gate.ts).
        MaintenanceStatus.INSPECTION_FAILED    // QC failed — return to garage
    ],
    [MaintenanceStatus.INSPECTION_FAILED]: [
        MaintenanceStatus.UNDER_MAINTENANCE    // Garage re-opens the repair
    ],
    [MaintenanceStatus.READY_FOR_SERVICE]: [MaintenanceStatus.MAINTENANCE_COMPLETED],
    [MaintenanceStatus.MAINTENANCE_COMPLETED]: [
        MaintenanceStatus.COMPLETED,
        MaintenanceStatus.PENDING_INVOICE
    ],
    [MaintenanceStatus.COMPLETED]: [MaintenanceStatus.PENDING_INVOICE],
    [MaintenanceStatus.PENDING_INVOICE]: [MaintenanceStatus.INVOICE_SUBMITTED],
    [MaintenanceStatus.INVOICE_SUBMITTED]: [MaintenanceStatus.CLOSED],
    [MaintenanceStatus.CLOSED]: [], // Terminal state
};

/**
 * Get allowed next statuses for a given status
 */
export function getNextStatuses(currentStatus: MaintenanceStatus): MaintenanceStatus[] {
    return STATUS_TRANSITIONS[currentStatus] || [];
}

/**
 * Check if a status is terminal (no further transitions)
 */
export function isTerminalStatus(status: MaintenanceStatus): boolean {
    const transitions = STATUS_TRANSITIONS[status];
    return !transitions || transitions.length === 0;
}

/**
 * Get status display color
 */
export function getStatusColor(status: MaintenanceStatus): string {
    switch (status) {
        case MaintenanceStatus.REQUESTED:
            return 'bg-blue-100 text-blue-700 border-blue-300';
        case MaintenanceStatus.ACCEPTED:
            return 'bg-green-100 text-green-700 border-green-300';
        case MaintenanceStatus.REJECTED:
            return 'bg-red-100 text-red-700 border-red-300';
        case MaintenanceStatus.UNDER_ESTIMATION:
            return 'bg-purple-100 text-purple-700 border-purple-300';
        case MaintenanceStatus.PENDING_ESTIMATION_APPROVAL:
            return 'bg-yellow-100 text-yellow-700 border-yellow-300';
        case MaintenanceStatus.ESTIMATION_APPROVED:
            return 'bg-green-100 text-green-700 border-green-300';
        case MaintenanceStatus.PENDING_OPERATIONS_ACK:
            return 'bg-orange-100 text-orange-700 border-orange-300';
        case MaintenanceStatus.PENDING_MAINTENANCE_APPROVAL:
            return 'bg-yellow-100 text-yellow-700 border-yellow-300';
        case MaintenanceStatus.UNDER_MAINTENANCE:
            return 'bg-indigo-100 text-indigo-700 border-indigo-300';
        case MaintenanceStatus.REJECTED_BY_MAINTENANCE:
            return 'bg-red-100 text-red-700 border-red-300';
        case MaintenanceStatus.REPAIR_COMPLETED:
            return 'bg-amber-100 text-amber-700 border-amber-300';
        case MaintenanceStatus.QUALITY_INSPECTION:
            return 'bg-purple-100 text-purple-700 border-purple-300';
        case MaintenanceStatus.INSPECTION_FAILED:
            return 'bg-red-100 text-red-700 border-red-300';
        case MaintenanceStatus.READY_FOR_SERVICE:
            return 'bg-teal-100 text-teal-700 border-teal-300';
        case MaintenanceStatus.MAINTENANCE_COMPLETED:
        case MaintenanceStatus.PENDING_INVOICE:
        case MaintenanceStatus.INVOICE_SUBMITTED:
            return 'bg-indigo-100 text-indigo-700 border-indigo-300';
        case MaintenanceStatus.COMPLETED:
            return 'bg-green-100 text-green-700 border-green-300';
        case MaintenanceStatus.CLOSED:
            return 'bg-gray-100 text-gray-700 border-gray-300';
        default:
            return 'bg-gray-100 text-gray-700 border-gray-300';
    }
}

/**
 * Validate if a status transition is allowed
 */
export function canTransitionTo(
    currentStatus: MaintenanceStatus,
    targetStatus: MaintenanceStatus
): boolean {
    const allowedStatuses = STATUS_TRANSITIONS[currentStatus] || [];
    return allowedStatuses.includes(targetStatus);
}
