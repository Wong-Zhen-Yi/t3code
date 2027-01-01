import { DeviceSimulatorAction, DeviceSimulatorError } from "@t3tools/contracts/deviceSimulator";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DeviceSimulator } from "../../deviceSimulator/DeviceSimulator.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Invocation from "../McpInvocationContext.ts";
import * as Access from "../McpToolAccess.ts";

const dependencies = [
  DeviceSimulator,
  Invocation.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];
const failure = Schema.Union([DeviceSimulatorError, OrchestratorMcpFailure]);

const List = Tool.make("device_list", {
  description: "List iPhone website preview profiles available in this thread's Devices panel.",
  parameters: Schema.Struct({ prefix: Schema.optionalKey(Schema.String) }),
  success: Schema.Struct({ models: Schema.Array(Schema.String), defaultModel: Schema.String }),
  failure,
  dependencies,
})
  .annotate(Tool.Title, "List iPhone profiles")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);

const Open = Tool.make("device_open", {
  description:
    "Open an HTTP or HTTPS website in this thread's WebKit iPhone preview. Localhost is the T3 environment. Choose an optional iPhone model from device_list.",
  parameters: Schema.Struct(DeviceSimulatorAction.cases.open.fields).mapFields(
    ({ _tag, ...fields }) => fields,
  ),
  success: Schema.Struct({}),
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Open iPhone website preview")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);

const Act = Tool.make("device_act", {
  description:
    "Interact with the thread's website preview. Send one action such as tap at CSS viewport coordinates, type, press, scroll, navigate, configure, or close. Use device_snapshot to inspect the current page.",
  parameters: Schema.Struct({ action: DeviceSimulatorAction }),
  success: Schema.Struct({}),
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Control iPhone website preview")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);

const Snapshot = Tool.make("device_snapshot", {
  description:
    "Read the current website URL, title, iPhone geometry, accessibility tree, console messages, and network errors from the thread's device preview.",
  parameters: Schema.Struct({ includeDiagnostics: Schema.optionalKey(Schema.Boolean) }),
  success: Schema.Struct({ snapshot: Schema.String }),
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Inspect iPhone website preview")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);

export const Screenshot = Tool.make("device_screenshot", {
  description: "Take a PNG screenshot of the current iPhone website preview.",
  parameters: Schema.Struct({ scale: Schema.optionalKey(Schema.Literals(["css", "device"])) }),
  success: Schema.Struct({
    screenshot: Schema.Struct({
      mimeType: Schema.Literal("image/png"),
      width: Schema.Number,
      height: Schema.Number,
      data: Schema.String,
    }),
  }),
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Capture iPhone website preview")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);

const requireDevice = Invocation.requireThreadMcpCapability("device").pipe(
  Effect.mapError((error) => new DeviceSimulatorError({ message: error.message })),
);

export const toolkit = Toolkit.make(List, Open, Act, Snapshot);
export const screenshotToolkit = Toolkit.make(Screenshot);
export const allTools = Toolkit.make(List, Open, Act, Snapshot, Screenshot);

export const screenshotLayer = Access.toLayer(screenshotToolkit, {
  device_screenshot: Access.readsAsCaller(
    Effect.fn("DeviceSimulatorToolkit.screenshot")(function* ({ scale }) {
      const { thread } = yield* requireDevice;
      return { screenshot: yield* (yield* DeviceSimulator).screenshot(thread.threadId, scale) };
    }),
  ),
});

export const layer = Access.toLayer(toolkit, {
  device_list: Access.readsAsCaller(
    Effect.fn("DeviceSimulatorToolkit.list")(function* ({ prefix }) {
      yield* requireDevice;
      const profiles = (yield* DeviceSimulator).profiles;
      return prefix
        ? {
            ...profiles,
            models: profiles.models.filter((model) =>
              model.toLowerCase().startsWith(prefix.toLowerCase()),
            ),
          }
        : profiles;
    }),
  ),
  device_open: Access.actsAsCaller(
    Effect.fn("DeviceSimulatorToolkit.open")(function* (input) {
      const { thread } = yield* requireDevice;
      yield* (yield* DeviceSimulator).act(thread.threadId, { ...input, _tag: "open" });
      return {};
    }),
  ),
  device_act: Access.actsAsCaller(
    Effect.fn("DeviceSimulatorToolkit.act")(function* ({ action }) {
      const { thread } = yield* requireDevice;
      yield* (yield* DeviceSimulator).act(thread.threadId, action);
      return {};
    }),
  ),
  device_snapshot: Access.readsAsCaller(
    Effect.fn("DeviceSimulatorToolkit.snapshot")(function* ({ includeDiagnostics }) {
      const { thread } = yield* requireDevice;
      const snapshot = yield* (yield* DeviceSimulator).snapshot(
        thread.threadId,
        includeDiagnostics,
      );
      return { snapshot };
    }),
  ),
});
