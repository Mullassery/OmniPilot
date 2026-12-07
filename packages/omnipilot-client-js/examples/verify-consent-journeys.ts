// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0
//
// Consent journeys: OmniPilot makes each consent choice on a real device,
// then PyTagShield's delivery log must show that denied or withdrawn
// purposes reached no destination and granted ones did.
//
//   OMNIPILOT_BASE_URL=http://127.0.0.1:8000 \
//   PYTAGSHIELD_URL=http://127.0.0.1:8080 \
//   PYTAGSHIELD_DESTINATIONS='{"ga4":"analytics","meta":"advertising"}' \
//   node examples/verify-consent-journeys.ts
//
// The app must send its events to PyTagShield with the consent the person
// chose, and emit each scenario's `eventsAfterChoice` only after the choice.

import { CONSENT_SCENARIOS, OmniPilotClient, runConsentScenario } from "../src/index.ts";

const env = process.env;
const pilot = new OmniPilotClient({ pollIntervalMs: 2000 });
const destinations = JSON.parse(env.PYTAGSHIELD_DESTINATIONS ?? "{}") as Record<string, string>;
let failed = 0;

for (const scenario of CONSENT_SCENARIOS) {
  const result = await runConsentScenario(pilot, scenario, {
    pytagshieldUrl: env.PYTAGSHIELD_URL ?? "http://127.0.0.1:8080",
    destinations,
  });
  const verdict = !result.task.succeeded ? "JOURNEY FAILED" : result.passed ? "PASS" : "CONSENT LEAK OR GAP";
  console.log(`${scenario.id}: ${verdict}`);
  for (const m of result.mismatches) {
    console.log(`  ${m.destination} (${m.purpose}): expected ${m.expected}, delivered ${m.delivered}`);
  }
  if (!result.passed) failed += 1;
}
process.exit(failed === 0 ? 0 : 1);
