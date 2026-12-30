import {
  TailscaleControlAction,
  TailscaleControlResult,
  TailscaleControlSnapshot,
  TailscaleDiscoveryResult,
} from "@t3tools/contracts/tailscale";
import {
  DEFAULT_T3_TAILSCALE_PORT,
  discoverTailscaleEnvironments as discoverEnvironments,
  executeTailscaleControl,
  readTailscaleControlSnapshot,
} from "@t3tools/tailscale";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getTailscaleSnapshot = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_TAILSCALE_SNAPSHOT_CHANNEL,
  payload: Schema.Void,
  result: TailscaleControlSnapshot,
  handler: Effect.fn("desktop.ipc.tailscale.getSnapshot")(function* () {
    return yield* readTailscaleControlSnapshot();
  }),
});

export const runTailscaleControl = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RUN_TAILSCALE_CONTROL_CHANNEL,
  payload: TailscaleControlAction,
  result: TailscaleControlResult,
  handler: Effect.fn("desktop.ipc.tailscale.runControl")(function* (action) {
    return yield* executeTailscaleControl(action);
  }),
});

export const discoverTailscaleEnvironments = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.DISCOVER_TAILSCALE_ENVIRONMENTS_CHANNEL,
  payload: Schema.Void,
  result: TailscaleDiscoveryResult,
  handler: Effect.fn("desktop.ipc.tailscale.discoverEnvironments")(function* () {
    return yield* discoverEnvironments({ port: DEFAULT_T3_TAILSCALE_PORT });
  }),
});
