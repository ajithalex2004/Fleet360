/**
 * Port & Drayage domain — public entry point.
 *
 * The logic lives in ./drayage/* (one module per area); this barrel re-exports
 * every public name so `import … from '@/lib/logistics/drayage-domain'` keeps working.
 * ./drayage/internal/* holds helpers shared between areas and is deliberately not re-exported.
 */
export * from './drayage/types';
export * from './drayage/status-rules';
export * from './drayage/locations';
export * from './drayage/shared';
export * from './drayage/automation-config';
export * from './drayage/workspace';
export * from './drayage/job-code';
export * from './drayage/job-codes';
export * from './drayage/jobs';
export * from './drayage/execution-telemetry';
export * from './drayage/l2-automation';
export * from './drayage/smart-optimizers';
export * from './drayage/coupled-dispatch';
export * from './drayage/merge-chain-rules';
export * from './drayage/pcs-edi';
export * from './drayage/allowances';
export * from './drayage/public-tracking';
export * from './drayage/customer-portal';
