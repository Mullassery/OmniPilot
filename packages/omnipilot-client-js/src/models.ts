// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0

import { ProtocolError } from "./errors.ts";

/** Statuses after which a task will never change again. Mirrors the Python client. */
export const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "success",
  "failed",
  "cancelled",
  "canceled",
  "rejected",
]);

/** Statuses that mean the task finished and its success criteria held. */
export const SUCCESS_TASK_STATUSES: ReadonlySet<string> = new Set(["completed", "success"]);

export type Profile = "flash" | "pro";
export type VerificationLevel = "off" | "final" | "checkpoints" | "strict";
export type ExplorerMode = "flash" | "pro" | "ultra";

export interface TaskHandle {
  taskId: string;
  status: string;
  goal: string | null;
  profile: string | null;
  deviceSerial: string | null;
  raw: Record<string, unknown>;
}

export interface TaskResult {
  taskId: string;
  status: string;
  /** True once the task can no longer change. */
  done: boolean;
  /** True only for a terminal success status. */
  succeeded: boolean;
  goal: string | null;
  profile: string | null;
  deviceSerial: string | null;
  output: unknown;
  error: string | null;
  turns: number | null;
  raw: Record<string, unknown>;
}

export interface Device {
  serial: string;
  status: string | null;
  busy: boolean;
  raw: Record<string, unknown>;
}

export interface Capabilities {
  /** "legacy" when the host predates /api/v1/capabilities. */
  apiVersion: string;
  features: ReadonlySet<string>;
  raw: Record<string, unknown>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

function int(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

function deviceFrom(payload: Record<string, unknown>): string | null {
  return str(payload.device_serial ?? payload.device_id ?? payload.device);
}

export function taskHandleFromPayload(payload: Record<string, unknown>): TaskHandle {
  const taskId = str(payload.task_id ?? payload.session_id ?? payload.id);
  if (!taskId) throw new ProtocolError("Task admission did not contain a task/session id");
  return {
    taskId,
    status: (str(payload.status) ?? "queued").toLowerCase(),
    goal: str(payload.goal ?? payload.initial_goal),
    profile: str(payload.profile),
    deviceSerial: deviceFrom(payload),
    raw: { ...payload },
  };
}

export function taskResultFromPayload(
  payload: Record<string, unknown>,
  fallbackTaskId?: string,
): TaskResult {
  const taskId = str(
    payload.task_id ?? payload.session_id ?? payload.trace_id ?? payload.id ?? fallbackTaskId,
  );
  if (!taskId) throw new ProtocolError("Task response did not contain a task/session id");
  const status = (str(payload.status) ?? "unknown").toLowerCase();
  const output = payload.output ?? payload.result ?? payload.summary ?? null;
  return {
    taskId,
    status,
    done: TERMINAL_TASK_STATUSES.has(status),
    succeeded: SUCCESS_TASK_STATUSES.has(status),
    goal: str(payload.goal ?? payload.initial_goal),
    profile: str(payload.profile),
    deviceSerial: deviceFrom(payload),
    output,
    error: str(payload.error ?? payload.error_message),
    turns: int(payload.turns ?? payload.current_turn),
    raw: { ...payload },
  };
}

export function launchingResult(taskId: string): TaskResult {
  return taskResultFromPayload({ session_id: taskId, status: "launching" });
}

export function deviceFromPayload(payload: Record<string, unknown>): Device {
  const serial = str(payload.serial ?? payload.device_serial ?? payload.id);
  if (!serial) throw new ProtocolError("/api/devices entry has no serial");
  const status = str(payload.status ?? payload.state);
  return {
    serial,
    status,
    busy: Boolean(payload.is_busy ?? payload.busy ?? status === "busy"),
    raw: { ...payload },
  };
}

export function capabilitiesFromPayload(payload: Record<string, unknown>): Capabilities {
  const features = Array.isArray(payload.features)
    ? payload.features.map((f) => String(f))
    : [];
  return {
    apiVersion: str(payload.api_version ?? payload.version) ?? "unknown",
    features: new Set(features),
    raw: { ...payload },
  };
}
