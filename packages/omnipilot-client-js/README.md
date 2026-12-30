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

### Push notifications

`PUSH_SCENARIOS` check on a real phone what no server can see: that a push from
[PyOutreach](https://github.com/Mullassery/PyOutreach) appears once, that a tap
opens the app, and that both are reported.

| Scenario | What happens | What PyOutreach must know |
| --- | --- | --- |
| `shown` | It appears, nobody touches it | Shown, not tapped |
| `tapped` | It is tapped | Shown and tapped |
| `sent_while_offline` | The phone is in airplane mode when it is sent | Shown, once it is back |
| `tapped_while_offline` | The connection is gone when it is tapped | Shown and tapped, reported later |
| `signed_out` | Somebody signed out on this phone | Nothing: it must not appear |

```ts
import { OmniPilotClient, PUSH_SCENARIOS, runPushScenario } from "@omnipilot/client";

const result = await runPushScenario(new OmniPilotClient(), PUSH_SCENARIOS[1], {
  pyoutreachUrl: "http://127.0.0.1:8088",
  apiKey: process.env.PYOUTREACH_API_KEY!,
  customerId: "qa-1",
  eventType: "qa.push",          // starts a published journey that sends the push
  eventData: { n: "4711" },
  title: "Tea 4711",
});
console.log(result.passed, result.problems, result.missed);
```

`missed` names the phones the push service has not taken it for. The iOS
simulator has no airplane mode, so the two offline scenarios need a real phone
or an Android emulator.

### Whose events are they?

`IDENTITY_SCENARIOS` check the app's PyCustomerHub SDK: what somebody did before
signing in is theirs afterwards, what was done offline arrives once, and what
the next person does after a sign-out is not theirs. `runIdentityScenario` has
OmniPilot do it, then counts the events on the test user's profile. As with
consent, the goals assume the demo app's wording and its `product_viewed` event.

[`examples/verify-push-and-identity.ts`](examples/verify-push-and-identity.ts)
runs both. OmniPilot decides neither who gets a push nor who somebody is: it
only compares the phone with what the owner of each fact says.

## Development

```bash
npm install
npm test          # node --test, against a local mock host
npm run typecheck
npm run build     # emits dist/ (ESM + .d.ts)
```

The sources use erasable TypeScript only, so Node 22.6+ can run `src/` and the tests
directly without a build step.
