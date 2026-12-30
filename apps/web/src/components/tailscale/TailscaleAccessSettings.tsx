import { tailscaleStatusHeadline, tailscaleStatusTone } from "@t3tools/client-runtime/tailscale";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TailscaleAccessStatus } from "@t3tools/contracts/tailscale";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { tailscaleCommands } from "../../state/tailscale";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../settings/itemRows";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { TailscaleControlDialog } from "./TailscaleControlDialog";

const TONE_DOT_CLASS = {
  ready: "bg-success",
  warning: "bg-warning",
  offline: "bg-destructive",
} as const;

export function TailscaleAccessSettings({
  environmentId,
  environmentLabel,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const fetchStatus = useAtomCommand(tailscaleCommands.fetchStatus, { reportFailure: false });
  const approveDevice = useAtomCommand(tailscaleCommands.approveDevice, { reportFailure: false });
  const revokeDevice = useAtomCommand(tailscaleCommands.revokeDevice, { reportFailure: false });
  const dismissDevice = useAtomCommand(tailscaleCommands.dismissDevice, { reportFailure: false });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });

  const [status, setStatus] = useState<TailscaleAccessStatus | null>(null);
  const [loadedEnvironmentId, setLoadedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [controlDialogOpen, setControlDialogOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads host Tailscale access & device trust state when environment changes
  useEffect(() => {
    let cancelled = false;
    void fetchStatus(environmentId).then((result) => {
      if (cancelled) return;
      setLoadedEnvironmentId(environmentId);
      if (result._tag === "Success") {
        setStatus(result.value);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, fetchStatus]);

  const loading = loadedEnvironmentId !== environmentId;

  const handleToggleSetting = async (
    key: "tailscaleAccessEnabled" | "requireTailscaleDeviceApproval",
    enabled: boolean,
  ) => {
    setSavingKey(key);
    const result = await updateSettings({
      environmentId,
      input: { patch: { [key]: enabled } },
    });
    setSavingKey(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update Tailscale setting`,
            description: err instanceof Error ? err.message : gt`An error occurred.`,
          }),
        );
      }
      return;
    }
    setStatus((current) =>
      current === null
        ? current
        : {
            ...current,
            ...(key === "tailscaleAccessEnabled"
              ? { tailscaleAccessEnabled: enabled }
              : { requireDeviceApproval: enabled }),
          },
    );
  };

  const handleDeviceAction = async (kind: "approve" | "revoke" | "dismiss", device: string) => {
    setSavingKey(`${kind}:${device}`);
    const command =
      kind === "approve" ? approveDevice : kind === "revoke" ? revokeDevice : dismissDevice;
    const result = await command({ environmentId, device });
    setSavingKey(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update Tailscale device`,
            description: err instanceof Error ? err.message : gt`An error occurred.`,
          }),
        );
      }
      return;
    }
    setStatus((current) =>
      current === null
        ? current
        : {
            ...current,
            trustedDevices: result.value.trustedDevices,
            pendingDevices: result.value.pendingDevices,
          },
    );
  };

  const tone = tailscaleStatusTone(status?.snapshot ?? null);

  return (
    <>
      <SettingsSection
        id="tailscale-access"
        title={gt`Tailscale access`}
        description={gt`Connect your own devices directly over Tailscale and local Wi-Fi/Ethernet without a cloud relay.`}
      >
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <span className={cn("size-2 rounded-full", TONE_DOT_CLASS[tone])} />
              <span>{gt`Tailscale status`}</span>
            </span>
          }
          description={
            loading && status === null
              ? gt`Checking Tailscale…`
              : status
                ? tailscaleStatusHeadline(status.snapshot, resolve)
                : gt`Unavailable on this host.`
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={!canWrite}
              onClick={() => setControlDialogOpen(true)}
            >
              <T>Configure…</T>
            </Button>
          }
        />

        {status ? (
          <>
            <SettingsRow
              title={gt`Allow same-user Tailscale access`}
              description={gt`Lets untagged devices signed into your Tailscale account connect automatically without pairing codes and upgrade to direct LAN.`}
              control={
                <Switch
                  checked={status.tailscaleAccessEnabled}
                  disabled={!canWrite || savingKey === "tailscaleAccessEnabled"}
                  onCheckedChange={(checked) =>
                    void handleToggleSetting("tailscaleAccessEnabled", checked)
                  }
                />
              }
            />

            <SettingsRow
              title={gt`Require approval for new devices`}
              description={gt`Incoming Tailscale devices wait here until approved before they can connect.`}
              control={
                <Switch
                  checked={status.requireDeviceApproval}
                  disabled={
                    !canWrite ||
                    !status.tailscaleAccessEnabled ||
                    savingKey === "requireTailscaleDeviceApproval"
                  }
                  onCheckedChange={(checked) =>
                    void handleToggleSetting("requireTailscaleDeviceApproval", checked)
                  }
                />
              }
            />

            {status.pendingDevices.length > 0 ? (
              <div className="space-y-1.5 pt-2">
                <p className="px-3 text-xs font-medium text-muted-foreground sm:px-4">
                  <T>Pending Tailscale approval</T>
                </p>
                {status.pendingDevices.map((device) => (
                  <div key={device.nodeId || device.deviceName} className={ITEM_ROW_CLASSNAME}>
                    <div className={ITEM_ROW_INNER_CLASSNAME}>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {device.deviceName}
                        </p>
                        <p className="truncate font-mono text-xs text-muted-foreground">
                          {device.nodeId}
                          {device.login ? ` · ${device.login}` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!canWrite || savingKey !== null}
                          onClick={() =>
                            void handleDeviceAction("dismiss", device.nodeId || device.deviceName)
                          }
                        >
                          <T>Dismiss</T>
                        </Button>
                        <Button
                          size="xs"
                          disabled={!canWrite || savingKey !== null}
                          onClick={() =>
                            void handleDeviceAction("approve", device.nodeId || device.deviceName)
                          }
                        >
                          <T>Approve</T>
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {status.trustedDevices.length > 0 ? (
              <div className="space-y-1.5 pt-2">
                <p className="px-3 text-xs font-medium text-muted-foreground sm:px-4">
                  <T>Approved Tailscale devices</T>
                </p>
                {status.trustedDevices.map((device) => (
                  <div key={device.nodeId || device.deviceName} className={ITEM_ROW_CLASSNAME}>
                    <div className={ITEM_ROW_INNER_CLASSNAME}>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {device.deviceName}
                        </p>
                        <p className="truncate font-mono text-xs text-muted-foreground">
                          <T>
                            <Var>{device.nodeId}</Var>
                          </T>
                        </p>
                      </div>
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        disabled={!canWrite || savingKey !== null}
                        onClick={() =>
                          void handleDeviceAction("revoke", device.nodeId || device.deviceName)
                        }
                      >
                        <T>Revoke</T>
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </SettingsSection>

      <TailscaleControlDialog
        open={controlDialogOpen}
        onOpenChange={setControlDialogOpen}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        onSnapshotChange={(nextSnapshot) =>
          setStatus((current) => (current ? { ...current, snapshot: nextSnapshot } : current))
        }
      />
    </>
  );
}
