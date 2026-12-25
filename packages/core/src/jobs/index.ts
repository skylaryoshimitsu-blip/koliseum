/** Background jobs. Web-standard APIs only; safe to run on edge runtimes. */

export { syncProject, shouldDetail } from "./sync-project.ts";
export type { ProviderAdapter } from "./sync-project.ts";
export type { SyncProjectInput, SyncProjectResult } from "./sync-project.ts";

export { checkRuns, RUN_STALE_AFTER_MINUTES } from "./check-runs.ts";
export type { CheckRunsInput } from "./check-runs.ts";

export { computeHealth, decide as decideHealth } from "./compute-health.ts";
export type { ComputeHealthInput, ComputeHealthResult } from "./compute-health.ts";

export { refreshHealth } from "./refresh-health.ts";

export { runAutomations, runRequested, onProbation } from "./automations/run-automations.ts";
export type { RunAutomationsInput } from "./automations/run-automations.ts";
export { AUTOMATION_ACTIONS } from "./automations/actions.ts";
export type { AutomationAction } from "./automations/actions.ts";
export { reportPdf } from "./automations/report-pdf.ts";

export { receiveWebhook } from "./receive-webhook.ts";
export type { ReceiveWebhookInput, ReceiveWebhookResult } from "./receive-webhook.ts";
