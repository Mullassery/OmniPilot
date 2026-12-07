# @omnipilot/client

A zero-dependency TypeScript client for the OmniPilot task host. It is wire-compatible
with the Python [`omnipilot-client`](../omnipilot-client), so a task submitted from
JavaScript and one submitted from Python look the same to the scheduler.

It runs anywhere `fetch` exists: Node 18+, Deno, Bun and browsers.

```bash
# Not yet published to npm; install from a checkout:
npm install /path/to/OmniPilot/packages/omnipilot-client-js
```

```ts
import { OmniPilotClient } from "@omnipilot/client";

const pilot = new OmniPilotClient({ baseUrl: "http://127.0.0.1:8000" });

const result = await pilot.run("Open Settings and enable dark mode", {
  expectedOutput: "Dark mode is On",
  verificationLevel: "final",
  timeoutMs: 5 * 60_000,
});

if (!result.succeeded) throw new Error(`OmniPilot: ${result.status} ${result.error ?? ""}`);
```

## API

| Method | Endpoint | Notes |
| --- | --- | --- |
| `health()` | `GET /api/status` | Liveness and scheduler state |
| `readiness()` | `GET /api/system/readiness` | Device and toolchain readiness |
| `capabilities()` | `GET /api/v1/capabilities` | Falls back to the legacy feature set on 404 |
| `listDevices()` | `GET /api/devices` | `serial`, `status`, `busy` |
| `submit(goal, opts)` | `POST /api/run` | Returns after admission. The task id is a client-generated UUID sent as `session_id`, so a retried submit is idempotent |
| `getTask(id)` | `GET /api/sessions/{id}` | Falls back to the live queue in `/api/status`, then `launching` |
| `waitForTask(id, opts)` | polling | Throws `TaskTimeoutError` at the deadline; supports `AbortSignal` |
| `run(goal, opts)` | submit + wait | A failed task **resolves** with `succeeded: false`; it does not throw |
| `stop(id)` | `POST /api/stop` | `true` if a running task was stopped |

Errors: `NetworkError`, `ProtocolError`, `ApiError` (`AuthenticationError`, `NotFoundError`,
`ConflictError`), `TaskRejectedError`, `TaskTimeoutError`.

## Where it sits in the MarTech stack

OmniPilot owns **device execution and on-screen verification**. It does not read
analytics or CDP data. In the Mullassery MarTech stack it is the *verification* layer
for mobile journeys:

```
OmniPilot (drives the app, proves the screen)  ->  app's PyCustomerHub SDK emits events
   ->  PyTagShield (consent, minimization)     ->  PyCustomerHub (profile, audiences)
```

[`examples/verify-journey-reached-cdp.ts`](examples/verify-journey-reached-cdp.ts) shows the
hand-off. OmniPilot proves the journey completed on the device, then the script asks
PyCustomerHub whether the events from that journey reached the test user's profile.
Each product stays inside its own boundary; the example is the seam between them.

### Consent journeys

`CONSENT_SCENARIOS` are journeys through an app's consent banner or privacy
settings: accept all, reject all, analytics only, and withdrawing advertising
after accepting. Each records the final choice per purpose and the events the
app emits only after it. `runConsentScenario` has OmniPilot run the journey on
a device, then reads PyTagShield's delivery log (`GET /api/v1/deliveries`):

- a denied or withdrawn purpose must reach none of its destinations;
- a granted purpose must reach each of its destinations.

```ts
import { CONSENT_SCENARIOS, OmniPilotClient, runConsentScenario } from "@omnipilot/client";

const result = await runConsentScenario(new OmniPilotClient(), CONSENT_SCENARIOS[1], {
  pytagshieldUrl: "http://127.0.0.1:8080",
  destinations: { ga4: "analytics", meta: "advertising" }, // PyTagShield destination -> purpose
});
console.log(result.passed, result.mismatches);
```

A journey OmniPilot cannot verify on screen fails without checking deliveries.
`checkConsentOutcome` does the comparison on its own, for deliveries you already
have. The scenario goals assume the demo app's wording. Adapt `goal` and
`eventsAfterChoice` to your app. The check covers PyTagShield's routing; what a
destination does with an event is outside it.
[`examples/verify-consent-journeys.ts`](examples/verify-consent-journeys.ts) runs all four.

## Development

```bash
npm install
npm test          # node --test, against a local mock host
npm run typecheck
npm run build     # emits dist/ (ESM + .d.ts)
```

The sources use erasable TypeScript only, so Node 22.6+ can run `src/` and the tests
directly without a build step.
