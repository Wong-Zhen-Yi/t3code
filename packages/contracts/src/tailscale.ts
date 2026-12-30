import * as Schema from "effect/Schema";

import { AuthAccessTokenResult } from "./auth.ts";
import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ServerDirectEndpoint } from "./server.ts";

export const TailscalePeerPathKind = Schema.Literals(["direct", "relay", "unknown"]);
export type TailscalePeerPathKind = typeof TailscalePeerPathKind.Type;

export const TailscalePeerSummary = Schema.Struct({
  nodeId: Schema.String,
  hostName: Schema.String,
  dnsName: Schema.String,
  shortName: Schema.String,
  os: Schema.String,
  ipv4: Schema.NullOr(Schema.String),
  online: Schema.Boolean,
  pathKind: TailscalePeerPathKind,
  pathDetail: Schema.NullOr(Schema.String),
  lastSeen: Schema.NullOr(Schema.String),
  canHost: Schema.Boolean,
  isSelf: Schema.Boolean,
});
export type TailscalePeerSummary = typeof TailscalePeerSummary.Type;

export const TailscaleControlSnapshot = Schema.Struct({
  installed: Schema.Boolean,
  backendState: Schema.String,
  running: Schema.Boolean,
  needsLogin: Schema.Boolean,
  shieldsUp: Schema.Boolean,
  needsSetup: Schema.Boolean,
  selfName: Schema.NullOr(Schema.String),
  selfIpv4: Schema.NullOr(Schema.String),
  magicDnsName: Schema.NullOr(Schema.String),
  account: Schema.NullOr(Schema.String),
  authUrl: Schema.NullOr(Schema.String),
  health: Schema.Array(Schema.String),
  acceptDns: Schema.NullOr(Schema.Boolean),
  acceptRoutes: Schema.NullOr(Schema.Boolean),
  exitNode: Schema.NullOr(Schema.String),
  exitNodeAllowLan: Schema.NullOr(Schema.Boolean),
  error: Schema.NullOr(Schema.String),
});
export type TailscaleControlSnapshot = typeof TailscaleControlSnapshot.Type;

export const TailscaleTrustedDevice = Schema.Struct({
  nodeId: Schema.String,
  deviceName: Schema.String,
  login: Schema.String,
  approvedAt: Schema.Number,
});
export type TailscaleTrustedDevice = typeof TailscaleTrustedDevice.Type;

export const TailscalePendingDevice = Schema.Struct({
  nodeId: Schema.String,
  deviceName: Schema.String,
  login: Schema.String,
  lastSeen: Schema.Number,
});
export type TailscalePendingDevice = typeof TailscalePendingDevice.Type;

export const TailscaleAccessStatus = Schema.Struct({
  snapshot: TailscaleControlSnapshot,
  tailscaleAccessEnabled: Schema.Boolean,
  requireDeviceApproval: Schema.Boolean,
  trustedDevices: Schema.Array(TailscaleTrustedDevice),
  pendingDevices: Schema.Array(TailscalePendingDevice),
  peers: Schema.Array(TailscalePeerSummary),
});
export type TailscaleAccessStatus = typeof TailscaleAccessStatus.Type;

export const TailscaleControlAction = Schema.Union([
  Schema.Struct({ action: Schema.Literal("refresh") }),
  Schema.Struct({ action: Schema.Literal("configure") }),
  Schema.Struct({ action: Schema.Literal("login") }),
  Schema.Struct({ action: Schema.Literal("logout") }),
  Schema.Struct({ action: Schema.Literal("set-running"), enabled: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("set-shields-up"), enabled: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("set-accept-dns"), enabled: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("set-accept-routes"), enabled: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("set-exit-node-allow-lan"), enabled: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("clear-exit-node") }),
]);
export type TailscaleControlAction = typeof TailscaleControlAction.Type;

export const TailscaleControlResult = Schema.Struct({
  snapshot: TailscaleControlSnapshot,
  note: Schema.NullOr(Schema.String),
  loginUrl: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type TailscaleControlResult = typeof TailscaleControlResult.Type;

export const TailscaleDiscoveredEnvironmentStatus = Schema.Literals([
  "online",
  "offline",
  "unreachable",
]);
export type TailscaleDiscoveredEnvironmentStatus = typeof TailscaleDiscoveredEnvironmentStatus.Type;

export const TailscaleDiscoveredEnvironment = Schema.Struct({
  nodeId: Schema.String,
  shortName: Schema.String,
  hostName: Schema.String,
  dnsName: Schema.String,
  os: Schema.String,
  ipv4: Schema.NullOr(Schema.String),
  peerOnline: Schema.Boolean,
  pathKind: TailscalePeerPathKind,
  pathDetail: Schema.NullOr(Schema.String),
  status: TailscaleDiscoveredEnvironmentStatus,
  environmentId: Schema.NullOr(EnvironmentId),
  label: Schema.NullOr(Schema.String),
  httpBaseUrl: Schema.NullOr(Schema.String),
  wsBaseUrl: Schema.NullOr(Schema.String),
  serverVersion: Schema.NullOr(Schema.String),
  tailscaleAuthSupported: Schema.Boolean,
});
export type TailscaleDiscoveredEnvironment = typeof TailscaleDiscoveredEnvironment.Type;

export const TailscaleDiscoveryResult = Schema.Struct({
  snapshot: TailscaleControlSnapshot,
  environments: Schema.Array(TailscaleDiscoveredEnvironment),
});
export type TailscaleDiscoveryResult = typeof TailscaleDiscoveryResult.Type;

export const TailscaleAuthBootstrapRequest = Schema.Struct({
  client_label: Schema.optionalKey(TrimmedNonEmptyString),
  client_device_type: Schema.optionalKey(
    Schema.Literals(["desktop", "mobile", "tablet", "bot", "unknown"]),
  ),
  client_os: Schema.optionalKey(TrimmedNonEmptyString),
});
export type TailscaleAuthBootstrapRequest = typeof TailscaleAuthBootstrapRequest.Type;

export const TailscaleAuthBootstrapResponse = Schema.Struct({
  ...AuthAccessTokenResult.fields,
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  peerNodeId: Schema.String,
  peerDeviceName: Schema.String,
  directEndpoints: Schema.Array(ServerDirectEndpoint),
});
export type TailscaleAuthBootstrapResponse = typeof TailscaleAuthBootstrapResponse.Type;

export const TailscaleDeviceMutationInput = Schema.Struct({
  device: TrimmedNonEmptyString,
});
export type TailscaleDeviceMutationInput = typeof TailscaleDeviceMutationInput.Type;

export const TailscaleDeviceMutationResult = Schema.Struct({
  ok: Schema.Boolean,
  trustedDevices: Schema.Array(TailscaleTrustedDevice),
  pendingDevices: Schema.Array(TailscalePendingDevice),
});
export type TailscaleDeviceMutationResult = typeof TailscaleDeviceMutationResult.Type;
