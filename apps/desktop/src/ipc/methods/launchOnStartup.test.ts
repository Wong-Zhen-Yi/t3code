import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { loginItemState } from "../../app/DesktopLaunchOnStartup.ts";
import { getLaunchOnStartup, setLaunchOnStartup } from "./launchOnStartup.ts";

const environment = (
  homeDirectory: string,
  isPackaged: boolean,
  env: Record<string, string> = {},
) =>
  DesktopEnvironment.layer({
    platform: "linux",
    dirname: "/opt/example",
    homeDirectory,
    isPackaged,
    processArch: "x64",
    appVersion: "1.0.0",
    appPath: "/opt/example",
    resourcesPath: "/opt/example/resources",
    runningUnderArm64Translation: false,
  }).pipe(Layer.provide(DesktopConfig.layerTest(env)));

it("accounts for startup approval in Windows Task Manager and macOS System Settings", () => {
  assert.equal(
    loginItemState("win32", { openAtLogin: true, executableWillLaunchAtLogin: false }),
    "disabled",
  );
  assert.equal(
    loginItemState("win32", { openAtLogin: true, executableWillLaunchAtLogin: true }),
    "enabled",
  );
  assert.equal(
    loginItemState("darwin", { openAtLogin: false, status: "requires-approval" }),
    "requires-approval",
  );
  assert.equal(loginItemState("darwin", { openAtLogin: true, status: "enabled" }), "enabled");
});

it.effect("manages only the user's XDG entry and never registers the development binary", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const packaged = environment(home, true, { APPIMAGE: "/opt/Example 100%.AppImage" });
    const { linuxDesktopEntryName } = yield* DesktopEnvironment.DesktopEnvironment.pipe(
      Effect.provide(packaged),
    );
    const file = path.join(home, ".config", "autostart", linuxDesktopEntryName);
    const read = getLaunchOnStartup.handler(undefined).pipe(Effect.provide(packaged));
    const enable = setLaunchOnStartup.handler(true);
    assert.equal(yield* enable.pipe(Effect.provide(environment(home, false))), "unavailable");
    assert.isFalse(
      yield* Effect.isSuccess(setLaunchOnStartup.handler("true").pipe(Effect.provide(packaged))),
    );
    assert.equal(yield* read, "disabled");
    assert.equal(yield* enable.pipe(Effect.provide(packaged)), "enabled");
    const entry = yield* fs.readFileString(file);
    assert.include(entry, 'Exec="/opt/Example 100%%.AppImage"\n');
    assert.equal(yield* read, "enabled");
    for (const flag of ["Hidden=true", "X-GNOME-Autostart-enabled=false"]) {
      yield* fs.writeFileString(file, entry + flag);
      assert.equal(yield* read, "disabled");
    }
    const distribution = environment(home, false, {
      T3CODE_DESKTOP_LAUNCHER_PATH: "/usr/bin/example",
    });
    yield* enable.pipe(Effect.provide(distribution));
    assert.include(yield* fs.readFileString(file), 'Exec="/usr/bin/example"\n');
    yield* setLaunchOnStartup.handler(false).pipe(Effect.provide(distribution));
    assert.isFalse(yield* fs.exists(file));
  }).pipe(Effect.provide(NodeServices.layer)),
);
