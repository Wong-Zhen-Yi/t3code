import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createDeviceSimulatorAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    frames: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:device-simulator:frames",
      tag: WS_METHODS.subscribeDeviceSimulator,
      idleTtlMs: 0,
    }),
    act: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:device-simulator:act",
      tag: WS_METHODS.deviceSimulatorAct,
      scheduler: createAtomCommandScheduler(),
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.threadId]),
      },
    }),
  };
}
