import type { DesktopLaunchOnStartupState } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { app } from "electron";

import { DesktopEnvironment } from "./DesktopEnvironment.ts";
import { escapeDesktopEntryExecArgument } from "./DesktopLinuxUrlHandler.ts";

class LoginItemError extends Schema.TaggedError<LoginItemError>()("LoginItemError", {
  cause: Schema.Defect(),
}) {}

export function loginItemState(
  platform: "darwin" | "win32",
  settings: Pick<Electron.LoginItemSettings, "openAtLogin"> &
    Partial<Pick<Electron.LoginItemSettings, "status" | "executableWillLaunchAtLogin">>,
): DesktopLaunchOnStartupState {
  if (platform === "darwin" && settings.status === "requires-approval") {
    return "requires-approval";
  }
  // Windows may retain the Run entry while the user has disabled it in Task Manager.
  return settings.openAtLogin && (platform !== "win32" || settings.executableWillLaunchAtLogin)
    ? "enabled"
    : "disabled";
}

const linuxStartup = Effect.fn("DesktopLaunchOnStartup.linux")(function* (
  environment: DesktopEnvironment["Service"],
  enabled?: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const directory = environment.path.join(environment.appDataDirectory, "autostart");
  const file = environment.path.join(directory, environment.linuxDesktopEntryName);
  if (enabled === false) {
    yield* fs.remove(file, { force: true });
    return "disabled" as const;
  }

  // A distribution may use shared Electron, and an AppImage's mounted executable is temporary.
  const executable =
    Option.getOrUndefined(environment.desktopLauncherPath) ??
    Option.getOrUndefined(environment.appImagePath) ??
    process.execPath;
  const exec = `Exec=${escapeDesktopEntryExecArgument(executable)}`;
  if (enabled) {
    const entry = [
      "[Desktop Entry]",
      "Type=Application",
      `Name=${environment.displayName}`,
      exec,
      "Terminal=false",
      "",
    ].join("\n");
    yield* fs.makeDirectory(directory, { recursive: true });
    // Replace the entry itself, even if a desktop tool created a symlink to the app launcher.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const temp = yield* fs.makeTempFileScoped({ directory });
        yield* fs.writeFileString(temp, entry);
        yield* fs.rename(temp, file);
      }),
    );
    return "enabled" as const;
  }

  const entry = yield* fs.readFileString(file).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(""),
    ),
  );
  return entry.split(/\r?\n/u).includes(exec) &&
    !/^(?:Hidden=true|X-GNOME-Autostart-enabled=false)\s*$/imu.test(entry)
    ? ("enabled" as const)
    : ("disabled" as const);
});

export const launchOnStartup = Effect.fn("DesktopLaunchOnStartup")(function* (enabled?: boolean) {
  const environment = yield* DesktopEnvironment;
  const { platform, isDevelopment, isPackaged, desktopLauncherPath } = environment;
  // Never register the development Electron binary as a login item.
  const hasLinuxLauncher = platform === "linux" && Option.isSome(desktopLauncherPath);
  if (isDevelopment || (!isPackaged && !hasLinuxLauncher)) {
    return "unavailable" as const;
  }
  if (platform === "linux") return yield* linuxStartup(environment, enabled);
  if (platform !== "darwin" && platform !== "win32") return "unavailable" as const;

  return yield* Effect.try({
    try: () => {
      if (enabled !== undefined) app.setLoginItemSettings({ openAtLogin: enabled });
      return loginItemState(platform, app.getLoginItemSettings());
    },
    catch: (cause) => new LoginItemError({ cause }),
  });
});
