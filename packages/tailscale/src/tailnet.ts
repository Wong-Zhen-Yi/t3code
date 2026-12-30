import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import type {
  TailscaleControlAction,
  TailscaleControlResult,
  TailscaleControlSnapshot,
  TailscaleDiscoveredEnvironment,
  TailscaleDiscoveryResult,
  TailscalePeerSummary,
} from "@t3tools/contracts/tailscale";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { isTailscaleIpv4Address } from "./tailscale.ts";

export const DEFAULT_T3_TAILSCALE_PORT = 3773;

const CLI_READ_TIMEOUT = Duration.millis(3_500);
const CLI_WRITE_TIMEOUT = Duration.seconds(15);
const CLI_LOGIN_WAIT = Duration.seconds(5);
const CLI_KILL_GRACE = Duration.millis(500);
const PEER_PROBE_TIMEOUT = Duration.millis(2_500);
const WHOIS_CACHE_TTL_MS = 30_000;

// Standalone Tailscale.app on macOS rejects concurrent CLI calls over NEVPN IPC.
const macosCliSemaphore = Semaphore.makeUnsafe(1);

const MOBILE_OS_SET = new Set(["android", "ios", "ipados", "tvos"]);

export interface TailscaleNodeInfo {
  readonly id: string;
  readonly hostName: string;
  readonly dnsName: string;
  readonly shortName: string;
  readonly os: string;
  readonly userId: number;
  readonly tailscaleIps: readonly string[];
  readonly ipv4: string | null;
  readonly online: boolean;
  readonly relay: string;
  readonly curAddr: string;
  readonly tags: readonly string[];
  readonly lastSeen: string | null;
  readonly isSelf: boolean;
}

export interface TailscaleFullStatus {
  readonly backendState: string;
  readonly authUrl: string | null;
  readonly health: readonly string[];
  readonly self: TailscaleNodeInfo;
  readonly peers: readonly TailscaleNodeInfo[];
}

export interface TailscalePrefsInfo {
  readonly wantRunning: boolean;
  readonly loggedOut: boolean;
  readonly shieldsUp: boolean;
  readonly corpDns: boolean;
  readonly routeAll: boolean;
  readonly exitNode: string | null;
  readonly exitNodeAllowLanAccess: boolean;
  readonly operatorUser: string;
  readonly account: string | null;
}

export interface TailscaleAuthorizedPeer {
  readonly nodeId: string;
  readonly deviceName: string;
  readonly login: string;
  readonly userId: number;
}

