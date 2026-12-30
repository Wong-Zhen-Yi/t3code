import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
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
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import {
  connectTailscale as connectTailscaleAtom,
  tailscaleCommands,
} from "../../connection/onboarding";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";

/** Discovers other same-user Tailscale hosts through a connected T3 Code environment. */
export function TailscaleDiscoveredSection({
  discoveryEnvironmentId,
  savedEnvironmentIds,
}: {
  readonly discoveryEnvironmentId: EnvironmentId | null;
  readonly savedEnvironmentIds: ReadonlySet<EnvironmentId>;
}) {
  const gt = useGT();
  const m = useMessages();
  const discoverPeers = useAtomCommand(tailscaleCommands.discoverPeers, { reportFailure: false });
  const connectTailscale = useAtomCommand(connectTailscaleAtom, { reportFailure: false });

  const [discovery, setDiscovery] = useState<TailscaleDiscoveryResult | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadedEnvironmentId, setLoadedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);

  const refresh = async () => {
    if (discoveryEnvironmentId === null) return;
    setRefreshing(true);
    const result = await discoverPeers(discoveryEnvironmentId);
    if (result._tag === "Success") {
      setDiscovery(result.value);
    }
    setLoadedEnvironmentId(discoveryEnvironmentId);
    setRefreshing(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discovers same-user Tailscale peers from the connected environment
  useEffect(() => {
    if (discoveryEnvironmentId === null) return;
    let cancelled = false;
    void discoverPeers(discoveryEnvironmentId).then((result) => {
      if (cancelled) return;
      if (result._tag === "Success") {
        setDiscovery(result.value);
      }
      setLoadedEnvironmentId(discoveryEnvironmentId);
    });
    return () => {
      cancelled = true;
    };
  }, [discoverPeers, discoveryEnvironmentId]);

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
    const result = await connectTailscale({
      host,
      ...(peer.environmentId ? { expectedEnvironmentId: peer.environmentId } : {}),
    });
    setConnectingId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const err = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not connect`,
        errorDisplayMessage(err, m) ??
          (err instanceof Error ? err.message : gt`Could not connect over Tailscale.`),
      );
    }
  };

  return (
    <SettingsSection separated title={gt`On your Tailscale network`}>
      {loading && discovery === null ? (
        <ListRowLayout icon="globe" label={gt`Scanning Tailscale network…`} />
      ) : null}
      {peers.map((peer) => {
        const canConnect = peer.status === "online" && peer.httpBaseUrl !== null;
        const description = `${tailscaleDiscoveredStatusLabel(peer, m)}${
          peer.peerOnline ? ` · ${tailscalePeerPathLabel(peer.pathKind, peer.pathDetail, m)}` : ""
        }`;
        if (!canConnect) {
          return (
            <ListRowLayout
              key={peer.nodeId || peer.shortName}
              icon="desktopcomputer"
              label={peer.label ?? peer.shortName}
              description={description}
            />
          );
        }
        return (
          <ListRow
            key={peer.nodeId || peer.shortName}
            icon="desktopcomputer"
            label={peer.label ?? peer.shortName}
            description={description}
            detail={connectingId === peer.nodeId ? gt`Connecting…` : gt`Connect`}
            onPress={() => void connectPeer(peer)}
          />
        );
      })}
      <ListActionRow
        icon="arrow.clockwise"
        label={loading ? gt`Refreshing…` : gt`Refresh Tailscale machines`}
        disabled={loading}
        onPress={() => void refresh()}
      />
    </SettingsSection>
  );
}
