// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";

import {
  NetworkError,
  OmniPilotClient,
  TaskRejectedError,
  TaskTimeoutError,
} from "../src/index.ts";

type Handler = (req: IncomingMessage, body: unknown) => { status?: number; json?: unknown };

let server: Server;
let baseUrl = "";
let handler: Handler = () => ({ status: 404, json: { detail: "no handler" } });
const seen: { method: string; url: string; body: unknown; headers: IncomingMessage["headers"] }[] = [];

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined;
      seen.push({ method: req.method ?? "", url: req.url ?? "", body, headers: req.headers });
      const { status = 200, json = {} } = handler(req, body);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address && typeof address === "object") baseUrl = `http://127.0.0.1:${address.port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  seen.length = 0;
});

describe("OmniPilotClient", () => {
  it("submits with a client-generated UUID, js_sdk ingress and bearer token", async () => {
    handler = (_req, body) => ({
      json: { status: "started", tasks: [{ ...(body as object), status: "queued" }] },
    });
    const client = new OmniPilotClient({ baseUrl, token: "t0k" });
    const handle = await client.submit("  Open Settings  ", { deviceSerial: "emulator-5554" });

    assert.match(handle.taskId, /^[0-9a-f-]{36}$/);
    assert.equal(handle.status, "queued");
    assert.equal(seen[0].url, "/api/run");
    assert.deepEqual(seen[0].body, {
      goal: "Open Settings",
      profile: "flash",
      session_id: handle.taskId,
      ingress: "js_sdk",
      device_serial: "emulator-5554",
    });
    assert.equal(seen[0].headers.authorization, "Bearer t0k");
  });

  it("reuses an explicit taskId so retried submits are idempotent", async () => {
    handler = (_req, body) => ({ json: { status: "queued", tasks: [body] } });
    const client = new OmniPilotClient({ baseUrl });
    const id = "5b0d4c0e-1111-4222-8333-944455556666";
    const handle = await client.submit("x", { taskId: id });
    assert.equal(handle.taskId, id);
    await assert.rejects(client.submit("x", { taskId: "not-a-uuid" }), RangeError);
  });

  it("raises TaskRejectedError for rejected or empty admissions", async () => {
    handler = () => ({ json: { status: "rejected", error: "unknown device", tasks: [] } });
    const client = new OmniPilotClient({ baseUrl });
    await assert.rejects(client.submit("x"), (e: unknown) => {
      assert.ok(e instanceof TaskRejectedError);
      assert.match((e as Error).message, /unknown device/);
      return true;
    });
  });

  it("falls back to the live queue, then 'launching', when the session row is missing", async () => {
    const id = "6b0d4c0e-1111-4222-8333-944455556666";
    let queued = true;
    handler = (req) => {
      if (req.url?.startsWith("/api/sessions/")) return { status: 404, json: { detail: "not found" } };
      return { json: { status: "busy", queue: queued ? [{ session_id: id, status: "queued" }] : [] } };
    };
    const client = new OmniPilotClient({ baseUrl });
    assert.equal((await client.getTask(id)).status, "queued");
    queued = false;
    const launching = await client.getTask(id);
    assert.equal(launching.status, "launching");
    assert.equal(launching.done, false);
  });

  it("waits until terminal and reports failure without throwing", async () => {
    const id = "7b0d4c0e-1111-4222-8333-944455556666";
    let polls = 0;
    handler = () => {
      polls += 1;
      return { json: { session_id: id, status: polls < 3 ? "running" : "failed", error: "no device" } };
    };
    const client = new OmniPilotClient({ baseUrl, pollIntervalMs: 5 });
    const result = await client.waitForTask(id, { timeoutMs: 2000 });
    assert.equal(result.done, true);
    assert.equal(result.succeeded, false);
    assert.equal(result.error, "no device");
    assert.equal(polls, 3);
  });

  it("times out with TaskTimeoutError", async () => {
    handler = () => ({ json: { session_id: "a", status: "running" } });
    const client = new OmniPilotClient({ baseUrl, pollIntervalMs: 5 });
    await assert.rejects(client.waitForTask("a", { timeoutMs: 30 }), TaskTimeoutError);
  });

  it("reports legacy capabilities when /api/v1/capabilities is absent", async () => {
    handler = () => ({ status: 404, json: { detail: "Not Found" } });
    const caps = await new OmniPilotClient({ baseUrl }).capabilities();
    assert.equal(caps.apiVersion, "legacy");
    assert.ok(caps.features.has("tasks.submit"));
  });

  it("maps /api/devices entries including is_busy", async () => {
    handler = () => ({ json: { devices: [{ serial: "emu-1", state: "device", is_busy: true }] } });
    const [device] = await new OmniPilotClient({ baseUrl }).listDevices();
    assert.equal(device.serial, "emu-1");
    assert.equal(device.busy, true);
  });

  it("stops by session id", async () => {
    handler = () => ({ json: { status: "stopped" } });
    assert.equal(await new OmniPilotClient({ baseUrl }).stop("abc"), true);
    assert.deepEqual(seen[0].body, { session_id: "abc" });
  });

  it("wraps connection failures in NetworkError", async () => {
    const client = new OmniPilotClient({ baseUrl: "http://127.0.0.1:1", requestTimeoutMs: 500 });
    await assert.rejects(client.health(), NetworkError);
  });
});