export class TailscalePeerRejectedError extends Schema.TaggedError<TailscalePeerRejectedError>()(
  "TailscalePeerRejectedError",
  {
    reason: Schema.Literals([
      "not-tailscale-ip",
      "not-running",
      "tagged-device",
      "different-user",
      "whois-failed",
    ]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export function sanitizeTailscaleLabel(value: string): string {
  return value.replace(/[\x00-\x1f\x7f]/gu, "?");
}

export function isTailscaleIpv6Address(address: string): boolean {
  const normalized = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, "");
  return normalized.startsWith("fd7a:115c:a1e0:");
}

export function isTailscaleIpAddress(address: string): boolean {
  const stripped = address.trim().replace(/^::ffff:/iu, "");
  return isTailscaleIpv4Address(stripped) || isTailscaleIpv6Address(stripped);
}

export function normalizeTailscaleRemoteIp(address: string): string {
  return address
    .trim()
    .replace(/^::ffff:/iu, "")
    .replace(/^\[|\]$/gu, "");
}

export function ownsTailscalePeer(self: TailscaleNodeInfo, peer: TailscaleNodeInfo): boolean {
  return self.userId !== 0 && peer.userId === self.userId && peer.tags.length === 0;
}

export function canTailscalePeerHost(peer: TailscaleNodeInfo): boolean {
  return !MOBILE_OS_SET.has(peer.os.trim().toLowerCase());
}

export function toTailscalePeerSummary(node: TailscaleNodeInfo): TailscalePeerSummary {
  const pathKind = node.curAddr.length > 0 ? "direct" : node.relay.length > 0 ? "relay" : "unknown";
  const pathDetail =
    node.curAddr.length > 0 ? node.curAddr : node.relay.length > 0 ? node.relay : null;
  return {
    nodeId: node.id,
    hostName: node.hostName,
    dnsName: node.dnsName,
    shortName: node.shortName,
    os: node.os,
    ipv4: node.ipv4,
    online: node.online,
    pathKind,
    pathDetail,
    lastSeen: node.lastSeen,
    canHost: canTailscalePeerHost(node),
    isSelf: node.isSelf,
  };
}

export function extractTailscaleLoginUrl(text: string): string | null {
  for (const rawToken of text.split(/\s+/u)) {
    const trimmed = rawToken.replace(/^["'<>()]+|["'<>().,;]+$/gu, "");
    if (trimmed.startsWith("https://")) {
      return trimmed;
    }
  }
  return null;
}

const collectStreamText = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<string, E> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

export const resolveTailscaleExecutable = Effect.fn("tailscale.resolveTailscaleExecutable")(
  function* () {
    const platform = yield* HostProcess.Platform;
    const env = yield* HostProcess.Environment;
    const fs = yield* Effect.serviceOption(FileSystem.FileSystem);

    const fileExists = (candidate: string) =>
      Option.isSome(fs)
        ? fs.value.exists(candidate).pipe(Effect.orElseSucceed(() => false))
        : Effect.succeed(false);

    if (platform === "win32") {
      const roots = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"]].filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      );
      for (const root of roots) {
        const candidate = `${root}\\Tailscale\\tailscale.exe`;
        if (yield* fileExists(candidate)) {
          return candidate;
        }
      }
      return "tailscale.exe";
    }

    if (platform === "darwin") {
      const candidates = [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/opt/homebrew/bin/tailscale",
        "/usr/local/bin/tailscale",
        ...(env.HOME ? [`${env.HOME}/Applications/Tailscale.app/Contents/MacOS/Tailscale`] : []),
      ];
      for (const candidate of candidates) {
        if (yield* fileExists(candidate)) {
          return candidate;
        }
      }
      return "tailscale";
    }

    for (const candidate of [
      "/usr/bin/tailscale",
      "/usr/local/bin/tailscale",
      "/snap/bin/tailscale",
    ]) {
      if (yield* fileExists(candidate)) {
        return candidate;
      }
    }
    return "tailscale";
  },
);

interface CliRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

const runTailscaleCliRaw = Effect.fn("tailscale.runTailscaleCliRaw")(function* (
  args: readonly string[],
  timeout: Duration.Duration,
): Effect.fn.Return<
  CliRunResult,
  { readonly _tag: "SpawnError" | "TimeoutError" | "OutputError"; readonly message: string },
  ChildProcessSpawner.ChildProcessSpawner
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const executable = yield* resolveTailscaleExecutable();

  const run = Effect.gen(function* () {
    const command = ChildProcess.make(executable, [...args], {
      forceKillAfter: CLI_KILL_GRACE,
      ...(platform === "darwin" ? { env: { TAILSCALE_BE_CLI: "1" }, extendEnv: true } : {}),
    });
    const child = yield* spawner.spawn(command).pipe(
      Effect.mapError((cause) => ({
        _tag: "SpawnError" as const,
        message: `Could not run Tailscale (${String(cause)})`,
      })),
      Effect.catchDefect((cause) =>
        Effect.fail({
          _tag: "SpawnError" as const,
          message: `Could not run Tailscale (${String(cause)})`,
        }),
      ),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectStreamText(child.stdout),
        collectStreamText(child.stderr),
        child.exitCode.pipe(Effect.map(Number)),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError((cause) => ({
        _tag: "OutputError" as const,
        message: `Could not read Tailscale output (${String(cause)})`,
      })),
    );
    return { stdout, stderr, exitCode };
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail({
          _tag: "TimeoutError" as const,
          message: `tailscale ${args[0] ?? ""} timed out`,
        }),
    }),
  );

  return platform === "darwin" ? yield* macosCliSemaphore.withPermit(run) : yield* run;
});

function parseNodeRecord(raw: unknown, isSelf: boolean): TailscaleNodeInfo {
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const id = typeof record.ID === "string" ? sanitizeTailscaleLabel(record.ID) : "";
  const hostName =
    typeof record.HostName === "string" ? sanitizeTailscaleLabel(record.HostName.trim()) : "";
  const rawDnsName = typeof record.DNSName === "string" ? record.DNSName.trim() : "";
  const dnsName = sanitizeTailscaleLabel(rawDnsName.replace(/\.$/u, ""));
  const firstDnsLabel = dnsName.split(".")[0]?.trim() ?? "";
  const shortName = firstDnsLabel.length > 0 ? firstDnsLabel : hostName;
  const os = typeof record.OS === "string" ? sanitizeTailscaleLabel(record.OS.trim()) : "";
  const userId =
    typeof record.UserID === "number" && Number.isFinite(record.UserID) ? record.UserID : 0;
  const tailscaleIps = Array.isArray(record.TailscaleIPs)
    ? record.TailscaleIPs.filter((value): value is string => typeof value === "string")
    : [];
  const ipv4 = tailscaleIps.find((ip) => isTailscaleIpv4Address(ip)) ?? null;
  const online = record.Online === true;
  const relay = typeof record.Relay === "string" ? sanitizeTailscaleLabel(record.Relay.trim()) : "";
  const curAddr =
    typeof record.CurAddr === "string" ? sanitizeTailscaleLabel(record.CurAddr.trim()) : "";
  const tags = Array.isArray(record.Tags)
    ? record.Tags.filter((value): value is string => typeof value === "string" && value.length > 0)
    : [];
  const rawLastSeen = typeof record.LastSeen === "string" ? record.LastSeen.trim() : "";
  const lastSeen = rawLastSeen.length > 0 && !rawLastSeen.startsWith("0001-") ? rawLastSeen : null;

  return {
    id,
    hostName,
    dnsName,
    shortName,
    os,
    userId,
    tailscaleIps,
    ipv4,
    online,
    relay,
    curAddr,
    tags,
    lastSeen,
    isSelf,
  };
}

export function parseTailscaleFullStatus(rawJson: string): TailscaleFullStatus | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const backendState = typeof record.BackendState === "string" ? record.BackendState : "";
  const rawAuthUrl = typeof record.AuthURL === "string" ? record.AuthURL.trim() : "";
  const authUrl = rawAuthUrl.length > 0 ? rawAuthUrl : null;
  const health = Array.isArray(record.Health)
    ? record.Health.filter((value): value is string => typeof value === "string")
    : [];
  const self = parseNodeRecord(record.Self, true);
  const peersRecord =
    typeof record.Peer === "object" && record.Peer !== null && !Array.isArray(record.Peer)
      ? (record.Peer as Record<string, unknown>)
      : {};
  const peers = Object.values(peersRecord).map((entry) => parseNodeRecord(entry, false));

  return {
    backendState,
    authUrl,
    health,
    self,
    peers,
  };
}

export function parseTailscalePrefs(rawJson: string): TailscalePrefsInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const exitNodeIp = typeof record.ExitNodeIP === "string" ? record.ExitNodeIP.trim() : "";
  const exitNodeId = typeof record.ExitNodeID === "string" ? record.ExitNodeID.trim() : "";
  const exitNode = exitNodeIp.length > 0 ? exitNodeIp : exitNodeId.length > 0 ? exitNodeId : null;
  const config =
    typeof record.Config === "object" && record.Config !== null && !Array.isArray(record.Config)
      ? (record.Config as Record<string, unknown>)
      : null;
  const userProfile =
    config &&
    typeof config.UserProfile === "object" &&
    config.UserProfile !== null &&
    !Array.isArray(config.UserProfile)
      ? (config.UserProfile as Record<string, unknown>)
      : null;
  const loginName = typeof userProfile?.LoginName === "string" ? userProfile.LoginName.trim() : "";
  const displayName =
    typeof userProfile?.DisplayName === "string" ? userProfile.DisplayName.trim() : "";
  const account = loginName.length > 0 ? loginName : displayName.length > 0 ? displayName : null;

  return {
    wantRunning: record.WantRunning === true,
    loggedOut: record.LoggedOut === true,
    shieldsUp: record.ShieldsUp === true,
    corpDns: record.CorpDNS === true,
    routeAll: record.RouteAll === true,
    exitNode,
    exitNodeAllowLanAccess: record.ExitNodeAllowLANAccess === true,
    operatorUser: typeof record.OperatorUser === "string" ? record.OperatorUser : "",
    account,
  };
}

