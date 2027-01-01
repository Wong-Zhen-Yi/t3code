import { DesktopLaunchOnStartupStateSchema } from "@t3tools/contracts/ipc";
import * as Schema from "effect/Schema";

import { launchOnStartup } from "../../app/DesktopLaunchOnStartup.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const getLaunchOnStartup = makeIpcMethod({
  channel: IpcChannels.GET_LAUNCH_ON_STARTUP_CHANNEL,
  payload: Schema.Void,
  result: DesktopLaunchOnStartupStateSchema,
  handler: () => launchOnStartup(),
});

export const setLaunchOnStartup = makeIpcMethod({
  channel: IpcChannels.SET_LAUNCH_ON_STARTUP_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopLaunchOnStartupStateSchema,
  handler: (enabled) => launchOnStartup(enabled),
});
