import { tailscalePillLabel, tailscaleStatusTone } from "@t3tools/client-runtime/tailscale";
import type {
  TailscaleControlSnapshot,
  TailscaleDiscoveredEnvironment,
} from "@t3tools/contracts/tailscale";
import { useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { connectTailscale as connectTailscaleAtom } from "../../connection/onboarding";
import { cn } from "../../lib/utils";
import { useEnvironments, usePrimaryEnvironment } from "../../state/environments";
import { tailscaleCommands } from "../../state/tailscale";
import { useAtomCommand } from "../../state/use-atom-command";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { TailscaleControlDialog } from "./TailscaleControlDialog";

const TONE_DOT_CLASS = {
  ready: "bg-success",
  warning: "bg-warning",
  offline: "bg-destructive",
} as const;

/**
 * Replaces the T3 Connect sidebar sign-in button with a Computer Link-style Tailscale status pill
 * and runs background peer auto-discovery on startup so same-user Tailscale hosts connect
 * automatically.
 */
export function TailscaleSidebarControl() {
  const resolve = useMessages();
  const primaryEnvironment = usePrimaryEnvironment();
  const { environments } = useEnvironments();
  const fetchStatus = useAtomCommand(tailscaleCommands.fetchStatus, { reportFailure: false });
  const discoverPeers = useAtomCommand(tailscaleCommands.discoverPeers, { reportFailure: false });
  const connectTailscale = useAtomCommand(connectTailscaleAtom, { reportFailure: false });

  const [snapshot, setSnapshot] = useState<TailscaleControlSnapshot | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const autoConnectedIdsRef = useRef<Set<string>>(new Set());

  const primaryEnvironmentId = primaryEnvironment?.environmentId ?? null;
  const primaryConnected = primaryEnvironment?.connection.phase === "connected";

  const connectDiscoveredPeers = (discovered: ReadonlyArray<TailscaleDiscoveredEnvironment>) => {
    const knownIds = new Set(environments.map((env) => env.environmentId));
    for (const peer of discovered) {
      if (
        peer.status === "online" &&
        peer.tailscaleAuthSupported &&
        peer.httpBaseUrl !== null &&
        peer.environmentId !== null &&
        !knownIds.has(peer.environmentId) &&
        !autoConnectedIdsRef.current.has(peer.environmentId)
      ) {
        autoConnectedIdsRef.current.add(peer.environmentId);
        void connectTailscale({
          host: peer.httpBaseUrl,
          expectedEnvironmentId: peer.environmentId,
        });
      }
    }
  };

  const refreshAndDiscover = async () => {
    try {
      if (window.desktopBridge?.discoverTailscaleEnvironments) {
        const result = await window.desktopBridge.discoverTailscaleEnvironments();
        setSnapshot(result.snapshot);
        if (result.snapshot.running) {
          connectDiscoveredPeers(result.environments);
        }
        return;
      }
      if (primaryEnvironmentId && primaryConnected) {
        const statusResult = await fetchStatus(primaryEnvironmentId);
        if (statusResult._tag === "Success") {
          setSnapshot(statusResult.value.snapshot);
        }
        const discoveryResult = await discoverPeers(primaryEnvironmentId);
        if (discoveryResult._tag === "Success" && discoveryResult.value.snapshot.running) {
          connectDiscoveredPeers(discoveryResult.value.environments);
        }
      }
    } catch {
      // Tailscale is optional on machines where it is not installed yet.
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls local/primary Tailscale status and discovers peers on startup
  useEffect(() => {
    let cancelled = false;
    const autoConnect = (discovered: ReadonlyArray<TailscaleDiscoveredEnvironment>) => {
      for (const peer of discovered) {
        if (
          peer.status === "online" &&
          peer.tailscaleAuthSupported &&
          peer.httpBaseUrl !== null &&
          peer.environmentId !== null &&
          peer.environmentId !== primaryEnvironmentId &&
          !autoConnectedIdsRef.current.has(peer.environmentId)
        ) {
          autoConnectedIdsRef.current.add(peer.environmentId);
          void connectTailscale({
            host: peer.httpBaseUrl,
            expectedEnvironmentId: peer.environmentId,
          });
        }
      }
    };
    const run = async () => {
      try {
        if (window.desktopBridge?.discoverTailscaleEnvironments) {
          const result = await window.desktopBridge.discoverTailscaleEnvironments();
          if (cancelled) return;
          setSnapshot(result.snapshot);
          if (result.snapshot.running) {
            autoConnect(result.environments);
          }
          return;
        }
        if (primaryEnvironmentId && primaryConnected) {
          const statusResult = await fetchStatus(primaryEnvironmentId);
          if (!cancelled && statusResult._tag === "Success") {
            setSnapshot(statusResult.value.snapshot);
          }
          const discoveryResult = await discoverPeers(primaryEnvironmentId);
          if (
            !cancelled &&
            discoveryResult._tag === "Success" &&
            discoveryResult.value.snapshot.running
          ) {
            autoConnect(discoveryResult.value.environments);
          }
        }
      } catch {
        // Tailscale is optional on machines where it is not installed yet.
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [connectTailscale, discoverPeers, fetchStatus, primaryConnected, primaryEnvironmentId]);

  const tone = tailscaleStatusTone(snapshot);
  const label = tailscalePillLabel(snapshot, resolve);

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={() => setDialogOpen(true)}>
            <span className={cn("size-2 shrink-0 rounded-full", TONE_DOT_CLASS[tone])} />
            <span className="truncate">{label}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <TailscaleControlDialog
        open={dialogOpen}
        onOpenChange={(nextOpen) => {
          setDialogOpen(nextOpen);
          if (!nextOpen) void refreshAndDiscover();
        }}
        environmentId={window.desktopBridge?.runTailscaleControl ? null : primaryEnvironmentId}
        onSnapshotChange={setSnapshot}
      />
    </>
  );
}
