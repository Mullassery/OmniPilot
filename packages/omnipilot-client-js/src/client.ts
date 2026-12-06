// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0

/**
 * Zero-dependency TypeScript client for the OmniPilot task host.
 *
 * Wire-compatible with the Python `omnipilot-client`: same endpoints, same
 * client-generated task id (sent as `session_id`, so a retried submit is
 * idempotent), same terminal statuses, and the same fallback from
 * `/api/sessions/{id}` to the live scheduler queue in `/api/status`.
 * Works in Node 18+, Deno, Bun, and browsers (it only needs `fetch`).
 */

import {
  ApiError,
  AuthenticationError,
  ConflictError,
  NetworkError,
  NotFoundError,
  ProtocolError,
  TaskRejectedError,
  TaskTimeoutError,
} from "./errors.ts";
import {
  type Capabilities,
  type Device,
  type ExplorerMode,
  type Profile,
  type TaskHandle,
  type TaskResult,
  type VerificationLevel,
  capabilitiesFromPayload,
  deviceFromPayload,
  isRecord,
  launchingResult,
  taskHandleFromPayload,
  taskResultFromPayload,
} from "./models.ts";

const LEGACY_FEATURES = ["tasks.submit", "tasks.get", "tasks.stop", "devices.list", "system.readiness"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface OmniPilotClientOptions {
  /** Host base URL. Defaults to `OMNIPILOT_BASE_URL`, then http://127.0.0.1:8000. */
  baseUrl?: string;
  /** Optional bearer token, sent as `Authorization: Bearer <token>`. */
  token?: string;
  /** Per-request timeout in milliseconds. Default 30 000. */
  requestTimeoutMs?: number;
  /** Poll interval for `waitForTask` in milliseconds. Default 1 000. */
  pollIntervalMs?: number;
  headers?: Record<string, string>;
  /** Default device for `submit` when none is passed. */
  deviceSerial?: string;
  defaultProfile?: Profile;
  /** Injected transport, for tests or custom agents. Defaults to global `fetch`. */
  fetch?: FetchLike;
}

export interface SubmitOptions {
  profile?: Profile;
  deviceSerial?: string;
  expectedOutput?: string;
  enableOutputter?: boolean;
  lockedAppPackage?: string;
  appPath?: string;
  conversationId?: string;
  /** Client-generated UUID. Reuse it to make a retried submit idempotent. */
  taskId?: string;
  verificationLevel?: VerificationLevel;
  explorerMode?: ExplorerMode;
  /** Experimental, forward-compatible fields. */
  options?: Record<string, unknown>;
}

export interface WaitOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

function envBaseUrl(): string | undefined {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return g.process?.env?.OMNIPILOT_BASE_URL ?? g.process?.env?.ARTEMIS_BASE_URL;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export class OmniPilotClient {
  readonly baseUrl: string;
  readonly pollIntervalMs: number;
  readonly requestTimeoutMs: number;
  readonly defaultProfile: Profile;
  deviceSerial: string | undefined;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: FetchLike;

  constructor(options: OmniPilotClientOptions = {}) {
    const pollIntervalMs = options.pollIntervalMs ?? 1000;
    if (pollIntervalMs <= 0) throw new RangeError("pollIntervalMs must be greater than zero");
    this.baseUrl = (options.baseUrl ?? envBaseUrl() ?? "http://127.0.0.1:8000").replace(/\/+$/, "");
    this.pollIntervalMs = pollIntervalMs;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.defaultProfile = options.defaultProfile ?? "flash";
    this.deviceSerial = options.deviceSerial;
    this.headers = { Accept: "application/json", ...(options.headers ?? {}) };
    if (options.token) this.headers.Authorization = `Bearer ${options.token}`;
    const f = options.fetch ?? (globalThis.fetch as FetchLike | undefined);
    if (!f) throw new OmniPilotClientErrorMissingFetch();
    this.fetchImpl = f;
  }

  /** Fast liveness check against the scheduler status API. */
  async health(): Promise<Record<string, unknown>> {
    return this.mapping(await this.request("GET", "/api/status"), "/api/status");
  }

  async readiness(): Promise<Record<string, unknown>> {
    return this.mapping(await this.request("GET", "/api/system/readiness"), "/api/system/readiness");
  }

  /** Feature discovery. Hosts without `/api/v1/capabilities` report the legacy feature set. */
  async capabilities(): Promise<Capabilities> {
    try {
      const payload = await this.request("GET", "/api/v1/capabilities");
      return capabilitiesFromPayload(this.mapping(payload, "/api/v1/capabilities"));
    } catch (error) {
      if (error instanceof NotFoundError) {
        return capabilitiesFromPayload({ api_version: "legacy", features: LEGACY_FEATURES });
      }
      throw error;
    }
  }

  async listDevices(): Promise<Device[]> {
    const payload = this.mapping(await this.request("GET", "/api/devices"), "/api/devices");
    const devices = payload.devices;
    if (!Array.isArray(devices)) throw new ProtocolError("/api/devices response must contain a device list");
    return devices.map((entry) => {
      if (!isRecord(entry)) throw new ProtocolError("/api/devices contained a non-object device entry");
      return deviceFromPayload(entry);
    });
  }

  /** Submit one task and return as soon as the scheduler admits it. */
  async submit(goal: string, opts: SubmitOptions = {}): Promise<TaskHandle> {
    const normalizedGoal = goal.trim();
    if (!normalizedGoal) throw new RangeError("goal must not be empty");
    const taskId = opts.taskId ?? crypto.randomUUID();
    if (!UUID_RE.test(taskId)) throw new RangeError("taskId must be a valid UUID string");

    const body: Record<string, unknown> = {
      goal: normalizedGoal,
      profile: opts.profile ?? this.defaultProfile,
      session_id: taskId,
      ingress: "js_sdk",
    };
    const optional: Record<string, unknown> = {
      device_serial: opts.deviceSerial ?? this.deviceSerial,
      expected_output: opts.expectedOutput,
      enable_outputter: opts.enableOutputter,
      locked_app_package: opts.lockedAppPackage,
      app_path: opts.appPath,
      conversation_id: opts.conversationId,
      verification_level: opts.verificationLevel,
      explorer_mode: opts.explorerMode,
      options: opts.options,
    };
    for (const [key, value] of Object.entries(optional)) {
      if (value !== undefined && value !== null) body[key] = value;
    }

    const response = this.mapping(await this.request("POST", "/api/run", body), "/api/run");
    const status = String(response.status ?? "unknown").toLowerCase();
    const tasks = response.tasks;
    if (status === "rejected" || (Array.isArray(tasks) && tasks.length === 0)) {
      throw new TaskRejectedError(String(response.error ?? "OmniPilot host rejected the task"));
    }
    if (!Array.isArray(tasks) || !isRecord(tasks[0])) {
      throw new ProtocolError("/api/run response did not contain an admitted task");
    }
    const admitted: Record<string, unknown> = { ...tasks[0] };
    admitted.session_id ??= taskId;
    admitted.status ??= status;
    return taskHandleFromPayload(admitted);
  }

  /** Current state, from session storage or (before the row exists) the live queue. */
  async getTask(taskId: string): Promise<TaskResult> {
    try {
      const payload = await this.request("GET", `/api/sessions/${encodeURIComponent(taskId)}`);
      return taskResultFromPayload(this.mapping(payload, `/api/sessions/${taskId}`), taskId);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
    const scheduler = this.mapping(await this.request("GET", "/api/status"), "/api/status");
    const live = OmniPilotClient.findLiveTask(scheduler, taskId);
    return live ? taskResultFromPayload(live, taskId) : launchingResult(taskId);
  }

  /** Poll until the task is terminal. Throws `TaskTimeoutError` at the deadline. */
  async waitForTask(taskId: string, opts: WaitOptions = {}): Promise<TaskResult> {
    const timeoutMs = opts.timeoutMs ?? 1_800_000;
    const interval = opts.pollIntervalMs ?? this.pollIntervalMs;
    if (timeoutMs <= 0) throw new RangeError("timeoutMs must be greater than zero");
    if (interval <= 0) throw new RangeError("pollIntervalMs must be greater than zero");
    const started = Date.now();
    for (;;) {
      const result = await this.getTask(taskId);
      if (result.done) return result;
      const elapsed = Date.now() - started;
      if (elapsed >= timeoutMs) throw new TaskTimeoutError(taskId, timeoutMs);
      await sleep(Math.min(interval, timeoutMs - elapsed), opts.signal);
    }
  }

  /** Submit and wait. A failed task resolves (check `succeeded`); it does not throw. */
  async run(goal: string, opts: SubmitOptions & WaitOptions = {}): Promise<TaskResult> {
    const handle = await this.submit(goal, opts);
    return this.waitForTask(handle.taskId, opts);
  }

  /** Ask the scheduler to stop a task. Returns true if a running task was stopped. */
  async stop(taskId: string): Promise<boolean> {
    const payload = this.mapping(
      await this.request("POST", "/api/stop", { session_id: taskId }),
      "/api/stop",
    );
    return String(payload.status ?? "").toLowerCase() === "stopped";
  }

  private static findLiveTask(
    scheduler: Record<string, unknown>,
    taskId: string,
  ): Record<string, unknown> | null {
    for (const name of ["queue", "active_tasks"]) {
      const collection = scheduler[name];
      if (!Array.isArray(collection)) continue;
      for (const item of collection) {
        if (!isRecord(item)) continue;
        if (String(item.task_id ?? item.session_id) === taskId) return item;
      }
    }
    const activeId = scheduler.task_id ?? scheduler.session_id;
    if (activeId !== null && activeId !== undefined && String(activeId) === taskId) {
      return { session_id: taskId, ...scheduler };
    }
    return null;
  }

  private mapping(payload: unknown, endpoint: string): Record<string, unknown> {
    if (!isRecord(payload)) throw new ProtocolError(`${endpoint} response must be a JSON object`);
    return payload;
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const url = this.baseUrl + path;
    const headers: Record<string, string> = { ...this.headers };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new NetworkError(`Could not reach OmniPilot host at ${url}: ${reason}`);
    }
    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        if (response.ok) throw new ProtocolError(`OmniPilot host returned invalid JSON from ${path}`);
      }
    }
    if (!response.ok) {
      const detail =
        (isRecord(payload) && (payload.detail ?? payload.error)) || response.statusText || "error";
      const ErrorType =
        response.status === 401 || response.status === 403
          ? AuthenticationError
          : response.status === 404
            ? NotFoundError
            : response.status === 409
              ? ConflictError
              : ApiError;
      throw new ErrorType(response.status, String(detail), payload);
    }
    return payload;
  }
}

class OmniPilotClientErrorMissingFetch extends ProtocolError {
  constructor() {
    super("No fetch implementation available; pass options.fetch");
  }
}
