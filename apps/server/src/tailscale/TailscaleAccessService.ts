import type { AuthClientMetadata } from "@t3tools/contracts/auth";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import type {
  TailscaleAccessStatus,
  TailscaleAuthBootstrapResponse,
  TailscaleControlAction,
  TailscaleControlResult,
  TailscaleDeviceMutationResult,
  TailscaleDiscoveryResult,
} from "@t3tools/contracts/tailscale";
import {
  DEFAULT_T3_TAILSCALE_PORT,
  TailscalePeerRejectedError,
  type TailscaleAuthorizedPeer,
  buildTailscaleControlSnapshot,
  discoverTailscaleEnvironments,
  executeTailscaleControl,
  isTailscaleIpAddress,
  makeTailscaleWhoisAuthorizer,
  normalizeTailscaleRemoteIp,
  ownsTailscalePeer,
  readTailscaleFullStatus,
  readTailscalePrefs,
  toTailscalePeerSummary,
} from "@t3tools/tailscale";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TailscaleTrustStore from "./TailscaleTrustStore.ts";

export class TailscaleAccessDisabledError extends Schema.TaggedError<TailscaleAccessDisabledError>()(
  "TailscaleAccessDisabledError",
  {},
) {
  override get message(): string {
    return "Tailscale access is disabled on this host.";
  }
}

export class TailscaleDeviceApprovalPendingError extends Schema.TaggedError<TailscaleDeviceApprovalPendingError>()(
  "TailscaleDeviceApprovalPendingError",
  {
    nodeId: Schema.String,
    deviceName: Schema.String,
  },
) {
  override get message(): string {
    return `Device approval required on this host for '${this.deviceName}'.`;
  }
}

export type TailscalePeerAuthError =
  | TailscaleAccessDisabledError
  | TailscaleDeviceApprovalPendingError
  | TailscalePeerRejectedError
  | TailscaleTrustStore.TailscaleTrustStoreError
  | ServerSettingsError
  | EnvironmentAuth.ServerAuthInternalError
  | EnvironmentAuth.ServerAuthInvalidCredentialError;

function extractRawSocketRemoteIp(
  request: HttpServerRequest.HttpServerRequest,
): string | undefined {
  const source = request.source as
    | {
        readonly remoteAddress?: string | null;
        readonly socket?: { readonly remoteAddress?: string | null };
      }
    | undefined;
  const raw = source?.socket?.remoteAddress ?? source?.remoteAddress;
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  return normalizeTailscaleRemoteIp(raw);
}

const isLoopbackIp = (ip: string): boolean => ip.startsWith("127.") || ip === "::1";

/**
 * Resolves the peer's Tailscale IP for `tailscale whois` authentication: either a direct
 * Tailscale WireGuard socket IP (no forwarding headers), or a loopback Tailscale Serve request
 * carrying `Tailscale-User-Login` + a tailnet `X-Forwarded-For` IP (never Cloudflare).
 */
export function resolveAuthenticTailscalePeerIp(
  request: HttpServerRequest.HttpServerRequest,
): string | null {
  const socketIp = extractRawSocketRemoteIp(request);
  if (!socketIp) return null;

  const hasForwarded =
    request.headers["x-forwarded-for"] !== undefined || request.headers.forwarded !== undefined;

  if (isTailscaleIpAddress(socketIp) && !hasForwarded) {
    return socketIp;
  }

  // Tailscale Serve terminates TLS locally on loopback and forwards the peer's Tailscale IP.
  if (
    isLoopbackIp(socketIp) &&
    request.headers["cf-ray"] === undefined &&
    request.headers["tailscale-user-login"] !== undefined
  ) {
    const forwarded = request.headers["x-forwarded-for"]?.split(",").at(-1)?.trim();
    if (forwarded && isTailscaleIpAddress(forwarded)) {
      return normalizeTailscaleRemoteIp(forwarded);
    }
  }

  return null;
}

// The browser may only request a cookie for this socket's own tailnet origin. A Host
// header, a proxy header or a same-site request from a neighboring app is insufficient.
export function isDirectTailscaleBrowserRequest(request: HttpServerRequest.HttpServerRequest) {
  const source = request.source as
    | { readonly socket?: { readonly localAddress?: string; readonly localPort?: number } }
    | undefined;
  const socket = source?.socket;
  if (!socket?.localAddress || !socket.localPort || request.headers.dpop !== undefined)
    return false;
  const ip = normalizeTailscaleRemoteIp(socket.localAddress);
  if (!isTailscaleIpAddress(ip) || !isTailscaleIpAddress(extractRawSocketRemoteIp(request) ?? ""))
    return false;
  const address = ip.includes(":") ? `[${ip}]` : ip;
  // Node leaves the protocol unset on plain HTTP sockets, including direct WireGuard routes.
  const target = new URL(`${request.protocol ?? "http"}://${address}:${socket.localPort}`);
  return (
    request.headers.host === target.host &&
    request.headers.origin === target.origin &&
    request.headers["x-forwarded-host"] === undefined &&
    request.headers["x-forwarded-proto"] === undefined &&
    request.headers["x-forwarded-for"] === undefined &&
    request.headers.forwarded === undefined
  );
}

