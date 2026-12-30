import {
  tailscaleDiscoveredStatusLabel,
  tailscalePeerPathLabel,
} from "@t3tools/client-runtime/tailscale";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  TailscaleDiscoveredEnvironment,
  TailscaleDiscoveryResult,
} from "@t3tools/contracts/tailscale";
import { T, useGT, useMessages } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { connectTailscale as connectTailscaleAtom } from "../../connection/onboarding";
import type { EnvironmentPresentation } from "../../state/environments";
import { tailscaleCommands } from "../../state/tailscale";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../settings/itemRows";
import { SettingsSection } from "../settings/settingsLayout";

export function TailscaleDiscoveredEnvironmentsSection({
  primaryEnvironmentId,
  savedEnvironments,
}: {
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly savedEnvironments: ReadonlyArray<EnvironmentPresentation>;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const discoverRemote = useAtomCommand(tailscaleCommands.discoverPeers, { reportFailure: false });
  const connectTailscale = useAtomCommand(connectTailscaleAtom, { reportFailure: false });

  const [discovery, setDiscovery] = useState<TailscaleDiscoveryResult | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [connectingId, setConnectingId] = useState<string | null>(null);

  const runDiscoveryRequest = async (): Promise<TailscaleDiscoveryResult | null> => {
    if (window.desktopBridge?.discoverTailscaleEnvironments) {
      return await window.desktopBridge.discoverTailscaleEnvironments();
    }
    if (primaryEnvironmentId) {
      const outcome = await discoverRemote(primaryEnvironmentId);
      if (outcome._tag === "Success") {
        return outcome.value;
      }
    }
    return null;
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      const result = await runDiscoveryRequest();
      if (result !== null) {
        setDiscovery(result);
      }
    } finally {
      setRefreshing(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discovers same-user Tailscale peers on mount
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (window.desktopBridge?.discoverTailscaleEnvironments) {
        return await window.desktopBridge.discoverTailscaleEnvironments();
      }
      if (primaryEnvironmentId) {
        const outcome = await discoverRemote(primaryEnvironmentId);
        if (outcome._tag === "Success") {
          return outcome.value;
        }
      }
      return null;
    };
    void run().then((result) => {
      if (!cancelled && result !== null) {
        setDiscovery(result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [discoverRemote, primaryEnvironmentId]);

  const savedIds = new Set(savedEnvironments.map((env) => env.environmentId));

  const handleConnect = async (peer: TailscaleDiscoveredEnvironment) => {
    const targetHost = peer.httpBaseUrl ?? peer.ipv4 ?? peer.dnsName;
    if (!targetHost) return;
    setConnectingId(peer.nodeId);
    const result = await connectTailscale({
      host: targetHost,
      ...(peer.environmentId ? { expectedEnvironmentId: peer.environmentId } : {}),
    });
    setConnectingId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        const message =
          err instanceof Error
            ? (thrownErrorMessage(err, resolve) ?? err.message)
            : gt`Failed to connect.`;
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not connect to ${{ host: peer.label ?? peer.shortName }}`,
            description: message,
          }),
        );
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Connected over Tailscale`,
      description: gt`${{ host: peer.label ?? peer.shortName }} is saved and will upgrade to LAN automatically when nearby.`,
    });
  };

  const peers = discovery?.environments ?? [];
  const unsavedOrOnline = peers.filter(
    (peer) => !peer.environmentId || !savedIds.has(peer.environmentId),
  );

  if (discovery !== null && !discovery.snapshot.installed) {
    return null;
  }

  return (
    <SettingsSection
      id="tailscale-discovered-environments"
      title={gt`Tailscale machines`}
      description={gt`Your other untagged Tailscale devices. Computers running T3 Code connect automatically without a pairing code.`}
      headerAction={
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          {refreshing ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
          <span>{gt`Refresh`}</span>
        </Button>
      }
    >
      {refreshing && discovery === null ? (
        <div className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
          <T>Scanning Tailscale network…</T>
        </div>
      ) : unsavedOrOnline.length === 0 ? (
        <div className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
          {peers.length > 0 ? (
            <T>All discovered Tailscale computers are already added above.</T>
          ) : discovery && !discovery.snapshot.running ? (
            <T>Sign in to Tailscale to discover your other computers automatically.</T>
          ) : (
            <T>No other Tailscale computers found on this account.</T>
          )}
        </div>
      ) : (
        unsavedOrOnline.map((peer) => {
          const isConnecting = connectingId === peer.nodeId;
          const canConnect = peer.status === "online" && peer.httpBaseUrl !== null;
          return (
            <div key={peer.nodeId || peer.shortName} className={ITEM_ROW_CLASSNAME}>
              <div className={ITEM_ROW_INNER_CLASSNAME}>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        peer.status === "online"
                          ? "bg-success"
                          : peer.status === "unreachable"
                            ? "bg-warning"
                            : "bg-muted-foreground/40",
                      )}
                    />
                    <p className="truncate text-sm font-medium text-foreground">
                      {peer.label ?? peer.shortName}
                    </p>
                    {peer.ipv4 ? (
                      <span className="font-mono text-xs text-muted-foreground">{peer.ipv4}</span>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {tailscaleDiscoveredStatusLabel(peer, resolve)}
                    {peer.peerOnline
                      ? ` · ${tailscalePeerPathLabel(peer.pathKind, peer.pathDetail, resolve)}`
                      : ""}
                  </p>
                </div>
                {canConnect ? (
                  <Button
                    size="xs"
                    disabled={isConnecting}
                    onClick={() => void handleConnect(peer)}
                  >
                    {isConnecting ? gt`Connecting…` : gt`Connect`}
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })
      )}
    </SettingsSection>
  );
}