export const readTailscaleFullStatus = Effect.fn("tailscale.readTailscaleFullStatus")(
  function* (options?: { readonly includePeers?: boolean }) {
    const args =
      options?.includePeers === false
        ? ["status", "--json", "--peers=false"]
        : ["status", "--json"];
    const result = yield* runTailscaleCliRaw(args, CLI_READ_TIMEOUT);
    if (result.exitCode !== 0) {
      const detail = (
        result.stderr.trim() ||
        result.stdout.trim() ||
        `exit ${result.exitCode}`
      ).slice(0, 300);
      return yield* Effect.fail({ _tag: "ExitError" as const, message: detail });
    }
    const parsed = parseTailscaleFullStatus(result.stdout);
    if (parsed === null) {
      return yield* Effect.fail({
        _tag: "ParseError" as const,
        message: "Unexpected `tailscale status --json` output.",
      });
    }
    return parsed;
  },
);

export const readTailscalePrefs = Effect.fn("tailscale.readTailscalePrefs")(function* () {
  const result = yield* runTailscaleCliRaw(["debug", "prefs"], CLI_READ_TIMEOUT);
  if (result.exitCode !== 0) {
    const detail = (
      result.stderr.trim() ||
      result.stdout.trim() ||
      `exit ${result.exitCode}`
    ).slice(0, 300);
    return yield* Effect.fail({ _tag: "ExitError" as const, message: detail });
  }
  const parsed = parseTailscalePrefs(result.stdout);
  if (parsed === null) {
    return yield* Effect.fail({
      _tag: "ParseError" as const,
      message: "Unexpected `tailscale debug prefs` output.",
    });
  }
  return parsed;
});

