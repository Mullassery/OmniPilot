// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0

/** Base class for every error raised by the OmniPilot JS client. */
export class OmniPilotClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The OmniPilot host could not be reached (DNS, refused, timeout). */
export class NetworkError extends OmniPilotClientError {}

/** The host answered, but not with the shape this client understands. */
export class ProtocolError extends OmniPilotClientError {}

/** The host returned a non-2xx HTTP status. */
export class ApiError extends OmniPilotClientError {
  readonly status: number;
  readonly payload: unknown;

  constructor(status: number, detail: string, payload?: unknown) {
    super(`OmniPilot host returned HTTP ${status}: ${detail}`);
    this.status = status;
    this.payload = payload;
  }
}

export class AuthenticationError extends ApiError {}
export class NotFoundError extends ApiError {}
export class ConflictError extends ApiError {}

/** The scheduler refused to admit the task (unknown device, locked device, ...). */
export class TaskRejectedError extends OmniPilotClientError {}

/** A task did not reach a terminal state before the caller's deadline. */
export class TaskTimeoutError extends OmniPilotClientError {
  readonly taskId: string;
  readonly timeoutMs: number;

  constructor(taskId: string, timeoutMs: number) {
    super(`Task ${taskId} did not finish within ${timeoutMs} ms`);
    this.taskId = taskId;
    this.timeoutMs = timeoutMs;
  }
}
