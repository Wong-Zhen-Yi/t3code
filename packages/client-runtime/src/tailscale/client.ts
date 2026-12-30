import { msg } from "gt-i18n";
import type { AuthClientPresentationMetadata } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TailscaleControlAction } from "@t3tools/contracts/tailscale";
import * as Effect from "effect/Effect";

import * as EnvironmentRegistry from "../connection/registry.ts";
import { environmentEndpointUrl, normalizeHttpBaseUrl } from "../environment/endpoint.ts";
import { translatableMessage } from "../errors/translatable.ts";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
  RemoteEnvironmentAuthFetchError,
  type RemoteEnvironmentRequestError,
} from "../rpc/http.ts";
import { executeConnectedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";

export const DEFAULT_TAILSCALE_T3_PORT = 3773;
const DEFAULT_TAILSCALE_REQUEST_TIMEOUT_MS = 10_000;
const TAILSCALE_CONTROL_TIMEOUT_MS = 20_000;
const TAILSCALE_DISCOVER_TIMEOUT_MS = 15_000;

type ConnectedTailscaleHttpRequest<A, E, R> = Omit<
  Parameters<typeof executeConnectedEnvironmentHttpRequest<"tailscale", A, E, R>>[0],
  "group"
>;

const runConnectedTailscaleRequest = <A, E, R>(
  environmentId: EnvironmentId,
  input: ConnectedTailscaleHttpRequest<A, E, R>,
) =>
  Effect.flatMap(EnvironmentRegistry.EnvironmentRegistry, (registry) =>
    registry.run(
      environmentId,
      executeConnectedEnvironmentHttpRequest({
        ...input,
        group: "tailscale",
      }),
    ),
  ).pipe(
    Effect.mapError((error): RemoteEnvironmentRequestError => {
      if (error._tag === "EnvironmentNotRegisteredError") {
        return new RemoteEnvironmentAuthFetchError({
          ...translatableMessage(msg("The environment is not connected.")),
          cause: error,
        });
      }
      return error;
    }),
  );

/**
 * Turns a user-typed Tailscale address (`100.64.0.10`, `box.tail1234.ts.net`,
 * `http://100.64.0.10:3773`, `https://box.tail1234.ts.net`) into a normalized HTTP base URL.
 */
export function normalizeTailscaleHostAddress(
  rawHost: string,
  defaultPort: number = DEFAULT_TAILSCALE_T3_PORT,
): string | null {
  const trimmed = rawHost.trim();
  if (trimmed.length === 0) return null;

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed);
  let candidate = trimmed;
  if (!hasScheme) {
    // Strip trailing slashes before checking whether a port was already given.
    const hostPort = trimmed.replace(/\/+$/u, "");
    const isBracketedIpv6 = hostPort.startsWith("[");
    const colonCount = (hostPort.match(/:/gu) ?? []).length;
    const isBareIpv6 = !isBracketedIpv6 && colonCount > 1;
    const hasPort = isBracketedIpv6
      ? /\]:\d+$/u.test(hostPort)
      : !isBareIpv6 && /:\d+$/u.test(hostPort);
    const bareHost = isBareIpv6 ? `[${hostPort}]` : hostPort;
    candidate = hasPort ? `http://${bareHost}` : `http://${bareHost}:${defaultPort}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return normalizeHttpBaseUrl(parsed.origin);
  } catch {
    return null;
  }
}

const clientMetadataFields = (clientMetadata: AuthClientPresentationMetadata | undefined) => {
  const displayOs = clientMetadata?.os;
  return {
    ...(clientMetadata?.label ? { client_label: clientMetadata.label } : {}),
    ...(clientMetadata?.deviceType ? { client_device_type: clientMetadata.deviceType } : {}),
    ...(displayOs && displayOs !== "unknown" && displayOs !== "other"
      ? { client_os: displayOs }
      : {}),
  };
};

/**
 * Authenticates directly against a host's `/api/tailscale/auth` endpoint using Tailscale WireGuard
 * peer identity (`tailscale whois`) and an optional DPoP proof for a renewable 30-day session.
 */
export const authenticateTailscaleHost = Effect.fn(
  "clientRuntime.tailscale.authenticateTailscaleHost",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly clientMetadata?: AuthClientPresentationMetadata;
  readonly dpopProof?: string;
  readonly timeoutMs?: number;
}) {
  const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "tailscale");
  return yield* executeEnvironmentHttpRequest(
    environmentEndpointUrl(input.httpBaseUrl, "/api/tailscale/auth"),
    input.timeoutMs ?? DEFAULT_TAILSCALE_REQUEST_TIMEOUT_MS,
    client.auth({
      headers: input.dpopProof ? { dpop: input.dpopProof } : {},
      payload: clientMetadataFields(input.clientMetadata),
    }),
  );
});

export const fetchEnvironmentTailscaleStatus = Effect.fn(
  "clientRuntime.tailscale.fetchEnvironmentTailscaleStatus",
)(function* (environmentId: EnvironmentId) {
  return yield* runConnectedTailscaleRequest(environmentId, {
    method: "GET",
    url: (urls) => urls.status(),
    timeoutMs: DEFAULT_TAILSCALE_REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) => client.status({ headers }),
  });
});

export const runEnvironmentTailscaleControl = Effect.fn(
  "clientRuntime.tailscale.runEnvironmentTailscaleControl",
)(function* (environmentId: EnvironmentId, action: TailscaleControlAction) {
  return yield* runConnectedTailscaleRequest(environmentId, {
    method: "POST",
    url: (urls) => urls.control(),
    timeoutMs: TAILSCALE_CONTROL_TIMEOUT_MS,
    request: ({ client, headers }) => client.control({ headers, payload: action }),
  });
});

export const discoverEnvironmentTailscalePeers = Effect.fn(
  "clientRuntime.tailscale.discoverEnvironmentTailscalePeers",
)(function* (environmentId: EnvironmentId) {
  return yield* runConnectedTailscaleRequest(environmentId, {
    method: "GET",
    url: (urls) => urls.discover(),
    timeoutMs: TAILSCALE_DISCOVER_TIMEOUT_MS,
    request: ({ client, headers }) => client.discover({ headers }),
  });
});

export const approveEnvironmentTailscaleDevice = Effect.fn(
  "clientRuntime.tailscale.approveEnvironmentTailscaleDevice",
)(function* (environmentId: EnvironmentId, device: string) {
  return yield* runConnectedTailscaleRequest(environmentId, {
    method: "POST",
    url: (urls) => urls.approveDevice(),
    timeoutMs: DEFAULT_TAILSCALE_REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) => client.approveDevice({ headers, payload: { device } }),
  });
});

export const revokeEnvironmentTailscaleDevice = Effect.fn(
  "clientRuntime.tailscale.revokeEnvironmentTailscaleDevice",
)(function* (environmentId: EnvironmentId, device: string) {
  return yield* runConnectedTailscaleRequest(environmentId, {
    method: "POST",
    url: (urls) => urls.revokeDevice(),
    timeoutMs: DEFAULT_TAILSCALE_REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) => client.revokeDevice({ headers, payload: { device } }),
  });
});

export const dismissEnvironmentTailscaleDevice = Effect.fn(
  "clientRuntime.tailscale.dismissEnvironmentTailscaleDevice",
)(function* (environmentId: EnvironmentId, device: string) {
  return yield* runConnectedTailscaleRequest(environmentId, {
    method: "POST",
    url: (urls) => urls.dismissDevice(),
    timeoutMs: DEFAULT_TAILSCALE_REQUEST_TIMEOUT_MS,
    request: ({ client, headers }) => client.dismissDevice({ headers, payload: { device } }),
  });
});
