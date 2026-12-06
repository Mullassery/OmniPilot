// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0
//
// Hand-off example: OmniPilot proves a mobile journey ran; PyCustomerHub
// proves the events that journey emitted (via its iOS/Android/Web SDK)
// actually landed on the customer profile.
//
//   OMNIPILOT_BASE_URL=http://127.0.0.1:8000 \
//   PYCUSTOMERHUB_API_URL=http://127.0.0.1:8080 PYCUSTOMERHUB_API_KEY=... \
//   PYCUSTOMERHUB_TENANT_ID=<uuid> TEST_USER_EMAIL=qa+1@example.test \
//   node examples/verify-journey-reached-cdp.ts
//
// OmniPilot owns device execution and on-screen verification. It does not
// read the CDP. PyCustomerHub owns identity and events. It does not drive
// devices. This script is the seam between them.

import { OmniPilotClient } from "../src/index.ts";

const env = process.env;
const pilot = new OmniPilotClient({ pollIntervalMs: 2000 });

const result = await pilot.run(
  `Open the demo app, sign in as ${env.TEST_USER_EMAIL}, open Settings and enable dark mode`,
  {
    expectedOutput: "Dark mode is On",
    verificationLevel: "final",
    timeoutMs: 10 * 60_000,
  },
);
console.log(`OmniPilot task ${result.taskId}: ${result.status}`);
if (!result.succeeded) {
  console.error("On-device verification failed; not checking the CDP.", result.error ?? "");
  process.exit(1);
}

// Second hop: did the app's analytics reach the CDP profile?
const base = (env.PYCUSTOMERHUB_API_URL ?? "http://127.0.0.1:8080").replace(/\/$/, "");
const headers = { authorization: `Bearer ${env.PYCUSTOMERHUB_API_KEY ?? ""}` };
const params = new URLSearchParams({
  tenant_id: env.PYCUSTOMERHUB_TENANT_ID ?? "",
  namespace: "email",
  value: env.TEST_USER_EMAIL ?? "",
});
const profileRes = await fetch(`${base}/profiles/by-identity?${params}`, { headers });
if (profileRes.status === 404) {
  console.error("Journey passed on-device, but no CDP profile exists for the test user.");
  process.exit(2);
}
const profile = (await profileRes.json()) as { id: string };
const eventsRes = await fetch(`${base}/profiles/${profile.id}/events`, { headers });
const events = (await eventsRes.json()) as Array<{ schema?: { name?: string } }>;
const settingsEvents = events.filter((e) => e.schema?.name?.includes("settings"));
console.log(`CDP profile ${profile.id}: ${events.length} events, ${settingsEvents.length} settings events`);
process.exit(settingsEvents.length > 0 ? 0 : 3);
