// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CONSENT_SCENARIOS,
  checkConsentOutcome,
  runConsentScenario,
  type DeliveryRecord,
  type OmniPilotClient,
} from "../src/index.ts";

const DESTINATIONS = { ga4: "analytics", meta: "advertising", posthog: "analytics", crm: "transactional" };
const since = new Date("2026-12-07T10:00:00Z");
const scenario = (id: string) => CONSENT_SCENARIOS.find((s) => s.id === id)!;

function delivery(destination: string, event_name: string, at = "2026-12-07T10:00:05Z"): DeliveryRecord {
  return { destination, event_name, status: "delivered", at };
}

describe("checkConsentOutcome", () => {
  it("passes when denied purposes reach nothing and granted ones are delivered", () => {
    const check = checkConsentOutcome(
      scenario("analytics_only"),
      [delivery("ga4", "product_viewed"), delivery("posthog", "product_viewed")],
      DESTINATIONS,
      since,
    );
    assert.equal(check.passed, true);
    assert.deepEqual(check.unchecked, ["crm"]);
  });

  it("fails when a denied purpose was delivered and when a granted one was not", () => {
    const check = checkConsentOutcome(
      scenario("analytics_only"),
      [delivery("ga4", "product_viewed"), delivery("meta", "product_viewed")],
      DESTINATIONS,
      since,
    );
    assert.equal(check.passed, false);
    assert.deepEqual(
      check.mismatches.map((m) => [m.destination, m.expected]),
      [["meta", "not_delivered"], ["posthog", "delivered"]],
    );
  });

  it("ignores deliveries from before the final choice", () => {
    const check = checkConsentOutcome(
      scenario("withdraw_advertising"),
      [
        delivery("meta", "app_opened"), // before the withdrawal: another event
        delivery("meta", "cart_viewed", "2026-12-07T09:59:00Z"), // before the run
        delivery("ga4", "cart_viewed"),
        delivery("posthog", "cart_viewed"),
      ],
      DESTINATIONS,
      since,
    );
    assert.equal(check.passed, true);
  });

  it("does not count suppressed or failed deliveries", () => {
    const rows: DeliveryRecord[] = [
      { destination: "meta", event_name: "product_viewed", status: "suppressed", at: "2026-12-07T10:00:05Z" },
    ];
    assert.equal(checkConsentOutcome(scenario("reject_all"), rows, DESTINATIONS, since).passed, true);
  });
});

describe("runConsentScenario", () => {
  const fakeFetch = (items: DeliveryRecord[]) =>
    (async () => new Response(JSON.stringify({ items }), { status: 200 })) as typeof fetch;

  it("checks PyTagShield only after OmniPilot verified the journey", async () => {
    const pilot = { run: async () => ({ succeeded: false, status: "failed" }) } as unknown as OmniPilotClient;
    let fetched = false;
    const result = await runConsentScenario(pilot, scenario("reject_all"), {
      pytagshieldUrl: "http://pts.test",
      destinations: DESTINATIONS,
      fetch: (async () => {
        fetched = true;
        return new Response("{}");
      }) as typeof fetch,
    });
    assert.equal(result.passed, false);
    assert.equal(fetched, false);
  });

  it("reports PyTagShield's verdict for a verified journey", async () => {
    const pilot = { run: async () => ({ succeeded: true, status: "completed" }) } as unknown as OmniPilotClient;
    const now = new Date(Date.now() + 1000).toISOString();
    const result = await runConsentScenario(pilot, scenario("reject_all"), {
      pytagshieldUrl: "http://pts.test/",
      destinations: DESTINATIONS,
      settleMs: 0,
      fetch: fakeFetch([{ destination: "meta", event_name: "product_viewed", status: "delivered", at: now }]),
    });
    assert.equal(result.passed, false);
    assert.equal(result.mismatches[0]?.destination, "meta");
  });
});
