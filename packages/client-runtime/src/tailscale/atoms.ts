import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TailscaleControlAction } from "@t3tools/contracts/tailscale";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Atom from "effect/reactivity/Atom";

import * as ConnectionOnboarding from "../connection/onboarding.ts";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import { createRuntimeCommand } from "../state/runtime.ts";
import {
  approveEnvironmentTailscaleDevice,
  discoverEnvironmentTailscalePeers,
  dismissEnvironmentTailscaleDevice,
  fetchEnvironmentTailscaleStatus,
  revokeEnvironmentTailscaleDevice,
  runEnvironmentTailscaleControl,
} from "./client.ts";

type TailscaleRuntime<R, E> = Atom.AtomRuntime<
  | ConnectionOnboarding.ConnectionOnboarding
  | EnvironmentRegistry.EnvironmentRegistry
  | HttpClient.HttpClient
  | R,
  E
>;

export function createTailscaleCommands<R, E>(runtime: TailscaleRuntime<R, E>) {
  const registerTailscale = createRuntimeCommand(runtime, {
    label: "tailscale:register",
    execute: (input: ConnectionOnboarding.TailscaleConnectionInput) =>
      ConnectionOnboarding.ConnectionOnboarding.pipe(
        Effect.flatMap((onboarding) => onboarding.registerTailscale(input)),
      ),
  });

  const fetchStatus = createRuntimeCommand(runtime, {
    label: "tailscale:fetch-status",
    execute: (environmentId: EnvironmentId) => fetchEnvironmentTailscaleStatus(environmentId),
  });

  const runControl = createRuntimeCommand(runtime, {
    label: "tailscale:run-control",
    execute: (input: {
      readonly environmentId: EnvironmentId;
      readonly action: TailscaleControlAction;
    }) => runEnvironmentTailscaleControl(input.environmentId, input.action),
  });

  const discoverPeers = createRuntimeCommand(runtime, {
    label: "tailscale:discover-peers",
    execute: (environmentId: EnvironmentId) => discoverEnvironmentTailscalePeers(environmentId),
  });

  const approveDevice = createRuntimeCommand(runtime, {
    label: "tailscale:approve-device",
    execute: (input: { readonly environmentId: EnvironmentId; readonly device: string }) =>
      approveEnvironmentTailscaleDevice(input.environmentId, input.device),
  });

  const revokeDevice = createRuntimeCommand(runtime, {
    label: "tailscale:revoke-device",
    execute: (input: { readonly environmentId: EnvironmentId; readonly device: string }) =>
      revokeEnvironmentTailscaleDevice(input.environmentId, input.device),
  });

  const dismissDevice = createRuntimeCommand(runtime, {
    label: "tailscale:dismiss-device",
    execute: (input: { readonly environmentId: EnvironmentId; readonly device: string }) =>
      dismissEnvironmentTailscaleDevice(input.environmentId, input.device),
  });

  return {
    registerTailscale,
    fetchStatus,
    runControl,
    discoverPeers,
    approveDevice,
    revokeDevice,
    dismissDevice,
  };
}
