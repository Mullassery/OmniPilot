// Copyright 2026 Georgi Mullassery
// SPDX-License-Identifier: Apache-2.0
//
// Push and identity scenarios. OmniPilot does on a device what a person would
// do, and proves what was on screen. Then the product that owns the fact is
// asked over its API: PyOutreach whether the push counts as shown or tapped,
// PyCustomerHub whether the app's events are with the right person.
//
// OmniPilot decides neither who gets a push nor who somebody is.

import type { OmniPilotClient } from "./client.ts";
import type { TaskResult } from "./models.ts";

interface Step {
  /** Natural-language goal for OmniPilot. */
  goal: string;
  /** Text OmniPilot must see at the end. */
  expectedOutput: string;
}

export interface PushScenario {
  id: string;
  description: string;
  /** Brings the device into the state the push should meet. */
  before: Step;
  /** Done once the push was sent. `{title}` is the notification's title. */
  after: Step;
  /** What PyOutreach must know in the end. */
  expected: { displayed: boolean; clicked: boolean };
}

const HOME: Step = { goal: "Press Home, so that the app is not in front.", expectedOutput: "Home screen" };

export const PUSH_SCENARIOS: readonly PushScenario[] = [
  {
    id: "shown",
    description: "The notification appears and nobody touches it",
    before: HOME,
    after: {
      goal: "Open the notification shade and wait up to two minutes for a notification titled '{title}'. Check that it is there exactly once. Do not tap it.",
      expectedOutput: "{title}",
    },
    expected: { displayed: true, clicked: false },
  },
  {
    id: "tapped",
    description: "The notification is tapped and opens the app",
    before: HOME,
    after: {
      goal: "Open the notification shade, wait up to two minutes for a notification titled '{title}' and tap it. Wait until the app is open.",
      expectedOutput: "The app is in front",
    },
    expected: { displayed: true, clicked: true },
  },
  {
    id: "sent_while_offline",
    description: "The phone has no connection when the push is sent",
    before: {
      goal: "Press Home. Turn on airplane mode, and check that Wi-Fi is off too.",
      expectedOutput: "Airplane mode is on",
    },
    after: {
      goal: "Wait one minute. Turn off airplane mode. Open the notification shade and wait up to five minutes for a notification titled '{title}'. Check that it is there exactly once. Do not tap it.",
      expectedOutput: "{title}",
    },
    expected: { displayed: true, clicked: false },
  },
  {
    id: "tapped_while_offline",
    description: "The connection is gone when the notification is tapped; the tap is reported later",
    before: HOME,
    after: {
      goal: "Open the notification shade and wait up to two minutes for a notification titled '{title}'. Turn on airplane mode, and check that Wi-Fi is off too. Tap the notification. Then turn off airplane mode, close the app and open it again.",
      expectedOutput: "The app is in front",
    },
    expected: { displayed: true, clicked: true },
  },
  {
    id: "signed_out",
    description: "Whoever signed out on this phone gets nothing on it",
    before: { goal: "Open the app and sign out. Then press Home.", expectedOutput: "Home screen" },
    after: {
      goal: "Open the notification shade and wait two minutes. Check that no notification titled '{title}' appears.",
      expectedOutput: "No such notification",
    },
    expected: { displayed: false, clicked: false },
  },
];

/** One device in PyOutreach's `GET /v1/executions/:id`, under `push`. */
export interface PushDelivery {
  message_id: string;
  device_id: string;
  platform: "web" | "android" | "ios";
  /** What Google's, Apple's or the browser's push service said. */
  status: "accepted" | "rejected" | "retry" | "unknown";
  detail: string | null;
  displayed_at: string | null;
  clicked_at: string | null;
}

export interface PushCheck {
  scenario: string;
  passed: boolean;
  /** In words, what differs. */
  problems: string[];
  /** Devices the push service has not taken it for. */
  missed: PushDelivery[];
}

