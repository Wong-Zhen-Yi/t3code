import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import {
  DEFAULT_T3_TAILSCALE_PORT,
  discoverTailscaleEnvironments,
  executeTailscaleControl,
  ownsTailscalePeer,
  readTailscaleControlSnapshot,
  readTailscaleFullStatus,
  toTailscalePeerSummary,
} from "@t3tools/tailscale";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { deriveServerPaths } from "../config.ts";
import { resolveBaseDir } from "../os-jank.ts";
import * as TailscaleTrustStore from "../tailscale/TailscaleTrustStore.ts";

const encodeUnknownJson = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print machine-readable JSON output."),
  Flag.withDefault(false),
);

const baseDirFlag = Flag.String("base-dir").pipe(
  Flag.withDescription("T3 Code home directory."),
  Flag.optional,
);

const resolveStateDir = Effect.fn("tailscaleCli.resolveStateDir")(function* (
  baseDir: Option.Option<string>,
) {
  const resolvedBase = yield* resolveBaseDir(Option.getOrUndefined(baseDir));
  const paths = yield* deriveServerPaths(resolvedBase, undefined, {
    baseDirIsExplicit: Option.isSome(baseDir),
  });
  return paths.stateDir;
});

const statusSubcommand = Command.make("status", { json: jsonFlag }).pipe(
  Command.withDescription("Show local Tailscale status and preferences."),
  Command.withHandler(({ json }) =>
    Effect.gen(function* () {
      const snapshot = yield* readTailscaleControlSnapshot();
      if (json) {
        yield* Console.log(yield* encodeUnknownJson(snapshot));
        return;
      }
      yield* Console.log(`Installed: ${snapshot.installed ? "yes" : "no"}`);
      yield* Console.log(`State: ${snapshot.backendState || "unknown"}`);
      if (snapshot.selfName) {
        yield* Console.log(
          `Device: ${snapshot.selfName}${snapshot.selfIpv4 ? ` (${snapshot.selfIpv4})` : ""}`,
        );
      }
      if (snapshot.account) yield* Console.log(`Account: ${snapshot.account}`);
      yield* Console.log(`Shields Up: ${snapshot.shieldsUp ? "on (blocking incoming)" : "off"}`);
      if (snapshot.exitNode) yield* Console.log(`Exit node: ${snapshot.exitNode}`);
      if (snapshot.error) yield* Console.log(`Error: ${snapshot.error}`);
    }),
  ),
);

const configureSubcommand = Command.make("configure", { json: jsonFlag }).pipe(
  Command.withDescription("Configure Tailscale for T3 Code (connect and turn off Shields Up)."),
  Command.withHandler(({ json }) =>
    Effect.gen(function* () {
      const result = yield* executeTailscaleControl({ action: "configure" });
      if (json) {
        yield* Console.log(yield* encodeUnknownJson(result));
        return;
      }
      if (result.note) yield* Console.log(result.note);
      if (result.loginUrl) yield* Console.log(`Sign in URL: ${result.loginUrl}`);
      if (result.error) yield* Console.error(`Error: ${result.error}`);
    }),
  ),
);

const loginSubcommand = Command.make("login", { json: jsonFlag }).pipe(
  Command.withDescription("Sign in to Tailscale."),
  Command.withHandler(({ json }) =>
    Effect.gen(function* () {
      const result = yield* executeTailscaleControl({ action: "login" });
      if (json) {
        yield* Console.log(yield* encodeUnknownJson(result));
        return;
      }
      if (result.note) yield* Console.log(result.note);
      if (result.loginUrl) yield* Console.log(`Sign in URL: ${result.loginUrl}`);
      if (result.error) yield* Console.error(`Error: ${result.error}`);
    }),
  ),
);

const logoutSubcommand = Command.make("logout", { json: jsonFlag }).pipe(
  Command.withDescription("Sign out of Tailscale."),
  Command.withHandler(({ json }) =>
    Effect.gen(function* () {
      const result = yield* executeTailscaleControl({ action: "logout" });
      if (json) {
        yield* Console.log(yield* encodeUnknownJson(result));
        return;
      }
      if (result.note) yield* Console.log(result.note);
      if (result.error) yield* Console.error(`Error: ${result.error}`);
    }),
  ),
);

const discoverSubcommand = Command.make("discover", { json: jsonFlag }).pipe(
  Command.withDescription("Discover same-user Tailscale peers running T3 Code."),
  Command.withHandler(({ json }) =>
    Effect.gen(function* () {
      const result = yield* discoverTailscaleEnvironments({ port: DEFAULT_T3_TAILSCALE_PORT });
      if (json) {
        yield* Console.log(yield* encodeUnknownJson(result));
        return;
      }
      if (result.environments.length === 0) {
        yield* Console.log("No same-user Tailscale host devices found.");
        return;
      }
      for (const env of result.environments) {
        const status =
          env.status === "online"
            ? `T3 online (${env.label ?? env.shortName} · ${env.httpBaseUrl ?? ""})`
            : env.status === "unreachable"
              ? "peer online (T3 not reachable)"
              : "offline";
        yield* Console.log(`- ${env.shortName} [${env.ipv4 ?? "no IP"}]: ${status}`);
      }
    }),
  ),
);