export function buildTailscaleControlSnapshot(input: {
  readonly status: TailscaleFullStatus | null;
  readonly prefs: TailscalePrefsInfo | null;
  readonly installed: boolean;
  readonly error: string | null;
}): TailscaleControlSnapshot {
  const status = input.status;
  const prefs = input.prefs;
  const backendState = status?.backendState ?? "";
  const running = backendState === "Running";
  const needsLogin = backendState === "NeedsLogin";
  const shieldsUp = prefs?.shieldsUp === true;
  return {
    installed: input.installed,
    backendState,
    running,
    needsLogin,
    shieldsUp,
    needsSetup: !input.installed || !running || shieldsUp,
    selfName: status?.self.shortName || null,
    selfIpv4: status?.self.ipv4 ?? null,
    magicDnsName: status?.self.dnsName || null,
    account: prefs?.account ?? null,
    authUrl: status?.authUrl ?? null,
    health: status?.health ?? [],
    acceptDns: prefs ? prefs.corpDns : null,
    acceptRoutes: prefs ? prefs.routeAll : null,
    exitNode: prefs?.exitNode ?? null,
    exitNodeAllowLan: prefs ? prefs.exitNodeAllowLanAccess : null,
    error: input.error,
  };
}

export const readTailscaleControlSnapshot = Effect.fn("tailscale.readTailscaleControlSnapshot")(
  function* () {
    const [statusResult, prefsResult] = yield* Effect.all(
      [
        Effect.result(readTailscaleFullStatus({ includePeers: false })),
        Effect.result(readTailscalePrefs()),
      ],
      { concurrency: 2 },
    );

    if (statusResult._tag === "Failure") {
      const installed = statusResult.failure._tag !== "SpawnError";
      return buildTailscaleControlSnapshot({
        status: null,
        prefs: prefsResult._tag === "Success" ? prefsResult.success : null,
        installed,
        error: statusResult.failure.message,
      });
    }

    return buildTailscaleControlSnapshot({
      status: statusResult.success,
      prefs: prefsResult._tag === "Success" ? prefsResult.success : null,
      installed: true,
      error: null,
    });
  },
);