/** Compare what PyOutreach knows about each device with what happened on it. */
export function checkPushOutcome(
  scenario: PushScenario,
  deliveries: readonly PushDelivery[],
  deviceId?: string,
): PushCheck {
  const here = deliveries.filter((d) => !deviceId || d.device_id === deviceId);
  const problems: string[] = [];
  const { displayed, clicked } = scenario.expected;
  if (displayed && here.length === 0) problems.push("PyOutreach sent it to no device");
  else {
    for (const [name, wanted, happened] of [
      ["shown", displayed, here.some((d) => d.displayed_at)],
      ["tapped", clicked, here.some((d) => d.clicked_at)],
    ] as const) {
      if (wanted !== happened) problems.push(`the push was ${wanted ? "" : "not "}${name}, PyOutreach says otherwise`);
    }
  }
  const missed = here.filter((d) => d.status !== "accepted");
  return { scenario: scenario.id, passed: problems.length === 0, problems, missed };
}

export interface PushRunOptions {
  /** PyOutreach base URL, e.g. http://127.0.0.1:8088. */
  pyoutreachUrl: string;
  /** A key that may send events and read runs. */
  apiKey: string;
  customerId: string;
  /** Starts a published journey whose first step is the push. */
  eventType: string;
  eventData?: Record<string, unknown>;
  /** The notification's title. Best with something unique in it. */
  title: string;
  /** Look only at this phone, if the person has several. */
  deviceId?: string;
  /** How long reports may take after the last step (default 60 s). */
  settleMs?: number;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface PushRunResult extends PushCheck {
  executionId?: string;
  tasks: TaskResult[];
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function json(f: typeof fetch, who: string, url: string, init?: RequestInit): Promise<unknown> {
  const res = await f(url, init);
  if (!res.ok) throw new Error(`${who}: HTTP ${res.status} from ${new URL(url).pathname}`);
  return res.json();
}

function fill(step: Step, title: string): Step {
  return { goal: step.goal.replaceAll("{title}", title), expectedOutput: step.expectedOutput.replaceAll("{title}", title) };
}

/**
 * Prepare the phone, start the journey, act on the notification, then ask
 * PyOutreach. A step that OmniPilot could not verify on screen fails the
 * scenario; if it is the first one, nothing is sent.
 */
export async function runPushScenario(
  pilot: OmniPilotClient,
  scenario: PushScenario,
  options: PushRunOptions,
): Promise<PushRunResult> {
  const f = options.fetch ?? fetch;
  const base = options.pyoutreachUrl.replace(/\/+$/, "");
  const headers = { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" };
  const tasks: TaskResult[] = [];
  const failed = (problem: string, executionId?: string): PushRunResult => ({
    scenario: scenario.id, passed: false, problems: [problem], missed: [], executionId, tasks,
  });
  const act = async (step: Step) => {
    const { goal, expectedOutput } = fill(step, options.title);
    const task = await pilot.run(goal, { expectedOutput, verificationLevel: "final", timeoutMs: options.timeoutMs ?? 10 * 60_000 });
    tasks.push(task);
    return task.succeeded;
  };

  if (!(await act(scenario.before))) return failed("the phone could not be prepared, so nothing was sent");
  const answer = (await json(f, "PyOutreach", `${base}/v1/events`, {
    method: "POST",
    headers,
    // Its own id, so that a repeated request starts no second journey.
    body: JSON.stringify({ event_id: crypto.randomUUID(), event_type: options.eventType, customer_id: options.customerId, data: options.eventData ?? {} }),
  })) as { entries?: Array<{ result: string; execution_id?: string }> };
  const executionId = answer.entries?.find((e) => e.result === "entered")?.execution_id;
  if (!executionId) return failed(`${options.eventType} started no journey for ${options.customerId}`);
  if (!(await act(scenario.after))) return failed("OmniPilot could not verify it on screen", executionId);

  // Reports take a moment. What must not happen gets the whole time to happen.
  const until = Date.now() + (options.settleMs ?? 60_000);
  for (;;) {
    const run = (await json(f, "PyOutreach", `${base}/v1/executions/${encodeURIComponent(executionId)}`, { headers })) as { push?: PushDelivery[] };
    const check = checkPushOutcome(scenario, run.push ?? [], options.deviceId);
    const left = until - Date.now();
    if (left <= 0 || (check.passed && scenario.expected.displayed && scenario.expected.clicked)) return { ...check, executionId, tasks };
    await wait(Math.min(2_000, left));
  }
}

// ---- Who the app's events belong to ----

export interface IdentityScenario extends Step {
  id: string;
  description: string;
  /** How often each event must be on the test user's profile afterwards. */
  expected: Readonly<Record<string, number>>;
}

/** `{user}` is the test user's sign-in name. */
export const IDENTITY_SCENARIOS: readonly IdentityScenario[] = [
  {
    id: "before_sign_in",
    description: "What somebody did before signing in is theirs afterwards",
    goal: "Sign out if somebody is signed in. Open the product list and the first product. Then sign in as {user}.",
    expectedOutput: "Signed in",
    expected: { product_viewed: 1 },
  },
  {
    id: "offline",
    description: "What was done without a connection arrives later, once",
    goal: "Sign in as {user}. Turn on airplane mode, and check that Wi-Fi is off too. Open the product list and the first product. Close the app. Turn off airplane mode, open the app and wait one minute.",
    expectedOutput: "The app is in front",
    expected: { product_viewed: 1 },
  },
  {
    id: "after_sign_out",
    description: "What the next person does on the same phone is not theirs",
    goal: "Sign in as {user}. Sign out again. Then open the product list and the first product.",
    expectedOutput: "Product details",
    expected: { product_viewed: 0 },
  },
];

/** One row of PyCustomerHub's `GET /profiles/:id/events`. */
export interface ProfileEvent {
  id: string;
  event_type: string;
  occurred_at: string;
}

export interface IdentityCheck {
  scenario: string;
  passed: boolean;
  mismatches: Array<{ event: string; expected: number; found: number }>;
}

/** Counts by when things happened on the phone, not by when they arrived. */
export function checkIdentityOutcome(scenario: IdentityScenario, events: readonly ProfileEvent[], since: Date): IdentityCheck {
  const mismatches = Object.entries(scenario.expected).flatMap(([event, expected]) => {
    const found = new Set(events.filter((e) => e.event_type === event && new Date(e.occurred_at) >= since).map((e) => e.id)).size;
    return found === expected ? [] : [{ event, expected, found }];
  });
  return { scenario: scenario.id, passed: mismatches.length === 0, mismatches };
}

export interface IdentityRunOptions {
  /** PyCustomerHub base URL. */
  pycustomerhubUrl: string;
  apiKey: string;
  tenantId: string;
  /** The test user, as the app identifies them. */
  user: { namespace: string; value: string };
  /** How long events may take (default 60 s). */
  settleMs?: number;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface IdentityRunResult extends IdentityCheck {
  task: TaskResult;
}

/**
 * Run one scenario on a device, then look at the test user's profile. The
 * phone's clock and this computer's should agree to a few seconds.
 */
export async function runIdentityScenario(
  pilot: OmniPilotClient,
  scenario: IdentityScenario,
  options: IdentityRunOptions,
): Promise<IdentityRunResult> {
  const f = options.fetch ?? fetch;
  const base = options.pycustomerhubUrl.replace(/\/+$/, "");
  const init = { headers: { authorization: `Bearer ${options.apiKey}` } };
  const since = new Date();
  const task = await pilot.run(scenario.goal.replaceAll("{user}", options.user.value), {
    expectedOutput: scenario.expectedOutput,
    verificationLevel: "final",
    timeoutMs: options.timeoutMs ?? 10 * 60_000,
  });
  if (!task.succeeded) return { scenario: scenario.id, passed: false, mismatches: [], task };
  // One too many can still come, so the whole time is waited.
  await wait(options.settleMs ?? 60_000);
  const who = new URLSearchParams({ tenant_id: options.tenantId, namespace: options.user.namespace, value: options.user.value });
  const found = await f(`${base}/profiles/by-identity?${who}`, init);
  if (!found.ok && found.status !== 404) throw new Error(`PyCustomerHub: HTTP ${found.status} from /profiles/by-identity`);
  const events = found.ok
    ? ((await json(f, "PyCustomerHub", `${base}/profiles/${((await found.json()) as { id: string }).id}/events?limit=200`, init)) as ProfileEvent[])
    : [];
  return { ...checkIdentityOutcome(scenario, events, since), task };
}
