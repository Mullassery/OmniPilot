// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  IDENTITY_SCENARIOS,
  PUSH_SCENARIOS,
  checkIdentityOutcome,
  checkPushOutcome,
  runIdentityScenario,
  runPushScenario,
  type OmniPilotClient,
  type PushDelivery,
} from "../src/index.ts";

const push = (id: string) => PUSH_SCENARIOS.find((s) => s.id === id)!;
const identity = (id: string) => IDENTITY_SCENARIOS.find((s) => s.id === id)!;
const at = "2026-12-30T10:00:00Z";
const device = (more: Partial<PushDelivery> = {}): PushDelivery => ({
  message_id: "m", device_id: "d1", platform: "android", status: "accepted", detail: null, displayed_at: null, clicked_at: null, ...more,
});

/** Says yes to each goal, or no from the nth on. */
function pilot(goals: string[], failAt = Infinity): OmniPilotClient {
  return { run: async (goal: string) => { goals.push(goal); return { succeeded: goals.length < failAt, status: "completed" }; } } as unknown as OmniPilotClient;
}
/** PyOutreach, as far as this needs it. */
function server(deliveries: PushDelivery[][], entered = true) {
  const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
  const f = (async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url);
    calls.push({ path: pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (pathname === "/v1/events") return Response.json({ status: "accepted", entries: entered ? [{ result: "entered", journey_id: "j", execution_id: "x" }] : [] });
    return Response.json({ id: "x", push: deliveries.length > 1 ? deliveries.shift() : deliveries[0] });
  }) as typeof fetch;
  return { calls, f };
}
const options = (f: typeof fetch) => ({ pyoutreachUrl: "http://po.test/", apiKey: "k", customerId: "ann", eventType: "test.push", title: "Tea 42", settleMs: 0, fetch: f });

describe("push", () => {
  it("compares both reports with what was done", () => {
    assert.equal(checkPushOutcome(push("shown"), [device({ displayed_at: at })]).passed, true);
    assert.equal(checkPushOutcome(push("shown"), [device({ displayed_at: at, clicked_at: at })]).passed, false);
    assert.equal(checkPushOutcome(push("tapped"), [device({ displayed_at: at })]).passed, false);
    assert.equal(checkPushOutcome(push("tapped"), [device({ displayed_at: at, clicked_at: at })]).passed, true);
    assert.equal(checkPushOutcome(push("signed_out"), []).passed, true);
    assert.equal(checkPushOutcome(push("signed_out"), [device({ displayed_at: at })]).passed, false);
    assert.match(checkPushOutcome(push("shown"), []).problems[0]!, /no device/);
  });

  it("looks at one phone of several, and names the ones that were missed", () => {
    const both = [device({ displayed_at: at }), device({ device_id: "d2", status: "retry", detail: "HTTP 503" })];
    assert.equal(checkPushOutcome(push("shown"), both, "d2").passed, false);
    const check = checkPushOutcome(push("shown"), both);
    assert.equal(check.passed, true);
    assert.deepEqual(check.missed.map((d) => d.device_id), ["d2"]);
  });

  it("prepares, sends, acts, then asks", async () => {
    const goals: string[] = [];
    const { calls, f } = server([[device({ displayed_at: at, clicked_at: at })]]);
    const result = await runPushScenario(pilot(goals), push("tapped_while_offline"), options(f));
    assert.equal(result.passed, true);
    assert.equal(result.executionId, "x");
    assert.equal(goals.length, 2);
    assert.match(goals[1]!, /titled 'Tea 42'/);
    assert.deepEqual(calls.map((c) => c.path), ["/v1/events", "/v1/executions/x"]);
    assert.equal(calls[0]!.body!.customer_id, "ann");
    assert.match(String(calls[0]!.body!.event_id), /^[0-9a-f-]{36}$/);
  });

  it("sends nothing to a phone that could not be prepared", async () => {
    const { calls, f } = server([[]]);
    const result = await runPushScenario(pilot([], 1), push("sent_while_offline"), options(f));
    assert.equal(result.passed, false);
    assert.equal(calls.length, 0);
  });

  it("says so when no journey started", async () => {
    const { f } = server([[]], false);
    const result = await runPushScenario(pilot([]), push("shown"), options(f));
    assert.match(result.problems[0]!, /started no journey/);
  });

  it("waits for a late report", async () => {
    const { f } = server([[device()], [device({ displayed_at: at, clicked_at: at })]]);
    const result = await runPushScenario(pilot([]), push("tapped"), { ...options(f), settleMs: 5_000 });
    assert.equal(result.passed, true);
  });
});

describe("identity", () => {
  const since = new Date(at);
  const viewed = (id: string, occurred_at = "2026-12-30T10:01:00Z") => ({ id, event_type: "product_viewed", occurred_at });

  it("counts each event once, by when it happened", () => {
    assert.equal(checkIdentityOutcome(identity("offline"), [viewed("1"), viewed("1")], since).passed, true);
    assert.equal(checkIdentityOutcome(identity("offline"), [viewed("1", "2026-12-30T09:00:00Z")], since).passed, false);
    assert.deepEqual(checkIdentityOutcome(identity("offline"), [viewed("1"), viewed("2")], since).mismatches, [{ event: "product_viewed", expected: 1, found: 2 }]);
    assert.equal(checkIdentityOutcome(identity("after_sign_out"), [viewed("1")], since).passed, false);
  });

  it("reads the test user's profile, or takes a missing one for empty", async () => {
    const run = (profile: boolean, id: string) =>
      runIdentityScenario(pilot([]), identity(id), {
        pycustomerhubUrl: "http://hub.test", apiKey: "k", tenantId: "t", user: { namespace: "email", value: "qa+1@example.test" }, settleMs: 0,
        fetch: (async (url: string) => {
          const u = new URL(url);
          if (u.pathname === "/profiles/by-identity") {
            assert.equal(u.searchParams.get("value"), "qa+1@example.test");
            return profile ? Response.json({ id: "p1" }) : new Response("{}", { status: 404 });
          }
          assert.equal(u.pathname, "/profiles/p1/events");
          return Response.json([viewed("1", new Date(Date.now() + 1000).toISOString())]);
        }) as typeof fetch,
      });
    assert.equal((await run(true, "before_sign_in")).passed, true);
    assert.equal((await run(false, "before_sign_in")).passed, false);
    assert.equal((await run(false, "after_sign_out")).passed, true);
  });
});
