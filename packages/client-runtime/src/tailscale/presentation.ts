import type {
  TailscaleControlSnapshot,
  TailscaleDiscoveredEnvironment,
  TailscalePeerPathKind,
} from "@t3tools/contracts/tailscale";
import { type M, msg } from "gt-i18n";

export type TailscaleStatusTone = "ready" | "warning" | "offline";

export function tailscaleStatusTone(
  snapshot: TailscaleControlSnapshot | null,
): TailscaleStatusTone {
  if (snapshot === null || !snapshot.installed) return "offline";
  if (snapshot.running) {
    return snapshot.shieldsUp ? "warning" : "ready";
  }
  if (snapshot.needsLogin || snapshot.backendState === "Stopped") {
    return "offline";
  }
  return "warning";
}

export function tailscalePillLabel(snapshot: TailscaleControlSnapshot | null, resolve: M): string {
  if (snapshot === null) return resolve(msg("Tailscale"));
  if (!snapshot.installed) return resolve(msg("Tailscale not installed"));
  if (snapshot.running && snapshot.shieldsUp) {
    return resolve(msg("Tailscale · Incoming blocked"));
  }
  if (snapshot.running) {
    return snapshot.selfName
      ? resolve(msg`Tailscale · ${{ device: snapshot.selfName }}`)
      : resolve(msg("Tailscale"));
  }
  if (snapshot.needsLogin) return resolve(msg("Sign in to Tailscale"));
  if (snapshot.backendState === "Stopped") return resolve(msg("Tailscale disconnected"));
  return resolve(msg("Tailscale"));
}

export function tailscaleStatusHeadline(snapshot: TailscaleControlSnapshot, resolve: M): string {
  if (!snapshot.installed) {
    return resolve(msg("Tailscale is not installed on this computer"));
  }
  const name = snapshot.selfName ?? resolve(msg("this computer"));
  const withIp = snapshot.selfIpv4 ? `${name} (${snapshot.selfIpv4})` : name;
  if (snapshot.running) {
    if (snapshot.shieldsUp) {
      return resolve(msg`Connected as ${{ device: withIp }} · incoming blocked`);
    }
    return resolve(msg`Connected as ${{ device: withIp }}`);
  }
  if (snapshot.needsLogin) {
    return resolve(msg("Sign in required"));
  }
  if (snapshot.backendState === "Stopped") {
    return resolve(msg("Disconnected (Tailscale is stopped)"));
  }
  if (snapshot.backendState.length === 0) {
    return resolve(msg("Unknown Tailscale state"));
  }
  return resolve(msg`Tailscale state: ${{ state: snapshot.backendState }}`);
}

export function tailscaleBlockerMessage(
  snapshot: TailscaleControlSnapshot,
  resolve: M,
): string | null {
  if (!snapshot.installed) {
    return resolve(
      msg(
        "Install Tailscale and sign in with the same account on each computer you want to connect.",
      ),
    );
  }
  if (!snapshot.running && snapshot.shieldsUp) {
    return resolve(
      msg(
        "Tailscale is disconnected and Shields Up is blocking incoming connections. T3 Code needs Tailscale connected with incoming connections allowed.",
      ),
    );
  }
  if (!snapshot.running && snapshot.needsLogin) {
    return resolve(msg("Sign in to Tailscale so T3 Code can reach your other devices."));
  }
  if (!snapshot.running) {
    return resolve(
      msg("Tailscale is disconnected. Connect it so T3 Code can reach your other devices."),
    );
  }
  if (snapshot.shieldsUp) {
    return resolve(
      msg(
        "Shields Up is blocking incoming Tailscale connections, so other devices cannot connect to this one.",
      ),
    );
  }
  return null;
}

export function tailscalePeerPathLabel(
  pathKind: TailscalePeerPathKind,
  pathDetail: string | null,
  resolve: M,
): string {
  switch (pathKind) {
    case "direct":
      return resolve(msg("Direct"));
    case "relay":
      return pathDetail ? resolve(msg`Relay (${{ region: pathDetail }})`) : resolve(msg("Relay"));
    case "unknown":
      return resolve(msg("Tailscale"));
  }
}

export function tailscaleDiscoveredStatusLabel(
  env: TailscaleDiscoveredEnvironment,
  resolve: M,
): string {
  switch (env.status) {
    case "online":
      return resolve(msg("Ready to connect"));
    case "unreachable":
      return resolve(msg("Online on Tailscale · T3 Code not running"));
    case "offline":
      return resolve(msg("Offline"));
  }
}
