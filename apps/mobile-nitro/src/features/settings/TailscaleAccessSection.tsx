import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { tailscaleStatusHeadline } from "@t3tools/client-runtime/tailscale";
import type { TailscaleAccessStatus, TailscaleControlAction } from "@t3tools/contracts/tailscale";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { tailscaleCommands } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import { ToggleRow } from "./controls.tsx";

export function TailscaleAccessSection({
  environments,
}: {
  readonly environments: ReadonlyArray<AccessEnvironment>;
}) {
  const m = useMessages();
  const target = environments.find((env) => env.online) ?? null;
  const targetId = target?.environmentId ?? null;
  const [status, setStatus] = useState<TailscaleAccessStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (targetId === null) return;
    let cancelled = false;
    void runAtomCommand(appAtomRegistry, tailscaleCommands.fetchStatus, targetId).then((result) => {
      if (!cancelled && result._tag === "Success") {
        setStatus(result.value);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [targetId]);

  if (!target || !status) return null;
  const canWrite = target.canWrite;

  const handleSetting = async (
    key: "tailscaleAccessEnabled" | "requireTailscaleDeviceApproval",
    enabled: boolean,
  ) => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
      environmentId: target.environmentId,
      input: { patch: { [key]: enabled } },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        void showAlert(
          mNow(msg("Could not update setting")),
          errorDisplayMessage(err, mNow) ??
            (err instanceof Error ? err.message : mNow(msg("Try again."))),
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
    const result = await runAtomCommand(appAtomRegistry, tailscaleCommands.runControl, {
      environmentId: target.environmentId,
      action,
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        void showAlert(
          mNow(msg("Tailscale action failed")),
          errorDisplayMessage(err, mNow) ??
            (err instanceof Error ? err.message : mNow(msg("Try again."))),
        );
      }
      return;
    }
    setStatus((current) => (current ? { ...current, snapshot: result.value.snapshot } : current));
    if (result.value.loginUrl) {
      const choice = await showAlert(mNow(msg("Sign in to Tailscale")), result.value.loginUrl, [
        { title: mNow(msg("Close")), style: "cancel" },
        { title: mNow(msg("Open link")), style: "default" },
      ]);
      if (choice === 1) openUrl(result.value.loginUrl);
    } else if (result.value.error) {
      void showAlert(mNow(msg("Tailscale")), result.value.error);
    }
  };

  const handleDevice = async (kind: "approve" | "revoke" | "dismiss", device: string) => {
    setBusy(true);
    const cmd =
      kind === "approve"
        ? tailscaleCommands.approveDevice
        : kind === "revoke"
          ? tailscaleCommands.revokeDevice
          : tailscaleCommands.dismissDevice;
    const result = await runAtomCommand(appAtomRegistry, cmd, {
      environmentId: target.environmentId,
      device,
    });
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
    <GroupedSection separated title={m(msg("Tailscale"))}>
      <GroupedRow
        icon="network"
        title={m(msg("Status"))}
        subtitle={tailscaleStatusHeadline(status.snapshot, m)}
      />
      {status.snapshot.needsSetup && status.snapshot.installed ? (
        <GroupedRow
          icon="wrench.and.screwdriver"
          title={
            status.snapshot.needsLogin
              ? m(msg("Sign in and configure Tailscale"))
              : m(msg("Configure Tailscale for T3 Code"))
          }
          {...(canWrite && !busy
            ? { onPress: () => void handleControl({ action: "configure" }) }
            : {})}
        />
      ) : null}
      <ToggleRow
        icon="checkmark.shield"
        title={m(msg("Allow same-user Tailscale access"))}
        description={m(msg("Connect your own devices without pairing codes"))}
        value={status.tailscaleAccessEnabled}
        disabled={!canWrite || busy}
        onChange={(value) => void handleSetting("tailscaleAccessEnabled", value)}
      />
      <ToggleRow
        icon="hand.raised"
        title={m(msg("Require device approval"))}
        description={m(msg("New Tailscale devices wait for approval"))}
        value={status.requireDeviceApproval}
        disabled={!canWrite || !status.tailscaleAccessEnabled || busy}
        onChange={(value) => void handleSetting("requireTailscaleDeviceApproval", value)}
      />
      {status.snapshot.installed ? (
        <ToggleRow
          icon="shield"
          title={m(msg("Allow incoming connections"))}
          description={m(msg("Turns off Tailscale Shields Up on this host"))}
          value={!status.snapshot.shieldsUp}
          disabled={!canWrite || busy}
          onChange={(value) => void handleControl({ action: "set-shields-up", enabled: !value })}
        />
      ) : null}
      {status.snapshot.exitNode ? (
        <GroupedRow
          icon="arrow.uturn.backward"
          title={m(msg("Turn off exit node"))}
          {...(canWrite && !busy
            ? { onPress: () => void handleControl({ action: "clear-exit-node" }) }
            : {})}
        />
      ) : null}
      {status.pendingDevices.map((device) => (
        <GroupedRow
          key={`pending:${device.nodeId || device.deviceName}`}
          icon="person.badge.clock"
          title={device.deviceName}
          subtitle={m(msg("Waiting for Tailscale approval"))}
          detail={m(msg("Review"))}
          {...(canWrite
            ? {
                onPress: () => {
                  void showAlert(
                    mNow(msg("Approve Tailscale device?")),
                    `${device.deviceName} (${device.nodeId})`,
                    [
                      { title: mNow(msg("Cancel")), style: "cancel" },
                      { title: mNow(msg("Dismiss")), style: "destructive" },
                      { title: mNow(msg("Approve")), style: "default" },
                    ],
                  ).then((choice) => {
                    if (choice === 1) {
                      void handleDevice("dismiss", device.nodeId || device.deviceName);
                    } else if (choice === 2) {
                      void handleDevice("approve", device.nodeId || device.deviceName);
                    }
                  });
                },
              }
            : {})}
        />
      ))}
      {status.trustedDevices.map((device) => (
        <GroupedRow
          key={`trusted:${device.nodeId || device.deviceName}`}
          icon="checkmark.circle"
          title={device.deviceName}
          subtitle={device.nodeId}
          detail={canWrite ? m(msg("Revoke")) : undefined}
          {...(canWrite
            ? {
                onPress: () => {
                  void confirmAlert({
                    title: mNow(msg`Revoke ${{ device: device.deviceName }}?`),
                    message: mNow(
                      msg("This device will lose Tailscale access until approved again."),
                    ),
                    confirmTitle: mNow(msg("Revoke")),
                    destructive: true,
                  }).then((confirmed) => {
                    if (confirmed) {
                      void handleDevice("revoke", device.nodeId || device.deviceName);
                    }
                  });
                },
              }
            : {})}
        />
      ))}
    </GroupedSection>
  );
}