export function parseTailscaleWhoIs(
  rawJson: string,
  expectedOwnerUserId: number,
): Effect.Effect<TailscaleAuthorizedPeer, TailscalePeerRejectedError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return Effect.fail(
      new TailscalePeerRejectedError({
        reason: "whois-failed",
        detail: "Unexpected `tailscale whois --json` output.",
      }),
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return Effect.fail(
      new TailscalePeerRejectedError({
        reason: "whois-failed",
        detail: "Unexpected `tailscale whois --json` payload.",
      }),
    );
  }
  const record = parsed as Record<string, unknown>;
  const node =
    typeof record.Node === "object" && record.Node !== null && !Array.isArray(record.Node)
      ? (record.Node as Record<string, unknown>)
      : null;
  const userProfile =
    typeof record.UserProfile === "object" &&
    record.UserProfile !== null &&
    !Array.isArray(record.UserProfile)
      ? (record.UserProfile as Record<string, unknown>)
      : null;
  if (!node || !userProfile) {
    return Effect.fail(
      new TailscalePeerRejectedError({
        reason: "whois-failed",
        detail: "Incomplete `tailscale whois` response.",
      }),
    );
  }
  const tags = Array.isArray(node.Tags)
    ? node.Tags.filter((value): value is string => typeof value === "string" && value.length > 0)
    : [];
  const computedName =
    typeof node.ComputedName === "string"
      ? sanitizeTailscaleLabel(node.ComputedName.trim())
      : typeof node.Hostinfo === "object" &&
          node.Hostinfo !== null &&
          typeof (node.Hostinfo as Record<string, unknown>).Hostname === "string"
        ? sanitizeTailscaleLabel(String((node.Hostinfo as Record<string, unknown>).Hostname).trim())
        : "tailscale-peer";
  if (tags.length > 0) {
    return Effect.fail(
      new TailscalePeerRejectedError({
        reason: "tagged-device",
        detail: `${computedName} is a tagged Tailscale device, not a personal user device.`,
      }),
    );
  }
  const userId =
    typeof userProfile.ID === "number" && Number.isFinite(userProfile.ID) ? userProfile.ID : 0;
  const login =
    typeof userProfile.LoginName === "string"
      ? sanitizeTailscaleLabel(userProfile.LoginName.trim())
      : "";
  if (expectedOwnerUserId === 0 || userId !== expectedOwnerUserId) {
    return Effect.fail(
      new TailscalePeerRejectedError({
        reason: "different-user",
        detail: `${computedName} belongs to ${login || "another user"}, not this machine's Tailscale user.`,
      }),
    );
  }
  const stableId =
    typeof node.StableID === "string" && node.StableID.trim().length > 0
      ? sanitizeTailscaleLabel(node.StableID.trim())
      : typeof node.ID === "number" || typeof node.ID === "string"
        ? sanitizeTailscaleLabel(String(node.ID))
        : computedName;

  return Effect.succeed({
    nodeId: stableId,
    deviceName: computedName,
    login,
    userId,
  });
}

export const authorizeTailscalePeer = Effect.fn("tailscale.authorizeTailscalePeer")(function* (
  remoteIp: string,
  expectedOwnerUserId?: number,
): Effect.fn.Return<
  TailscaleAuthorizedPeer,
  TailscalePeerRejectedError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  const normalizedIp = normalizeTailscaleRemoteIp(remoteIp);
  if (!isTailscaleIpAddress(normalizedIp)) {
    return yield* new TailscalePeerRejectedError({
      reason: "not-tailscale-ip",
      detail: `Address ${normalizedIp} is not a Tailscale tailnet address.`,
    });
  }
  let ownerId = expectedOwnerUserId;
  if (ownerId === undefined) {
    const localStatus = yield* readTailscaleFullStatus({ includePeers: false }).pipe(
      Effect.mapError(
        (error) =>
          new TailscalePeerRejectedError({
            reason: "not-running",
            detail: `Tailscale status is unavailable: ${error.message}`,
          }),
      ),
    );
    if (localStatus.backendState !== "Running" || localStatus.self.userId === 0) {
      return yield* new TailscalePeerRejectedError({
        reason: "not-running",
        detail: `Tailscale is not connected (${localStatus.backendState || "unknown"}).`,
      });
    }
    ownerId = localStatus.self.userId;
  }

  const whoisResult = yield* runTailscaleCliRaw(
    ["whois", "--json", normalizedIp],
    CLI_READ_TIMEOUT,
  ).pipe(
    Effect.mapError(
      (error) =>
        new TailscalePeerRejectedError({
          reason: "whois-failed",
          detail: error.message,
        }),
    ),
  );
  if (whoisResult.exitCode !== 0) {
    return yield* new TailscalePeerRejectedError({
      reason: "whois-failed",
      detail:
        whoisResult.stderr.trim() ||
        whoisResult.stdout.trim() ||
        `tailscale whois exited with code ${whoisResult.exitCode}`,
    });
  }
  return yield* parseTailscaleWhoIs(whoisResult.stdout, ownerId);
});

interface CachedPeerEntry {
  readonly expiresAtMs: number;
  readonly peer: TailscaleAuthorizedPeer;
}

/**
 * Caches successful `tailscale whois` authorizations by `(ip, ownerUserId)` and coalesces
 * concurrent lookups for the same peer. Failures are never cached.
 */
