import * as NodeModule from "node:module";

const { webkit } = NodeModule.createRequire(import.meta.url)("playwright-core");
import {
  PreviewError,
  applyDeviceEnvironmentInPage,
  deviceEnvironmentPayload,
  normalizeOpenOptions,
  resolveDeviceSpec,
  summarizeDeviceSpec,
} from "./device-spec.mjs";
import { createPageDriver } from "./page-driver.mjs";

export function createPlaywrightRuntime() {
  return {
    launch({ headless }) {
      return webkit.launch({ headless });
    },
  };
}

export function createSimulatorSession({
  runtime = createPlaywrightRuntime(),
  registry,
  findTimeoutMs,
  maxLogs,
} = {}) {
  let active = null;
  let nextId = 0;
  let queue = Promise.resolve();

  function serialize(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  function requireActive() {
    if (!active) {
      throw new PreviewError("NO_SESSION", "No preview session is open.");
    }
    return active;
  }

  async function teardownActive() {
    const previous = active;
    active = null;
    if (previous) {
      await previous.browser.close();
    }
  }

  async function launchHandle({ target, headers, headless, spec }) {
    const browser = await runtime.launch({ headless });
    let page;
    let driver;
    const handle = {
      id: ++nextId,
      browser,
      context: null,
      page: null,
      driver: null,
      spec,
      headless,
      headers,
      headerOrigin: Object.keys(headers).length > 0 ? target.origin : null,
      closed: new Promise((resolve) => {
        browser.once("disconnected", () => {
          if (active?.id === handle.id) {
            active = null;
          }
          resolve();
        });
      }),
    };

    try {
      const context = await browser.newContext(spec.contextOptions);
      handle.context = context;
      if (typeof context.addInitScript === "function") {
        await context.addInitScript(applyDeviceEnvironmentInPage, deviceEnvironmentPayload(spec));
      }
      if (Object.keys(headers).length > 0) {
        // Headers often carry credentials, so only the opened origin receives them.
        await context.route(
          (requestUrl) => requestUrl.origin === target.origin,
          (route) => route.continue({ headers: { ...route.request().headers(), ...headers } }),
        );
      }
      page = await context.newPage();
      handle.page = page;
      driver = createPageDriver(page, {
        getDeviceSummary: () => summarizeDeviceSpec(handle.spec),
        findTimeoutMs,
        maxLogs,
      });
      handle.driver = driver;
      page.on?.("domcontentloaded", () => {
        if (handle.spec !== spec) {
          page
            .evaluate(applyDeviceEnvironmentInPage, deviceEnvironmentPayload(handle.spec))
            .catch(() => {});
        }
      });
      const response = await page.goto(target.href, {
        waitUntil: "domcontentloaded",
        timeout: 15_000,
      });
      driver.recordNavigationResponse(response);
    } catch (error) {
      await browser.close();
      throw error;
    }

    // Closing the page (e.g. the user closes a visible window) also ends the browser.
    page.once("close", () => {
      browser.close().catch(() => {});
    });

    return handle;
  }

  return {
    frame() {
      return serialize(async () => {
        if (!active) return null;
        const { page, spec } = active;
        const jpeg = await page.screenshot({
          type: "jpeg",
          quality: 65,
          scale: "css",
          timeout: 2_000,
        });
        return {
          url: page.url(),
          profile: summarizeDeviceSpec(spec),
          jpeg: jpeg.toString("base64"),
        };
      });
    },

    capture(scale = "css") {
      return serialize(async () => {
        const { page } = requireActive();
        const png = await page.screenshot({ type: "png", scale, timeout: 5_000 });
        return {
          mimeType: "image/png",
          width: png.readUInt32BE(16),
          height: png.readUInt32BE(20),
          data: png.toString("base64"),
        };
      });
    },

    state() {
      if (!active) {
        return { open: false, device: null, url: null, headless: null, headerOrigin: null };
      }
      return {
        open: true,
        device: summarizeDeviceSpec(active.spec),
        url: active.page.url(),
        headless: active.headless,
        headerOrigin: active.headerOrigin,
      };
    },

    get closed() {
      return active ? active.closed : Promise.resolve();
    },

    open(options) {
      return serialize(async () => {
        const normalized = normalizeOpenOptions(options, registry);
        await teardownActive();
        const handle = await launchHandle(normalized);
        active = handle;
        return {
          ...summarizeDeviceSpec(handle.spec),
          url: handle.page.url(),
          closed: handle.closed,
        };
      });
    },

    configure({ device, landscape, appearance, reducedMotion, locale, timezone } = {}) {
      return serialize(async () => {
        const current = requireActive();
        const nextSpec = resolveDeviceSpec(
          {
            device: device ?? current.spec.name,
            landscape: landscape ?? current.spec.landscape,
            appearance: appearance ?? current.spec.appearance,
            reducedMotion: reducedMotion ?? current.spec.reducedMotion,
            locale: locale ?? current.spec.locale ?? undefined,
            timezone: timezone ?? current.spec.timezone ?? undefined,
          },
          registry,
        );

        const needsContextSwap =
          nextSpec.name !== current.spec.name ||
          nextSpec.locale !== current.spec.locale ||
          nextSpec.timezone !== current.spec.timezone;

        if (needsContextSwap) {
          const currentUrl = current.page.url();
          const target = new URL(currentUrl);
          const preservedHeaders =
            current.headerOrigin && current.headerOrigin === target.origin ? current.headers : {};
          const headless = current.headless;
          const handle = await launchHandle({
            target,
            headers: preservedHeaders,
            headless,
            spec: nextSpec,
          });
          active = handle;
          await current.browser.close().catch(() => {});
          return {
            ...summarizeDeviceSpec(handle.spec),
            reloaded: true,
            closed: handle.closed,
          };
        }

        if (nextSpec.landscape !== current.spec.landscape) {
          await current.page.setViewportSize(nextSpec.viewport);
        }
        if (
          nextSpec.appearance !== current.spec.appearance ||
          nextSpec.reducedMotion !== current.spec.reducedMotion
        ) {
          await current.page.emulateMedia({
            colorScheme: nextSpec.appearance,
            reducedMotion: nextSpec.reducedMotion,
          });
        }
        current.spec = nextSpec;
        if (typeof current.page.evaluate === "function") {
          await current.page.evaluate(
            applyDeviceEnvironmentInPage,
            deviceEnvironmentPayload(nextSpec),
          );
        }
        return {
          ...summarizeDeviceSpec(nextSpec),
          reloaded: false,
          closed: current.closed,
        };
      });
    },

    goto(url) {
      return serialize(() => requireActive().driver.goto(url));
    },

    back() {
      return serialize(() => requireActive().driver.back());
    },

    forward() {
      return serialize(() => requireActive().driver.forward());
    },

    reload() {
      return serialize(() => requireActive().driver.reload());
    },

    tap(target) {
      return serialize(() => requireActive().driver.tap(target));
    },

    type(text, selector) {
      return serialize(() => requireActive().driver.type(text, selector));
    },

    waitFor(target) {
      return serialize(() => requireActive().driver.waitFor(target));
    },

    scroll(delta) {
      return serialize(() => requireActive().driver.scroll(delta));
    },

    press(key) {
      return serialize(() => requireActive().driver.press(key));
    },

    evaluate(expression) {
      return serialize(() => requireActive().driver.evaluate(expression));
    },

    snapshot(includeDiagnostics = true) {
      return serialize(async () => {
        const details = await requireActive().driver.snapshot();
        if (includeDiagnostics) return details;
        const {
          console: _console,
          failedRequests: _requests,
          dialogs: _dialogs,
          ...page
        } = details;
        return page;
      });
    },

    screenshot(optionsOrPath) {
      return serialize(() => requireActive().driver.screenshot(optionsOrPath));
    },

    close() {
      return serialize(() => teardownActive());
    },
  };
}
