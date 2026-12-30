// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0

export { OmniPilotClient } from "./client.ts";
export type { FetchLike, OmniPilotClientOptions, SubmitOptions, WaitOptions } from "./client.ts";
export * from "./errors.ts";
export {
  SUCCESS_TASK_STATUSES,
  TERMINAL_TASK_STATUSES,
  type Capabilities,
  type Device,
  type ExplorerMode,
  type Profile,
  type TaskHandle,
  type TaskResult,
  type VerificationLevel,
} from "./models.ts";
export {
  CONSENT_SCENARIOS,
  checkConsentOutcome,
  fetchDeliveries,
  runConsentScenario,
  type ConsentCheck,
  type ConsentMismatch,
  type ConsentPurpose,
  type ConsentRunOptions,
  type ConsentRunResult,
  type ConsentScenario,
  type DeliveryRecord,
} from "./consent.ts";
export * from "./engagement.ts";
