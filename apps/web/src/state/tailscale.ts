import { createTailscaleCommands } from "@t3tools/client-runtime/tailscale";

import { connectionAtomRuntime } from "../connection/runtime";

export const tailscaleCommands = createTailscaleCommands(connectionAtomRuntime);