export const makeTailscaleWhoisAuthorizer = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cacheRef = yield* Ref.make<ReadonlyMap<string, CachedPeerEntry>>(new Map());
  const inFlightRef = yield* Ref.make<
    ReadonlyMap<string, Deferred.Deferred<TailscaleAuthorizedPeer, TailscalePeerRejectedError>>
  >(new Map());

  const authorize = Effect.fn("tailscale.whoisAuthorizer.authorize")(function* (
    remoteIp: string,
    expectedOwnerUserId?: number,
  ): Effect.fn.Return<TailscaleAuthorizedPeer, TailscalePeerRejectedError> {
    const normalizedIp = normalizeTailscaleRemoteIp(remoteIp);
    const cacheKey = `${normalizedIp}|${expectedOwnerUserId ?? "self"}`;
    const now = yield* Clock.currentTimeMillis;

    const cached = (yield* Ref.get(cacheRef)).get(cacheKey);
    if (cached !== undefined && cached.expiresAtMs > now) {
      return cached.peer;
    }

    const existingInFlight = (yield* Ref.get(inFlightRef)).get(cacheKey);
    if (existingInFlight !== undefined) {
      return yield* Deferred.await(existingInFlight);
    }

    const deferred = yield* Deferred.make<TailscaleAuthorizedPeer, TailscalePeerRejectedError>();
    const won = yield* Ref.modify(inFlightRef, (current) => {
      if (current.has(cacheKey)) {
        return [current.get(cacheKey)!, current] as const;
      }
      const next = new Map(current);
      next.set(cacheKey, deferred);
      return [null, next] as const;
    });
    if (won !== null) {
      return yield* Deferred.await(won);
    }

    const result = yield* authorizeTailscalePeer(normalizedIp, expectedOwnerUserId).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.result,
    );

    yield* Ref.update(inFlightRef, (current) => {
      const next = new Map(current);
      next.delete(cacheKey);
      return next;
    });

    if (result._tag === "Success") {
      const expiresAtMs = (yield* Clock.currentTimeMillis) + WHOIS_CACHE_TTL_MS;
      yield* Ref.update(cacheRef, (current) => {
        const next = new Map(current);
        next.set(cacheKey, { expiresAtMs, peer: result.success });
        return next;
      });
      yield* Deferred.succeed(deferred, result.success);
      return result.success;
    }

    yield* Deferred.fail(deferred, result.failure);
    return yield* result.failure;
  });

  return { authorize };
});

const startTailscaleLogin = Effect.fn("tailscale.startTailscaleLogin")(function* () {
  const result = yield* runTailscaleCliRaw(["login"], CLI_LOGIN_WAIT).pipe(Effect.result);
  if (result._tag === "Success") {
    const combined = `${result.success.stdout}\n${result.success.stderr}`;
    const url = extractTailscaleLoginUrl(combined);
    if (url !== null) {
      return { loginUrl: url, error: null as string | null };
    }
    if (result.success.exitCode !== 0) {
      return {
        loginUrl: null,
        error: combined.trim() || `tailscale login exited with code ${result.success.exitCode}`,
      };
    }
    return { loginUrl: null, error: null as string | null };
  }
  if (result.failure._tag === "TimeoutError") {
    // `tailscale login` blocks until the browser flow finishes; read AuthURL from status.
    const status = yield* readTailscaleFullStatus({ includePeers: false }).pipe(Effect.option);
    return {
      loginUrl: Option.isSome(status) ? status.value.authUrl : null,
      error: null as string | null,
    };
  }
  return { loginUrl: null, error: result.failure.message };
});

const runTailscaleWrite = Effect.fn("tailscale.runTailscaleWrite")(function* (
  args: readonly string[],
) {
  const result = yield* runTailscaleCliRaw(args, CLI_WRITE_TIMEOUT).pipe(Effect.result);
  if (result._tag === "Failure") {
    return result.failure.message;
  }
  if (result.success.exitCode !== 0) {
    return (
      result.success.stderr.trim() ||
      result.success.stdout.trim() ||
      `tailscale ${args.join(" ")} exited with code ${result.success.exitCode}`
    );
  }
  return null;
});

