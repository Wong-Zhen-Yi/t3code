import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { tailscaleStatusHeadline } from "@t3tools/client-runtime/tailscale";
import type { TailscaleAccessStatus, TailscaleControlAction } from "@t3tools/contracts/tailscale";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Linking } from "react-native";

import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { tailscaleCommands } from "../../../connection/onboarding";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "../components/SettingsSection";

export function TailscaleAccessSection({
  environments,
}: {
  readonly environments: ReadonlyArray<AccessEnvironment>;
}) {
  const gt = useGT();
  const m = useMessages();
  const target = environments.find((env) => env.online) ?? null;
  const targetId = target?.environmentId ?? null;
  const fetchStatus = useAtomCommand(tailscaleCommands.fetchStatus, { reportFailure: false });
  const runControl = useAtomCommand(tailscaleCommands.runControl, { reportFailure: false });
  const approveDevice = useAtomCommand(tailscaleCommands.approveDevice, { reportFailure: false });
  const revokeDevice = useAtomCommand(tailscaleCommands.revokeDevice, { reportFailure: false });
  const dismissDevice = useAtomCommand(tailscaleCommands.dismissDevice, { reportFailure: false });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });

  const [status, setStatus] = useState<TailscaleAccessStatus | null>(null);
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live Tailscale status from the selected environment
  useEffect(() => {
    if (targetId === null) return;
    let cancelled = false;
    void fetchStatus(targetId).then((result) => {
      if (!cancelled && result._tag === "Success") {
        setStatus(result.value);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fetchStatus, targetId]);

  if (!target || !status) return null;

  const canWrite = target.canWrite;

  const handleSetting = async (
    key: "tailscaleAccessEnabled" | "requireTailscaleDeviceApproval",
    enabled: boolean,
  ) => {
    setBusy(true);
    const result = await updateSettings({
      environmentId: target.environmentId,
      input: { patch: { [key]: enabled } },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Could not update setting`,
          errorDisplayMessage(err, m) ?? (err instanceof Error ? err.message : gt`Try again.`),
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

  const handleControl = async (action: TailscaleControlAction) => {
    setBusy(true);
    const result = await runControl({ environmentId: target.environmentId, action });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Tailscale action failed`,
          errorDisplayMessage(err, m) ?? (err instanceof Error ? err.message : gt`Try again.`),
        );
      }
      return;
    }
    setStatus((current) => (current ? { ...current, snapshot: result.value.snapshot } : current));
    if (result.value.loginUrl) {
      Dialog.alert(gt`Sign in to Tailscale`, result.value.loginUrl, [
        { text: gt`Close`, style: "cancel" },
        { text: gt`Open link`, onPress: () => void Linking.openURL(result.value.loginUrl!) },
      ]);
    } else if (result.value.error) {
      Dialog.alert(gt`Tailscale`, result.value.error);
    }
  };

  const handleDevice = async (kind: "approve" | "revoke" | "dismiss", device: string) => {
    setBusy(true);
    const cmd =
      kind === "approve" ? approveDevice : kind === "revoke" ? revokeDevice : dismissDevice;
    const result = await cmd({ environmentId: target.environmentId, device });
    setBusy(false);
    if (result._tag === "Success") {
      setStatus((current) =>
        current
          ? {
              ...current,
              trustedDevices: result.value.trustedDevices,
              pendingDevices: result.value.pendingDevices,
            }
          : current,
      );
    }
  };

  return (
    <SettingsSection separated title={gt`Tailscale`}>
      <ListRowLayout
        icon="globe"
        label={gt`Status`}
        description={tailscaleStatusHeadline(status.snapshot, m)}
      />
      {status.snapshot.needsSetup && status.snapshot.installed ? (
        <ListActionRow
          icon="wrench.and.screwdriver"
          label={
            status.snapshot.needsLogin
              ? gt`Sign in and configure Tailscale`
              : gt`Configure Tailscale for T3 Code`
          }
          disabled={!canWrite || busy}
          onPress={() => void handleControl({ action: "configure" })}
        />
      ) : null}
      <ListToggleRow
        icon="checkmark.shield"
        label={gt`Allow same-user Tailscale access`}
        description={gt`Connect your own devices without pairing codes`}
        value={status.tailscaleAccessEnabled}
        disabled={!canWrite || busy}
        onValueChange={(value) => void handleSetting("tailscaleAccessEnabled", value)}
      />
      <ListToggleRow
        icon="lock"
        label={gt`Require device approval`}
        description={gt`New Tailscale devices wait for approval`}
        value={status.requireDeviceApproval}
        disabled={!canWrite || !status.tailscaleAccessEnabled || busy}
        onValueChange={(value) => void handleSetting("requireTailscaleDeviceApproval", value)}
      />
      {status.snapshot.installed ? (
        <ListToggleRow
          icon="globe"
          label={gt`Allow incoming connections`}
          description={gt`Turns off Tailscale Shields Up on this host`}
          value={!status.snapshot.shieldsUp}
          disabled={!canWrite || busy}
          onValueChange={(value) =>
            void handleControl({ action: "set-shields-up", enabled: !value })
          }
        />
      ) : null}
      {status.snapshot.exitNode ? (
        <ListActionRow
          icon="arrow.uturn.backward"
          label={gt`Turn off exit node`}
          disabled={!canWrite || busy}
          onPress={() => void handleControl({ action: "clear-exit-node" })}
        />
      ) : null}
      {status.pendingDevices.map((device) =>
        canWrite ? (
          <ListRow
            key={`pending:${device.nodeId || device.deviceName}`}
            icon="person.crop.circle"
            label={device.deviceName}
            description={gt`Waiting for Tailscale approval`}
            detail={gt`Review`}
            onPress={() =>
              Dialog.alert(
                gt`Approve Tailscale device?`,
                `${device.deviceName} (${device.nodeId})`,
                [
                  { text: gt`Cancel`, style: "cancel" },
                  {
                    text: gt`Dismiss`,
                    style: "destructive",
                    onPress: () => void handleDevice("dismiss", device.nodeId || device.deviceName),
                  },
                  {
                    text: gt`Approve`,
                    onPress: () => void handleDevice("approve", device.nodeId || device.deviceName),
                  },
                ],
              )
            }
          />
        ) : (
          <ListRowLayout
            key={`pending:${device.nodeId || device.deviceName}`}
            icon="person.crop.circle"
            label={device.deviceName}
            description={gt`Waiting for Tailscale approval`}
          />
        ),
      )}
      {status.trustedDevices.map((device) =>
        canWrite ? (
          <ListRow
            key={`trusted:${device.nodeId || device.deviceName}`}
            icon="checkmark.circle"
            label={device.deviceName}
            description={device.nodeId}
            detail={gt`Revoke`}
            onPress={() => {
              void Dialog.confirm({
                title: gt`Revoke ${{ device: device.deviceName }}?`,
                confirmText: gt`Revoke`,
                destructive: true,
                onConfirm: () => void handleDevice("revoke", device.nodeId || device.deviceName),
              });
            }}
          />
        ) : (
          <ListRowLayout
            key={`trusted:${device.nodeId || device.deviceName}`}
            icon="checkmark.circle"
            label={device.deviceName}
            description={device.nodeId}
          />
        ),
      )}
    </SettingsSection>
  );
}