export class TailscaleAccessService extends Context.Service<
  TailscaleAccessService,
  {
    readonly authenticateBrowserRequest: (input: {
      readonly request: HttpServerRequest.HttpServerRequest;
      readonly clientMetadata: AuthClientMetadata;
    }) => Effect.Effect<EnvironmentAuth.BootstrapExchangeResult, TailscalePeerAuthError>;
    readonly authenticatePeerRequest: (input: {
      readonly request: HttpServerRequest.HttpServerRequest;
      readonly clientMetadata: AuthClientMetadata;
      readonly proof?: {
        readonly thumbprint: string;
        readonly consume: Effect.Effect<
          void,
          EnvironmentAuth.ServerAuthInvalidCredentialError | EnvironmentAuth.ServerAuthInternalError
        >;
      };
    }) => Effect.Effect<TailscaleAuthBootstrapResponse, TailscalePeerAuthError>;
    readonly getStatus: Effect.Effect<
      TailscaleAccessStatus,
      TailscaleTrustStore.TailscaleTrustStoreError
    >;
    readonly runControl: (action: TailscaleControlAction) => Effect.Effect<TailscaleControlResult>;
    readonly discoverEnvironments: Effect.Effect<TailscaleDiscoveryResult>;
    readonly approveDevice: (
      device: string,
    ) => Effect.Effect<TailscaleDeviceMutationResult, TailscaleTrustStore.TailscaleTrustStoreError>;
    readonly revokeDevice: (
      device: string,
    ) => Effect.Effect<
      TailscaleDeviceMutationResult,
      TailscaleTrustStore.TailscaleTrustStoreError | EnvironmentAuth.ServerAuthInternalError
    >;
    readonly dismissPendingDevice: (
      device: string,
    ) => Effect.Effect<TailscaleDeviceMutationResult, TailscaleTrustStore.TailscaleTrustStoreError>;
  }
>()("t3/tailscale/TailscaleAccessService") {}

