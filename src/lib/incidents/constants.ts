/** All statuses that represent an active / unresolved incident across Fleet & Bus Ops */
export const ACTIVE_INCIDENT_STATUSES = [
  'REPORTED',
  'OPEN',
  'UNDER_INVESTIGATION',
  'INVESTIGATING',
  'IN_PROGRESS',
  'ESCALATED',
] as const;
