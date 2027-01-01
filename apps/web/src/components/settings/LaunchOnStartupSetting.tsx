import type { DesktopBridge, DesktopLaunchOnStartupState } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { APP_BASE_NAME } from "../../branding";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function isRequested(state: DesktopLaunchOnStartupState | null) {
  return state === "enabled" || state === "requires-approval";
}

export function LaunchOnStartupSetting({
  bridge,
}: {
  bridge: NonNullable<DesktopBridge["launchOnStartup"]>;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const setting = searchableSetting("launch-on-startup");
  const [state, setState] = useState<DesktopLaunchOnStartupState | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);

  const read = () => {
    if (saving) return;
    const request = ++revision.current;
    void bridge.getState().then(
      (current) => {
        if (request !== revision.current) return;
        setState(current);
        setFailed(false);
      },
      () => {
        if (request !== revision.current) return;
        setState(null);
        setFailed(true);
      },
    );
  };

  const change = async (enabled: boolean) => {
    revision.current++;
    setSaving(true);
    try {
      const current = await bridge.setEnabled(enabled);
      setState(current);
      setFailed(enabled !== isRequested(current));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const refresh = useEffectEvent(read);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Login items can change in system settings while the app is in the background.
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  return (
    <SettingsRow
      {...setting}
      devicePreference
      description={
        state === "unavailable"
          ? gt`Available in the installed desktop app.`
          : gt`Open ${{ app: APP_BASE_NAME }} automatically when you sign in to this computer.`
      }
      status={
        failed ? (
          <span role="alert" className="text-destructive">
            {state === null
              ? gt`Couldn't read your startup settings.`
              : gt`Couldn't change this setting.`}
          </span>
        ) : state === "requires-approval" ? (
          <span role="status">
            {gt`Allow ${{ app: APP_BASE_NAME }} in System Settings → General → Login Items to finish setup.`}
          </span>
        ) : null
      }
      control={
        failed && state === null ? (
          <Button size="sm" variant="outline" onClick={read}>
            {gt`Retry`}
          </Button>
        ) : (
          <Switch
            aria-label={setting.title}
            checked={isRequested(state)}
            disabled={saving || state === null || state === "unavailable"}
            onCheckedChange={(enabled) => void change(enabled)}
          />
        )
      }
    />
  );
}