export const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const httpClient = yield* HttpClient.HttpClient;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const directEndpoints = yield* DirectEndpoints.DirectEndpoints;
  const trustStore = yield* TailscaleTrustStore.TailscaleTrustStore;
  const whoisAuthorizer = yield* makeTailscaleWhoisAuthorizer;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  // A concurrent revocation must either prevent issuance or see the newly issued session.
  const withTrustLock = (yield* Semaphore.make(1)).withPermits(1);

  const authorizePeer = Effect.fn("TailscaleAccessService.authorizePeer")(function* <A>(
    request: HttpServerRequest.HttpServerRequest,
    issue: (peer: TailscaleAuthorizedPeer) => Effect.Effect<A, TailscalePeerAuthError>,
  ) {
    const settings = yield* serverSettings.getSettings;
    if (!settings.tailscaleAccessEnabled || !ManagedLimits.allowsRemoteClients(policy)) {
      return yield* new TailscaleAccessDisabledError();
    }
    const peerIp = resolveAuthenticTailscalePeerIp(request);
    if (peerIp === null) {
      return yield* new TailscalePeerRejectedError({
        reason: "not-tailscale-ip",
        detail: "Connection did not arrive directly over Tailscale.",
      });
    }
    const peer = yield* whoisAuthorizer.authorize(peerIp);
    return yield* withTrustLock(
      Effect.gen(function* () {
        const decision = yield* trustStore.checkPeer(peer, settings.requireTailscaleDeviceApproval);
        if (decision === "pending-approval") {
          return yield* new TailscaleDeviceApprovalPendingError({
            nodeId: peer.nodeId,
            deviceName: peer.deviceName,
          });
        }
        return { peer, session: yield* issue(peer) };
      }),
    );
  });

  const authenticateBrowserRequest: TailscaleAccessService["Service"]["authenticateBrowserRequest"] =
    Effect.fn("TailscaleAccessService.authenticateBrowserRequest")(function* (input) {
      if (!isDirectTailscaleBrowserRequest(input.request)) {
        return yield* new TailscalePeerRejectedError({
          reason: "not-tailscale-ip",
          detail: "A same-origin request over Tailscale is required.",
        });
      }
      const { session } = yield* authorizePeer(input.request, (peer) =>
        serverAuth.issueTailscaleBrowserSession({
          nodeId: peer.nodeId,
          deviceName: peer.deviceName,
          clientMetadata: input.clientMetadata,
        }),
      );
      return session;
    });

  const authenticatePeerRequest: TailscaleAccessService["Service"]["authenticatePeerRequest"] =
    Effect.fn("TailscaleAccessService.authenticatePeerRequest")(function* (input) {
      const { peer, session: token } = yield* authorizePeer(input.request, (verified) =>
        serverAuth.issueTailscalePeerSession({
          nodeId: verified.nodeId,
          deviceName: verified.deviceName,
          clientMetadata: input.clientMetadata,
          ...(input.proof ? { proof: input.proof } : {}),
        }),
      );

      const [descriptor, endpoints] = yield* Effect.all(
        [
          serverEnvironment.getDescriptor,
          directEndpoints.resolveAvailable().pipe(Effect.orElseSucceed(() => [])),
        ],
        { concurrency: 2 },
      );

      return {
        ...token,
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        peerNodeId: peer.nodeId,
        peerDeviceName: peer.deviceName,
        directEndpoints: [...endpoints],
      } satisfies TailscaleAuthBootstrapResponse;
    });

  const getStatus: TailscaleAccessService["Service"]["getStatus"] = Effect.gen(function* () {
    const [fullStatusResult, prefsResult, settings, trust] = yield* Effect.all(
      [
        Effect.result(
          readTailscaleFullStatus({ includePeers: true }).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
        ),
        Effect.result(
          readTailscalePrefs().pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
        ),
        serverSettings.getSettings.pipe(
          Effect.orElseSucceed(() => ({
            tailscaleAccessEnabled: true,
            requireTailscaleDeviceApproval: false,
          })),
        ),
        trustStore.read,
      ],
      { concurrency: 4 },
    );

    const snapshot =
      fullStatusResult._tag === "Success"
        ? buildTailscaleControlSnapshot({
            status: fullStatusResult.success,
            prefs: prefsResult._tag === "Success" ? prefsResult.success : null,
            installed: true,
            error: null,
          })
        : buildTailscaleControlSnapshot({
            status: null,
            prefs: prefsResult._tag === "Success" ? prefsResult.success : null,
            installed: fullStatusResult.failure._tag !== "SpawnError",
            error: fullStatusResult.failure.message,
          });

    const peers =
      fullStatusResult._tag === "Success"
        ? fullStatusResult.success.peers
            .filter((peer) => ownsTailscalePeer(fullStatusResult.success.self, peer))
            .map(toTailscalePeerSummary)
        : [];

    return {
      snapshot,
      tailscaleAccessEnabled: settings.tailscaleAccessEnabled,
      requireDeviceApproval: settings.requireTailscaleDeviceApproval,
      trustedDevices: [...trust.approved],
      pendingDevices: [...trust.pending],
      peers,
    } satisfies TailscaleAccessStatus;
  }).pipe(Effect.withSpan("TailscaleAccessService.getStatus"));

  const runControl: TailscaleAccessService["Service"]["runControl"] = Effect.fn(
    "TailscaleAccessService.runControl",
  )(function* (action) {
    return yield* executeTailscaleControl(action).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
  });

  const discoverEnvironments: TailscaleAccessService["Service"]["discoverEnvironments"] =
    discoverTailscaleEnvironments({ port: DEFAULT_T3_TAILSCALE_PORT }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.withSpan("TailscaleAccessService.discoverEnvironments"),
    );

  const approveDevice: TailscaleAccessService["Service"]["approveDevice"] = Effect.fn(
    "TailscaleAccessService.approveDevice",
  )(function* (device) {
    const approved = yield* trustStore.approve(device);
    let ok = approved !== null;

    // Allow pre-approving any untagged same-user peer reported by `tailscale status`.
    if (!ok) {
      const fullStatus = yield* readTailscaleFullStatus({ includePeers: true }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.option,
      );
      if (fullStatus._tag === "Some") {
        const query = device.trim().toLowerCase();
        const matched = fullStatus.value.peers.find(
          (peer) =>
            ownsTailscalePeer(fullStatus.value.self, peer) &&
            (peer.id.toLowerCase() === query ||
              peer.shortName.toLowerCase() === query ||
              peer.hostName.toLowerCase() === query ||
              peer.dnsName.toLowerCase() === query),
        );
        if (matched !== undefined) {
          yield* trustStore.approveDevice({
            nodeId: matched.id,
            deviceName: matched.shortName || matched.hostName,
            login: "",
          });
          ok = true;
        }
      }
    }

    const trust = yield* trustStore.read;
    return {
      ok,
      trustedDevices: [...trust.approved],
      pendingDevices: [...trust.pending],
    };
  });

  const revokeDevice: TailscaleAccessService["Service"]["revokeDevice"] = Effect.fn(
    "TailscaleAccessService.revokeDevice",
  )(function* (device) {
    const removed = yield* trustStore.revoke(device);
    if (removed !== null) {
      yield* serverAuth.revokeTailscalePeerSessions(removed.nodeId);
    }
    const trust = yield* trustStore.read;
    return {
      ok: removed !== null,
      trustedDevices: [...trust.approved],
      pendingDevices: [...trust.pending],
    };
  }, withTrustLock);

  const dismissPendingDevice: TailscaleAccessService["Service"]["dismissPendingDevice"] = Effect.fn(
    "TailscaleAccessService.dismissPendingDevice",
  )(function* (device) {
    const ok = yield* trustStore.dismissPending(device);
    const trust = yield* trustStore.read;
    return {
      ok,
      trustedDevices: [...trust.approved],
      pendingDevices: [...trust.pending],
    };
  });

  return TailscaleAccessService.of({
    authenticateBrowserRequest,
    authenticatePeerRequest,
    getStatus,
    runControl,
    discoverEnvironments,
    approveDevice,
    revokeDevice,
    dismissPendingDevice,
  });
});

export const layer = Layer.effect(TailscaleAccessService, make);
