// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0
//
// Consent journey scenarios: OmniPilot drives the app through its consent
// banner (or privacy settings), then PyTagShield's delivery log shows which
// destinations received the journey's events. A purpose the person denied or
// withdrew must reach no destination of that purpose; a granted purpose must
// reach its destinations.
//
// OmniPilot verifies what happened on screen. It does not decide consent and
// does not read profiles: the verdict comes from PyTagShield's own log.

import type { OmniPilotClient } from "./client.ts";
import type { TaskResult } from "./models.ts";

/** pyconsent purposes a consent banner usually asks about. */
export type ConsentPurpose = "analytics" | "personalization" | "advertising" | "sale_sharing";

export interface ConsentScenario {
  id: string;
  description: string;
  /** Natural-language goal for OmniPilot. */
  goal: string;
  /** Text OmniPilot must see at the end. */
  expectedOutput: string;
  /** The final choice per purpose after the journey (true = granted). */
  finalChoice: Partial<Record<ConsentPurpose, boolean>>;
  /**
   * Event names the app emits only after the final choice. Only these are
   * checked, so deliveries from before a withdrawal do not count.
   */
  eventsAfterChoice: string[];
}

export const CONSENT_SCENARIOS: readonly ConsentScenario[] = [
  {
    id: "accept_all",
    description: "Accept every purpose in the first-run banner",
    goal:
      "Open the demo app. In the consent banner tap 'Accept all'. Then open the product list and open the first product.",
    expectedOutput: "Product details",
    finalChoice: { analytics: true, personalization: true, advertising: true },
    eventsAfterChoice: ["product_viewed"],
  },
  {
    id: "reject_all",
    description: "Reject every optional purpose in the first-run banner",
    goal:
      "Open the demo app. In the consent banner tap 'Reject all'. Then open the product list and open the first product.",
    expectedOutput: "Product details",
    finalChoice: { analytics: false, personalization: false, advertising: false },
    eventsAfterChoice: ["product_viewed"],
  },
  {
    id: "analytics_only",
    description: "Grant analytics, deny advertising and personalization",
    goal:
      "Open the demo app. In the consent banner tap 'Manage choices', turn on Analytics only, and tap 'Save'. Then open the product list and open the first product.",
    expectedOutput: "Product details",
    finalChoice: { analytics: true, personalization: false, advertising: false },
    eventsAfterChoice: ["product_viewed"],
  },
  {
    id: "withdraw_advertising",
    description: "Accept all, then withdraw advertising in privacy settings",
    goal:
      "Open the demo app. In the consent banner tap 'Accept all'. Open Settings, then Privacy, turn off 'Personalised ads', and go back. Then open the cart.",
    expectedOutput: "Your cart",
    finalChoice: { analytics: true, personalization: true, advertising: false },
    eventsAfterChoice: ["cart_viewed"],
  },
];

/** One row of PyTagShield's `GET /api/v1/deliveries`. */
export interface DeliveryRecord {
  event_name: string;
  destination: string;
  status: "delivered" | "failed" | "suppressed";
  at: string;
  error?: string;
}

export interface ConsentMismatch {
  destination: string;
  purpose: string;
  expected: "delivered" | "not_delivered";
  delivered: number;
}

export interface ConsentCheck {
  scenario: string;
  passed: boolean;
  mismatches: ConsentMismatch[];
  /** Destinations whose purpose the scenario does not decide. */
  unchecked: string[];
}

/**
 * Compare PyTagShield's deliveries with the scenario's final choice.
 *
 * `destinations` maps each PyTagShield destination name to its `purpose`
 * (as in PyTagShield's config). Only deliveries at or after `since` and of
 * the scenario's `eventsAfterChoice` count.
 */
export function checkConsentOutcome(
  scenario: ConsentScenario,
  deliveries: readonly DeliveryRecord[],
  destinations: Readonly<Record<string, string>>,
  since: Date,
): ConsentCheck {
  const names = new Set(scenario.eventsAfterChoice);
  const delivered = new Map<string, number>();
  for (const d of deliveries) {
    if (d.status !== "delivered" || !names.has(d.event_name) || new Date(d.at) < since) continue;
    delivered.set(d.destination, (delivered.get(d.destination) ?? 0) + 1);
  }
  const mismatches: ConsentMismatch[] = [];
  const unchecked: string[] = [];
  for (const [destination, purpose] of Object.entries(destinations)) {
    const granted = scenario.finalChoice[purpose as ConsentPurpose];
    if (granted === undefined) {
      unchecked.push(destination);
      continue;
    }
    const count = delivered.get(destination) ?? 0;
    if (granted && count === 0) {
      mismatches.push({ destination, purpose, expected: "delivered", delivered: 0 });
    } else if (!granted && count > 0) {
      mismatches.push({ destination, purpose, expected: "not_delivered", delivered: count });
    }
  }
  return { scenario: scenario.id, passed: mismatches.length === 0, mismatches, unchecked };
}

export interface ConsentRunOptions {
  /** PyTagShield base URL, e.g. http://127.0.0.1:8080. */
  pytagshieldUrl: string;
  /** PyTagShield destination name -> purpose. */
  destinations: Readonly<Record<string, string>>;
  /** Wait for delivery workers after the journey (default 5 s). */
  settleMs?: number;
  /** Rows to read from the delivery log (default 500, PyTagShield's maximum). */
  limit?: number;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface ConsentRunResult extends ConsentCheck {
  task: TaskResult;
}

export async function fetchDeliveries(
  pytagshieldUrl: string,
  limit = 500,
  fetchImpl: typeof fetch = fetch,
): Promise<DeliveryRecord[]> {
  const url = `${pytagshieldUrl.replace(/\/$/, "")}/api/v1/deliveries?limit=${limit}`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`PyTagShield deliveries: HTTP ${res.status}`);
  const body = (await res.json()) as { items?: DeliveryRecord[] };
  return body.items ?? [];
}

/**
 * Run one scenario on a device, then check PyTagShield. A journey that
 * OmniPilot could not verify on screen fails without checking deliveries.
 */
export async function runConsentScenario(
  pilot: OmniPilotClient,
  scenario: ConsentScenario,
  options: ConsentRunOptions,
): Promise<ConsentRunResult> {
  const since = new Date();
  const task = await pilot.run(scenario.goal, {
    expectedOutput: scenario.expectedOutput,
    verificationLevel: "final",
    timeoutMs: options.timeoutMs ?? 10 * 60_000,
  });
  if (!task.succeeded) {
    return { scenario: scenario.id, passed: false, mismatches: [], unchecked: [], task };
  }
  await new Promise((resolve) => setTimeout(resolve, options.settleMs ?? 5_000));
  const deliveries = await fetchDeliveries(options.pytagshieldUrl, options.limit, options.fetch);
  return { ...checkConsentOutcome(scenario, deliveries, options.destinations, since), task };
}
