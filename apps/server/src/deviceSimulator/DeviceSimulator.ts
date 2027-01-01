import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DeviceSimulatorError,
  type DeviceSimulatorAction,
  type DeviceSimulatorFrame,
} from "@t3tools/contracts/deviceSimulator";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { defaultDevice, deviceProfiles } from "./device-spec.mjs";
import { createSimulatorSession } from "./simulator-session.mjs";

type Session = ReturnType<typeof createSimulatorSession>;
interface Entry {
  readonly session: Session;
  frame?: ReturnType<Session["frame"]> | undefined;
  actionCount: number;
  touchedAt: number;
}

const EMPTY_FRAME: DeviceSimulatorFrame = {
  models: deviceProfiles,
  url: null,
  profile: null,
  jpeg: null,
};
const MAX_SESSIONS = 8;
const IDLE_MS = 5 * 60_000;
const encodeSnapshot = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function simulatorError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  return new DeviceSimulatorError({
    message: message.includes("Executable doesn't exist")
      ? "Install Playwright WebKit on this environment with npx playwright-core@1.64.1 install webkit."
      : message.slice(0, 2048),
  });
}

function runAction(session: Session, action: DeviceSimulatorAction): Promise<unknown> {
  switch (action._tag) {
    case "open":
      return session.open(action);
    case "configure":
      return session.configure(action);
    case "navigate":
      return session.goto(action.url);
    case "tap":
      return session.tap(action);
    case "type":
      return session.type(action.text);
    case "scroll":
      return session.scroll(action);
    case "press":
      return session.press(action.key);
    case "back":
      return session.back();
    case "forward":
      return session.forward();
    case "reload":
      return session.reload();
    case "close":
      return session.close();
  }
}

const make = Effect.gen(function* () {
  const entries = new Map<ThreadId, Entry>();
  const close = Effect.fn("DeviceSimulator.close")(function* (threadId: ThreadId) {
    const entry = entries.get(threadId);
    if (!entry) return;
    entries.delete(threadId);
    yield* Effect.tryPromise({ try: () => entry.session.close(), catch: simulatorError });
  });

  const act = Effect.fn("DeviceSimulator.act")(function* (
    threadId: ThreadId,
    action: DeviceSimulatorAction,
  ) {
    if (action._tag === "close") return yield* close(threadId);
    const now = yield* Clock.currentTimeMillis;
    let entry = entries.get(threadId);
    if (!entry) {
      if (action._tag !== "open") {
        return yield* new DeviceSimulatorError({ message: "Open a website in Devices first." });
      }
      if (entries.size >= MAX_SESSIONS) {
        return yield* new DeviceSimulatorError({
          message: "Close an open device preview to start another.",
        });
      }
      entry = { session: createSimulatorSession(), touchedAt: now, actionCount: 0 };
      entries.set(threadId, entry);
    }
    const current = entry;
    current.touchedAt = now;
    const actionCount = ++current.actionCount;
    yield* Effect.tryPromise({
      try: () =>
        runAction(current.session, action).finally(() => {
          if (
            current.actionCount === actionCount &&
            entries.get(threadId) === current &&
            !current.session.state().open
          ) {
            entries.delete(threadId);
          }
        }),
      catch: simulatorError,
    });
  });

  const capture = Effect.fn("DeviceSimulator.capture")(function* (threadId: ThreadId) {
    const entry = entries.get(threadId);
    if (!entry) return EMPTY_FRAME;
    const result = yield* Effect.tryPromise({
      try: () => {
        entry.frame ??= entry.session.frame().finally(() => {
          entry.frame = undefined;
        });
        return entry.frame;
      },
      catch: simulatorError,
    });
    if (result) entry.touchedAt = yield* Clock.currentTimeMillis;
    return result ? { ...result, models: deviceProfiles } : EMPTY_FRAME;
  });

  const snapshot = Effect.fn("DeviceSimulator.snapshot")(function* (
    threadId: ThreadId,
    includeDiagnostics?: boolean,
  ) {
    const entry = entries.get(threadId);
    if (!entry)
      return yield* new DeviceSimulatorError({ message: "Open a website in Devices first." });
    entry.touchedAt = yield* Clock.currentTimeMillis;
    const details = yield* Effect.tryPromise({
      try: () => entry.session.snapshot(includeDiagnostics),
      catch: simulatorError,
    });
    return yield* encodeSnapshot(details).pipe(Effect.mapError(simulatorError));
  });

  const screenshot = Effect.fn("DeviceSimulator.screenshot")(function* (
    threadId: ThreadId,
    scale?: "css" | "device",
  ) {
    const entry = entries.get(threadId);
    if (!entry)
      return yield* new DeviceSimulatorError({ message: "Open a website in Devices first." });
    entry.touchedAt = yield* Clock.currentTimeMillis;
    return yield* Effect.tryPromise({
      try: () => entry.session.capture(scale),
      catch: simulatorError,
    });
  });

  yield* Effect.addFinalizer(() =>
    Effect.forEach(entries.keys(), (threadId) => close(threadId).pipe(Effect.ignore), {
      concurrency: "unbounded",
      discard: true,
    }),
  );
  yield* Effect.gen(function* () {
    const cutoff = (yield* Clock.currentTimeMillis) - IDLE_MS;
    yield* Effect.forEach(
      entries,
      ([threadId, entry]) =>
        entry.touchedAt < cutoff ? close(threadId).pipe(Effect.ignore) : Effect.void,
      { discard: true },
    );
  }).pipe(Effect.repeat(Schedule.spaced("30 seconds")), Effect.forkScoped);

  return {
    profiles: { models: deviceProfiles, defaultModel: defaultDevice },
    act,
    close,
    snapshot,
    screenshot,
    watch: (threadId: ThreadId) =>
      Stream.concat(
        Stream.fromEffect(capture(threadId).pipe(Effect.orElseSucceed(() => EMPTY_FRAME))),
        Stream.fromEffectRepeat(
          Effect.sleep("250 millis").pipe(
            Effect.andThen(capture(threadId)),
            Effect.orElseSucceed(() => EMPTY_FRAME),
          ),
        ),
      ).pipe(
        Stream.changesWith(
          (left, right) =>
            left.jpeg === right.jpeg &&
            left.url === right.url &&
            JSON.stringify(left.profile) === JSON.stringify(right.profile),
        ),
      ),
  };
});

export class DeviceSimulator extends Context.Service<
  DeviceSimulator,
  Effect.Success<typeof make>
>()("t3/deviceSimulator/DeviceSimulator") {}

export const layer = Layer.effect(DeviceSimulator, make);