const peersSubcommand = Command.make("peers", { json: jsonFlag }).pipe(
  Command.withDescription("List untagged same-user Tailscale devices."),
  Command.withHandler(({ json }) =>
    Effect.gen(function* () {
      const status = yield* readTailscaleFullStatus({ includePeers: true }).pipe(Effect.option);
      if (Option.isNone(status)) {
        yield* Console.error("Could not read Tailscale status.");
        return;
      }
      const peers = status.value.peers
        .filter((peer) => ownsTailscalePeer(status.value.self, peer))
        .map(toTailscalePeerSummary);
      if (json) {
        yield* Console.log(yield* encodeUnknownJson(peers));
        return;
      }
      for (const peer of peers) {
        yield* Console.log(
          `- ${peer.shortName} (${peer.ipv4 ?? "no IP"}, ${peer.os || "unknown"}) · ${peer.online ? peer.pathKind : "offline"} [${peer.nodeId}]`,
        );
      }
    }),
  ),
);

const shieldsUpSubcommand = Command.make("shields-up", {
  state: Argument.Literals("state", ["on", "off", "true", "false"]),
}).pipe(
  Command.withDescription("Turn Tailscale Shields Up on or off."),
  Command.withHandler(({ state }) =>
    Effect.gen(function* () {
      const enabled = state === "on" || state === "true";
      const result = yield* executeTailscaleControl({ action: "set-shields-up", enabled });
      if (result.error) yield* Console.error(`Error: ${result.error}`);
      else yield* Console.log(`Shields Up is now ${enabled ? "on" : "off"}.`);
    }),
  ),
);

const trustListSubcommand = Command.make("list", { baseDir: baseDirFlag, json: jsonFlag }).pipe(
  Command.withDescription("List approved and pending Tailscale devices."),
  Command.withHandler(({ baseDir, json }) =>
    Effect.gen(function* () {
      const stateDir = yield* resolveStateDir(baseDir);
      const store = yield* TailscaleTrustStore.makeInDir(stateDir);
      const data = yield* store.read;
      if (json) {
        yield* Console.log(yield* encodeUnknownJson(data));
        return;
      }
      yield* Console.log(`Pending (${data.pending.length}):`);
      for (const item of data.pending) {
        yield* Console.log(`  - ${item.deviceName} [${item.nodeId}]`);
      }
      yield* Console.log(`Approved (${data.approved.length}):`);
      for (const item of data.approved) {
        yield* Console.log(`  - ${item.deviceName} [${item.nodeId}]`);
      }
    }),
  ),
);

const trustApproveSubcommand = Command.make("approve", {
  device: Argument.String("device"),
  baseDir: baseDirFlag,
}).pipe(
  Command.withDescription("Approve a pending or same-user Tailscale device."),
  Command.withHandler(({ device, baseDir }) =>
    Effect.gen(function* () {
      const stateDir = yield* resolveStateDir(baseDir);
      const store = yield* TailscaleTrustStore.makeInDir(stateDir);
      const approved = yield* store.approve(device);
      if (approved) {
        yield* Console.log(`Approved ${approved.deviceName} [${approved.nodeId}].`);
        return;
      }
      const status = yield* readTailscaleFullStatus({ includePeers: true }).pipe(Effect.option);
      const query = device.trim().toLowerCase();
      const matched = Option.isSome(status)
        ? status.value.peers.find(
            (peer) =>
              ownsTailscalePeer(status.value.self, peer) &&
              (peer.id.toLowerCase() === query ||
                peer.shortName.toLowerCase() === query ||
                peer.hostName.toLowerCase() === query),
          )
        : undefined;
      if (!matched) {
        yield* Console.error(`No pending or same-user Tailscale device matching '${device}'.`);
        return;
      }
      const saved = yield* store.approveDevice({
        nodeId: matched.id,
        deviceName: matched.shortName || matched.hostName,
        login: "",
      });
      yield* Console.log(`Approved ${saved.deviceName} [${saved.nodeId}].`);
    }),
  ),
);

const trustRevokeSubcommand = Command.make("revoke", {
  device: Argument.String("device"),
  baseDir: baseDirFlag,
}).pipe(
  Command.withDescription("Revoke an approved Tailscale device."),
  Command.withHandler(({ device, baseDir }) =>
    Effect.gen(function* () {
      const stateDir = yield* resolveStateDir(baseDir);
      const store = yield* TailscaleTrustStore.makeInDir(stateDir);
      const removed = yield* store.revoke(device);
      if (removed) {
        yield* Console.log(`Revoked ${removed.deviceName} [${removed.nodeId}].`);
      } else {
        yield* Console.error(`No approved Tailscale device matching '${device}'.`);
      }
    }),
  ),
);

const trustDismissSubcommand = Command.make("dismiss", {
  device: Argument.String("device"),
  baseDir: baseDirFlag,
}).pipe(
  Command.withDescription("Dismiss a pending Tailscale approval request."),
  Command.withHandler(({ device, baseDir }) =>
    Effect.gen(function* () {
      const stateDir = yield* resolveStateDir(baseDir);
      const store = yield* TailscaleTrustStore.makeInDir(stateDir);
      const dismissed = yield* store.dismissPending(device);
      if (dismissed) {
        yield* Console.log(`Dismissed pending device '${device}'.`);
      } else {
        yield* Console.error(`No pending Tailscale device matching '${device}'.`);
      }
    }),
  ),
);

const trustSubcommand = Command.make("trust").pipe(
  Command.withDescription("Manage per-device Tailscale approval on this host."),
  Command.withSubcommands([
    trustListSubcommand,
    trustApproveSubcommand,
    trustRevokeSubcommand,
    trustDismissSubcommand,
  ]),
);

export const tailscaleCommand = Command.make("tailscale").pipe(
  Command.withDescription(
    "Inspect and control Tailscale networking, peer discovery, and device trust.",
  ),
  Command.withSubcommands([
    statusSubcommand,
    configureSubcommand,
    loginSubcommand,
    logoutSubcommand,
    discoverSubcommand,
    peersSubcommand,
    shieldsUpSubcommand,
    trustSubcommand,
  ]),
);