export const executeTailscaleControl = Effect.fn("tailscale.executeTailscaleControl")(function* (
  action: TailscaleControlAction,
): Effect.fn.Return<TailscaleControlResult, never, ChildProcessSpawner.ChildProcessSpawner> {
  let note: string | null = null;
  let loginUrl: string | null = null;
  let error: string | null = null;

  switch (action.action) {
    case "refresh":
      break;
    case "configure": {
      const before = yield* readTailscaleControlSnapshot();
      if (before.shieldsUp) {
        error = yield* runTailscaleWrite(["set", "--shields-up=false"]);
      }
      if (error === null) {
        if (before.needsLogin) {
          const login = yield* startTailscaleLogin();
          loginUrl = login.loginUrl;
          error = login.error;
          if (error === null) {
            note = "Opened Tailscale sign-in. Refresh after completing sign-in.";
          }
        } else if (!before.running) {
          error = yield* runTailscaleWrite(["up"]);
        }
      }
      // If prefs were unreadable before `up`, double-check Shields Up now.
      if (error === null && before.acceptDns === null) {
        const afterPrefs = yield* readTailscalePrefs().pipe(Effect.option);
        if (Option.isSome(afterPrefs) && afterPrefs.value.shieldsUp) {
          error = yield* runTailscaleWrite(["set", "--shields-up=false"]);
        }
      }
      if (error === null && note === null) {
        note = "Tailscale is configured for T3 Code.";
      }
      break;
    }
    case "login": {
      const login = yield* startTailscaleLogin();
      loginUrl = login.loginUrl;
      error = login.error;
      if (error === null) {
        note = "Started Tailscale sign-in. Refresh once signed in.";
      }
      break;
    }
    case "logout": {
      error = yield* runTailscaleWrite(["logout"]);
      if (error === null) note = "Signed out of Tailscale.";
      break;
    }
    case "set-running": {
      error = yield* runTailscaleWrite([action.enabled ? "up" : "down"]);
      if (error === null) {
        note = action.enabled ? "Connected Tailscale." : "Disconnected Tailscale.";
      }
      break;
    }
    case "set-shields-up": {
      error = yield* runTailscaleWrite(["set", `--shields-up=${action.enabled}`]);
      break;
    }
    case "set-accept-dns": {
      error = yield* runTailscaleWrite(["set", `--accept-dns=${action.enabled}`]);
      break;
    }
    case "set-accept-routes": {
      error = yield* runTailscaleWrite(["set", `--accept-routes=${action.enabled}`]);
      break;
    }
    case "set-exit-node-allow-lan": {
      error = yield* runTailscaleWrite(["set", `--exit-node-allow-lan-access=${action.enabled}`]);
      break;
    }
    case "clear-exit-node": {
      error = yield* runTailscaleWrite(["set", "--exit-node="]);
      if (error === null) note = "Turned off the exit node.";
      break;
    }
  }

  const snapshot = yield* readTailscaleControlSnapshot();
  if (loginUrl === null && !snapshot.running && snapshot.authUrl !== null) {
    loginUrl = snapshot.authUrl;
  }

  return {
    snapshot,
    note,
    loginUrl,
    error,
  };
});

const probePeerT3Descriptor = Effect.fn("tailscale.probePeerT3Descriptor")(function* (
  httpBaseUrl: string,
): Effect.fn.Return<ExecutionEnvironmentDescriptor | null, never, HttpClient.HttpClient> {
  const client = yield* HttpClient.HttpClient;
  return yield* Effect.gen(function* () {
    const response = yield* client.execute(
      HttpClientRequest.get(new URL("/.well-known/t3/environment", httpBaseUrl).toString()),
    );
    const ok = yield* HttpClientResponse.filterStatusOk(response);
    return yield* HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)(ok);
  }).pipe(
    Effect.timeoutOption(PEER_PROBE_TIMEOUT),
    Effect.map((result) => Option.getOrNull(result)),
    Effect.orElseSucceed(() => null),
  );
});

