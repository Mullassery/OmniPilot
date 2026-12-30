// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0
//
// Sends real pushes from PyOutreach to a test phone, has OmniPilot look at
// them and tap them, and checks that PyOutreach and PyCustomerHub know what
// happened. Either half is left out when its address is not set.
//
//   OMNIPILOT_BASE_URL=http://127.0.0.1:8000 \
//   PYOUTREACH_URL=http://127.0.0.1:8088 PYOUTREACH_API_KEY=... \
//   PUSH_CUSTOMER_ID=qa-1 PUSH_EVENT=qa.push PUSH_TITLE="Tea {n}" \
//   PYCUSTOMERHUB_API_URL=http://127.0.0.1:8080 PYCUSTOMERHUB_API_KEY=... \
//   PYCUSTOMERHUB_TENANT_ID=<uuid> TEST_USER_EMAIL=qa+1@example.test \
//   node examples/verify-push-and-identity.ts
//
// In PyOutreach, publish a journey that starts on PUSH_EVENT and sends a push
// whose title is "Tea {{ event.n }}". Use a test customer: the pushes are real.

import { IDENTITY_SCENARIOS, OmniPilotClient, PUSH_SCENARIOS, runIdentityScenario, runPushScenario } from "../src/index.ts";

const env = process.env;
const need = (name: string): string => {
  const value = env[name];
  if (!value) throw new Error(`Set ${name}`);
  return value;
};
const pilot = new OmniPilotClient({ pollIntervalMs: 2000 });
let failed = 0;

if (env.PYOUTREACH_URL) {
  for (const scenario of PUSH_SCENARIOS) {
    // Told apart from the notifications of earlier runs.
    const n = String(Date.now()).slice(-6);
    const result = await runPushScenario(pilot, scenario, {
      pyoutreachUrl: env.PYOUTREACH_URL,
      apiKey: need("PYOUTREACH_API_KEY"),
      customerId: need("PUSH_CUSTOMER_ID"),
      eventType: need("PUSH_EVENT"),
      eventData: { n },
      title: need("PUSH_TITLE").replace("{n}", n),
    });
    console.log(`push ${scenario.id}: ${result.passed ? "PASS" : "FAIL " + result.problems.join("; ")}`);
    for (const d of result.missed) console.log(`  not taken for ${d.platform} ${d.device_id}: ${d.status} ${d.detail ?? ""}`);
    if (!result.passed) failed += 1;
  }
}

if (env.PYCUSTOMERHUB_API_URL) {
  for (const scenario of IDENTITY_SCENARIOS) {
    const result = await runIdentityScenario(pilot, scenario, {
      pycustomerhubUrl: env.PYCUSTOMERHUB_API_URL,
      apiKey: need("PYCUSTOMERHUB_API_KEY"),
      tenantId: need("PYCUSTOMERHUB_TENANT_ID"),
      user: { namespace: "email", value: need("TEST_USER_EMAIL") },
    });
    console.log(`identity ${scenario.id}: ${!result.task.succeeded ? "JOURNEY FAILED" : result.passed ? "PASS" : "FAIL"}`);
    for (const m of result.mismatches) console.log(`  ${m.event}: expected ${m.expected}, found ${m.found}`);
    if (!result.passed) failed += 1;
  }
}
process.exit(failed === 0 ? 0 : 1);
