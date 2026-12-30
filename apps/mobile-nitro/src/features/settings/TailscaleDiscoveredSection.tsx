import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  tailscaleDiscoveredStatusLabel,
  tailscalePeerPathLabel,
} from "@t3tools/client-runtime/tailscale";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  TailscaleDiscoveredEnvironment,
  TailscaleDiscoveryResult,
} from "@t3tools/contracts/tailscale";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { connectTailscale, tailscaleCommands } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";

/** Discovers other same-user Tailscale hosts through a connected T3 Code environment. */
export function TailscaleDiscoveredSection({
  discoveryEnvironmentId,
  savedEnvironmentIds,
}: {
  readonly discoveryEnvironmentId: EnvironmentId | null;
  readonly savedEnvironmentIds: ReadonlySet<EnvironmentId>;
}) {
  const m = useMessages();
  const [discovery, setDiscovery] = useState<TailscaleDiscoveryResult | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadedEnvironmentId, setLoadedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);

  const refresh = async () => {
    if (discoveryEnvironmentId === null) return;
    setRefreshing(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      tailscaleCommands.discoverPeers,
      discoveryEnvironmentId,
    );
    if (result._tag === "Success") {
      setDiscovery(result.value);
    }
    setLoadedEnvironmentId(discoveryEnvironmentId);
    setRefreshing(false);
  };

  useEffect(() => {
    if (discoveryEnvironmentId === null) return;
    let cancelled = false;
    void runAtomCommand(
      appAtomRegistry,
      tailscaleCommands.discoverPeers,
      discoveryEnvironmentId,
    ).then((result) => {
      if (cancelled) return;
      if (result._tag === "Success") {
        setDiscovery(result.value);
      }
      setLoadedEnvironmentId(discoveryEnvironmentId);
    });
    return () => {
      cancelled = true;
    };
  }, [discoveryEnvironmentId]);

  if (discoveryEnvironmentId === null) return null;

  const loading = refreshing || loadedEnvironmentId !== discoveryEnvironmentId;
  const peers = (discovery?.environments ?? []).filter(
    (peer) => !peer.environmentId || !savedEnvironmentIds.has(peer.environmentId),
  );

  if (!loading && peers.length === 0) return null;

  const connectPeer = async (peer: TailscaleDiscoveredEnvironment) => {
    const host = peer.httpBaseUrl ?? peer.ipv4 ?? peer.dnsName;
    if (!host) return;
    setConnectingId(peer.nodeId);
    const result = await runAtomCommand(appAtomRegistry, connectTailscale, {
      host,
      ...(peer.environmentId ? { expectedEnvironmentId: peer.environmentId } : {}),
    });
    setConnectingId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const err = squashAtomCommandFailure(result);
      void showAlert(
        mNow(msg("Could not connect")),
        errorDisplayMessage(err, mNow) ??
          (err instanceof Error ? err.message : mNow(msg("Could not connect over Tailscale."))),
      );
    }
  };

  return (
    <GroupedSection separated title={m(msg("On your Tailscale network"))}>
      {loading && discovery === null ? (
        <GroupedRow icon="network" title={m(msg("Scanning Tailscale network…"))} />
      ) : null}
      {peers.map((peer) => {
        const canConnect = peer.status === "online" && peer.httpBaseUrl !== null;
        const subtitle = `${tailscaleDiscoveredStatusLabel(peer, m)}${
          peer.peerOnline ? ` · ${tailscalePeerPathLabel(peer.pathKind, peer.pathDetail, m)}` : ""
        }`;
        return (
          <GroupedRow
            key={peer.nodeId || peer.shortName}
            icon="desktopcomputer"
            title={peer.label ?? peer.shortName}
            subtitle={subtitle}
            detail={
              connectingId === peer.nodeId
                ? m(msg("Connecting…"))
                : canConnect
                  ? m(msg("Connect"))
                  : undefined
            }
            {...(canConnect ? { onPress: () => void connectPeer(peer) } : {})}
          />
        );
      })}
      <GroupedRow
        icon="arrow.clockwise"
        title={loading ? m(msg("Refreshing…")) : m(msg("Refresh Tailscale machines"))}
        {...(loading ? {} : { onPress: () => void refresh() })}
      />
    </GroupedSection>
  );
}