export const discoverTailscaleEnvironments = Effect.fn("tailscale.discoverTailscaleEnvironments")(
  function* (options?: {
    readonly port?: number;
  }): Effect.fn.Return<
    TailscaleDiscoveryResult,
    never,
    ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient
  > {
    const port = options?.port ?? DEFAULT_T3_TAILSCALE_PORT;
    const [fullStatusResult, prefsResult] = yield* Effect.all(
      [
        Effect.result(readTailscaleFullStatus({ includePeers: true })),
        Effect.result(readTailscalePrefs()),
      ],
      { concurrency: 2 },
    );

    if (fullStatusResult._tag === "Failure") {
      const snapshot = buildTailscaleControlSnapshot({
        status: null,
        prefs: prefsResult._tag === "Success" ? prefsResult.success : null,
        installed: fullStatusResult.failure._tag !== "SpawnError",
        error: fullStatusResult.failure.message,
      });
      return { snapshot, environments: [] };
    }

    const fullStatus = fullStatusResult.success;
    const snapshot = buildTailscaleControlSnapshot({
      status: fullStatus,
      prefs: prefsResult._tag === "Success" ? prefsResult.success : null,
      installed: true,
      error: null,
    });

    if (!snapshot.running) {
      return { snapshot, environments: [] };
    }

    const ownedHostPeers = fullStatus.peers.filter(
      (peer) => ownsTailscalePeer(fullStatus.self, peer) && canTailscalePeerHost(peer),
    );

    const environments = yield* Effect.forEach(
      ownedHostPeers,
      Effect.fn("tailscale.probePeer")(function* (peer) {
        const summary = toTailscalePeerSummary(peer);
        const ipBaseUrl = peer.ipv4 ? `http://${peer.ipv4}:${port}` : null;
        const httpsBaseUrl = peer.dnsName ? `https://${peer.dnsName}` : null;

        if (!peer.online) {
          return {
            nodeId: summary.nodeId,
            shortName: summary.shortName,
            hostName: summary.hostName,
            dnsName: summary.dnsName,
            os: summary.os,
            ipv4: summary.ipv4,
            peerOnline: false,
            pathKind: summary.pathKind,
            pathDetail: summary.pathDetail,
            status: "offline",
            environmentId: null,
            label: null,
            httpBaseUrl: ipBaseUrl ?? httpsBaseUrl,
            wsBaseUrl: ipBaseUrl
              ? `ws://${peer.ipv4}:${port}`
              : httpsBaseUrl
                ? `wss://${peer.dnsName}`
                : null,
            serverVersion: null,
            tailscaleAuthSupported: false,
          } satisfies TailscaleDiscoveredEnvironment;
        }

        // Probe direct Tailscale IP first (WireGuard encrypted, works without Tailscale Serve),
        // falling back to Tailscale Serve HTTPS if MagicDNS is configured.
        let matchedBaseUrl: string | null = null;
        let descriptor: ExecutionEnvironmentDescriptor | null = null;

        if (ipBaseUrl !== null) {
          descriptor = yield* probePeerT3Descriptor(ipBaseUrl);
          if (descriptor !== null) {
            matchedBaseUrl = ipBaseUrl;
          }
        }
        if (descriptor === null && httpsBaseUrl !== null) {
          descriptor = yield* probePeerT3Descriptor(httpsBaseUrl);
          if (descriptor !== null) {
            matchedBaseUrl = httpsBaseUrl;
          }
        }

        if (descriptor !== null && matchedBaseUrl !== null) {
          const url = new URL(matchedBaseUrl);
          const wsProtocol = url.protocol === "https:" ? "wss:" : "ws:";
          const wsBaseUrl = `${wsProtocol}//${url.host}`;
          return {
            nodeId: summary.nodeId,
            shortName: summary.shortName,
            hostName: summary.hostName,
            dnsName: summary.dnsName,
            os: summary.os,
            ipv4: summary.ipv4,
            peerOnline: true,
            pathKind: summary.pathKind,
            pathDetail: summary.pathDetail,
            status: "online",
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            httpBaseUrl: matchedBaseUrl,
            wsBaseUrl,
            serverVersion: descriptor.serverVersion,
            tailscaleAuthSupported: descriptor.capabilities.tailscaleAuth === true,
          } satisfies TailscaleDiscoveredEnvironment;
        }

        return {
          nodeId: summary.nodeId,
          shortName: summary.shortName,
          hostName: summary.hostName,
          dnsName: summary.dnsName,
          os: summary.os,
          ipv4: summary.ipv4,
          peerOnline: true,
          pathKind: summary.pathKind,
          pathDetail: summary.pathDetail,
          status: "unreachable",
          environmentId: null,
          label: null,
          httpBaseUrl: ipBaseUrl ?? httpsBaseUrl,
          wsBaseUrl: ipBaseUrl
            ? `ws://${peer.ipv4}:${port}`
            : httpsBaseUrl
              ? `wss://${peer.dnsName}`
              : null,
          serverVersion: null,
          tailscaleAuthSupported: false,
        } satisfies TailscaleDiscoveredEnvironment;
      }),
      { concurrency: 8 },
    );

    // Sort online T3 hosts first, then unreachable online peers, then offline peers.
    const rank = (status: TailscaleDiscoveredEnvironment["status"]) =>
      status === "online" ? 0 : status === "unreachable" ? 1 : 2;
    environments.sort(
      (a, b) => rank(a.status) - rank(b.status) || a.shortName.localeCompare(b.shortName),
    );

    return { snapshot, environments };
  },
);
