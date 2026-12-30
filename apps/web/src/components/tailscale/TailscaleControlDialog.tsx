import {
  tailscaleBlockerMessage,
  tailscaleStatusHeadline,
  tailscaleStatusTone,
} from "@t3tools/client-runtime/tailscale";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  TailscaleControlAction,
  TailscaleControlResult,
  TailscaleControlSnapshot,
} from "@t3tools/contracts/tailscale";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { tailscaleCommands } from "../../state/tailscale";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";

const TONE_DOT_CLASS = {
  ready: "bg-success",
  warning: "bg-warning",
  offline: "bg-destructive",
} as const;

export function TailscaleControlDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
  onSnapshotChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** When provided and desktop local IPC isn't targeted, runs controls on that environment. */
  readonly environmentId?: EnvironmentId | null;
  readonly environmentLabel?: string | null;
  readonly onSnapshotChange?: (snapshot: TailscaleControlSnapshot) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const runRemoteControl = useAtomCommand(tailscaleCommands.runControl, { reportFailure: false });
  const [snapshot, setSnapshot] = useState<TailscaleControlSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const applyResult = (result: TailscaleControlResult) => {
    setSnapshot(result.snapshot);
    onSnapshotChange?.(result.snapshot);
    setNotice(result.note);
    setError(result.error ?? result.snapshot.error);
    if (result.snapshot.running) {
      setLoginUrl(null);
    } else if (result.loginUrl) {
      setLoginUrl(result.loginUrl);
    } else if (result.snapshot.authUrl) {
      setLoginUrl(result.snapshot.authUrl);
    }
  };

  const runActionRequest = async (
    action: TailscaleControlAction,
  ): Promise<TailscaleControlResult | null> => {
    if (environmentId) {
      const outcome = await runRemoteControl({ environmentId, action });
      if (outcome._tag === "Failure") {
        if (!isAtomCommandInterrupted(outcome)) {
          const err = squashAtomCommandFailure(outcome);
          throw err instanceof Error ? err : new Error(gt`Could not talk to Tailscale.`);
        }
        return null;
      }
      return outcome.value;
    }
    if (window.desktopBridge?.runTailscaleControl) {
      return await window.desktopBridge.runTailscaleControl(action);
    }
    throw new Error(gt`Tailscale controls require a connected host or the desktop app.`);
  };

  const executeAction = async (action: TailscaleControlAction) => {
    setBusy(true);
    setError(null);
    if (action.action !== "refresh") {
      setNotice(null);
    }
    try {
      const result = await runActionRequest(action);
      if (result !== null) {
        applyResult(result);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : gt`Could not talk to Tailscale.`);
    } finally {
      setBusy(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live Tailscale CLI state from host when the dialog opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const refresh = async (): Promise<TailscaleControlResult | null> => {
      if (environmentId) {
        const outcome = await runRemoteControl({
          environmentId,
          action: { action: "refresh" },
        });
        if (outcome._tag === "Failure") {
          if (!isAtomCommandInterrupted(outcome)) {
            const err = squashAtomCommandFailure(outcome);
            throw err instanceof Error ? err : new Error(gt`Could not talk to Tailscale.`);
          }
          return null;
        }
        return outcome.value;
      }
      if (window.desktopBridge?.runTailscaleControl) {
        return await window.desktopBridge.runTailscaleControl({ action: "refresh" });
      }
      return null;
    };
    void refresh().then(
      (result) => {
        if (!cancelled && result !== null) {
          setSnapshot(result.snapshot);
          onSnapshotChange?.(result.snapshot);
          setNotice(result.note);
          setError(result.error ?? result.snapshot.error);
          if (result.snapshot.running) {
            setLoginUrl(null);
          } else if (result.loginUrl) {
            setLoginUrl(result.loginUrl);
          } else if (result.snapshot.authUrl) {
            setLoginUrl(result.snapshot.authUrl);
          }
        }
      },
      (err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : gt`Could not talk to Tailscale.`);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [environmentId, gt, onSnapshotChange, open, runRemoteControl]);

  const tone = tailscaleStatusTone(snapshot);
  const blocker = snapshot ? tailscaleBlockerMessage(snapshot, resolve) : null;
  const warnings = (snapshot?.health ?? []).filter((msg) => msg !== "Tailscale is stopped.");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {environmentLabel
              ? gt`Tailscale · ${{ environment: environmentLabel }}`
              : gt`Tailscale`}
          </DialogTitle>
          <DialogDescription>
            <T>Configure Tailscale on this machine through the Tailscale CLI.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {snapshot ? (
              <>
                <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
                  <div className="flex items-center gap-2">
                    <span className={cn("size-2.5 shrink-0 rounded-full", TONE_DOT_CLASS[tone])} />
                    <span className="text-sm font-medium text-foreground">
                      {tailscaleStatusHeadline(snapshot, resolve)}
                    </span>
                  </div>
                  {snapshot.account ? (
                    <p className="text-xs text-muted-foreground">
                      <T>
                        Account: <Var>{snapshot.account}</Var>
                      </T>
                    </p>
                  ) : null}
                  {warnings.map((warning) => (
                    <p key={warning} className="text-xs text-warning-foreground">
                      {warning}
                    </p>
                  ))}
                  {blocker ? (
                    <div className="space-y-2 pt-1">
                      <p className="text-xs text-warning-foreground">{blocker}</p>
                      {snapshot.installed ? (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => void executeAction({ action: "configure" })}
                        >
                          {snapshot.needsLogin
                            ? gt`Sign in and configure for T3 Code`
                            : gt`Configure for T3 Code`}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {snapshot.installed ? (
                  <div className="space-y-3">
                    {snapshot.needsLogin ? (
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-medium text-foreground">
                            <T>Tailscale account</T>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            <T>Sign in with the same account as your other devices.</T>
                          </p>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void executeAction({ action: "login" })}
                        >
                          <T>Sign in to Tailscale…</T>
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-medium text-foreground">
                            <T>Connected</T>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            <T>Keep Tailscale running so your other devices can connect.</T>
                          </p>
                        </div>
                        <Switch
                          checked={snapshot.running}
                          disabled={busy}
                          onCheckedChange={(checked) =>
                            void executeAction({ action: "set-running", enabled: checked })
                          }
                        />
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-foreground">
                          <T>Allow incoming connections</T>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <T>
                            Required so other devices can reach this host (turns off Shields Up).
                          </T>
                        </p>
                      </div>
                      <Switch
                        checked={!snapshot.shieldsUp}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          void executeAction({ action: "set-shields-up", enabled: !checked })
                        }
                      />
                    </div>

                    {snapshot.acceptDns !== null ? (
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-medium text-foreground">
                            <T>Use Tailscale DNS (MagicDNS)</T>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            <T>Turn off if Tailscale DNS interferes with your router DNS.</T>
                          </p>
                        </div>
                        <Switch
                          checked={snapshot.acceptDns}
                          disabled={busy}
                          onCheckedChange={(checked) =>
                            void executeAction({ action: "set-accept-dns", enabled: checked })
                          }
                        />
                      </div>
                    ) : null}

                    {snapshot.acceptRoutes !== null ? (
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-medium text-foreground">
                            <T>Accept subnet routes</T>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            <T>Use subnet routes advertised by other machines on your tailnet.</T>
                          </p>
                        </div>
                        <Switch
                          checked={snapshot.acceptRoutes}
                          disabled={busy}
                          onCheckedChange={(checked) =>
                            void executeAction({ action: "set-accept-routes", enabled: checked })
                          }
                        />
                      </div>
                    ) : null}

                    {snapshot.exitNode ? (
                      <div className="space-y-2 border-t border-border pt-3">
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-warning-foreground">
                              <T>
                                Exit node active:{" "}
                                <span className="font-mono">
                                  <Var>{snapshot.exitNode}</Var>
                                </span>
                              </T>
                            </p>
                          </div>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void executeAction({ action: "clear-exit-node" })}
                          >
                            <T>Turn off exit node</T>
                          </Button>
                        </div>
                        {snapshot.exitNodeAllowLan !== null ? (
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-xs text-muted-foreground">
                              <T>Allow local network access with exit node</T>
                            </p>
                            <Switch
                              checked={snapshot.exitNodeAllowLan}
                              disabled={busy}
                              onCheckedChange={(checked) =>
                                void executeAction({
                                  action: "set-exit-node-allow-lan",
                                  enabled: checked,
                                })
                              }
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : !busy && !error ? (
              <p className="text-sm text-muted-foreground">
                <T>Tailscale status unavailable. Click Refresh to try again.</T>
              </p>
            ) : null}

            {loginUrl ? (
              <div className="space-y-1 rounded-md border border-border bg-muted/20 p-3">
                <p className="text-xs text-muted-foreground">
                  <T>Open this link in your browser to finish signing in:</T>
                </p>
                <a
                  href={loginUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block break-all font-mono text-xs text-primary underline underline-offset-2"
                >
                  {loginUrl}
                </a>
              </div>
            ) : null}

            {notice ? <p className="text-xs text-success-foreground">{notice}</p> : null}
            {error ? <p className="whitespace-pre-line text-xs text-destructive">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void executeAction({ action: "refresh" })}
            >
              {busy ? (
                <>
                  <Spinner size="sm" />
                  <T>Talking to Tailscale…</T>
                </>
              ) : (
                gt`Refresh`
              )}
            </Button>
          </div>
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
