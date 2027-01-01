import { PreviewError, validateTargetUrl } from "./device-spec.mjs";

const defaultMaxLogs = 50;
const defaultMaxNetworkEvents = 50;
const defaultMaxDialogs = 20;
const maxDiagnosticLength = 1024;
const maxAccessibilityTreeLength = 32_000;
const defaultFindTimeoutMs = 5_000;
const screenshotScales = Object.freeze(["css", "device"]);

function pushCapped(buffer, entry, limit) {
  buffer.push(entry);
  if (buffer.length > limit) {
    buffer.shift();
  }
}

export function formatSnapshotText(snapshot) {
  const lines = [`URL: ${snapshot.url}`, `Title: ${snapshot.title}`];
  if (snapshot.status !== null && snapshot.status >= 400) {
    lines.push(`HTTP Status: ${snapshot.status}`);
  }
  lines.push("", snapshot.ariaTree, "", `Console (last ${snapshot.console.length}):`);
  for (const entry of snapshot.console) {
    lines.push(`[${entry.type}] ${entry.text}`);
  }
  if (snapshot.failedRequests.length > 0) {
    lines.push("", `Failed requests (last ${snapshot.failedRequests.length}):`);
    for (const item of snapshot.failedRequests) {
      const detail = item.status !== null ? `HTTP ${item.status}` : item.failure;
      lines.push(`[${item.method}] ${item.url} (${detail})`);
    }
  }
  if (snapshot.dialogs.length > 0) {
    lines.push("", `Dialogs (last ${snapshot.dialogs.length}):`);
    for (const item of snapshot.dialogs) {
      lines.push(`[${item.type}] ${item.message}`);
    }
  }
  return lines.join("\n");
}

export function createPageDriver(
  page,
  {
    getDeviceSummary = () => null,
    findTimeoutMs = defaultFindTimeoutMs,
    maxLogs = defaultMaxLogs,
    maxNetworkEvents = defaultMaxNetworkEvents,
    maxDialogs = defaultMaxDialogs,
  } = {},
) {
  const consoleLogs = [];
  const failedRequests = [];
  const dialogs = [];
  let lastStatus = null;

  page.on("console", (message) => {
    pushCapped(
      consoleLogs,
      { type: message.type(), text: message.text().slice(0, maxDiagnosticLength) },
      maxLogs,
    );
  });
  page.on("pageerror", (error) => {
    pushCapped(
      consoleLogs,
      { type: "pageerror", text: error.message.slice(0, maxDiagnosticLength) },
      maxLogs,
    );
  });
  page.on("requestfailed", (request) => {
    pushCapped(
      failedRequests,
      {
        url: request.url().slice(0, maxDiagnosticLength),
        method: request.method(),
        status: null,
        failure: request.failure()?.errorText ?? "request failed",
      },
      maxNetworkEvents,
    );
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status >= 400) {
      pushCapped(
        failedRequests,
        {
          url: response.url().slice(0, maxDiagnosticLength),
          method: response.request().method(),
          status,
          failure: response.statusText() || null,
        },
        maxNetworkEvents,
      );
    }
  });
  page.on("dialog", (dialog) => {
    pushCapped(
      dialogs,
      { type: dialog.type(), message: dialog.message().slice(0, maxDiagnosticLength) },
      maxDialogs,
    );
    Promise.resolve(dialog.dismiss()).catch(() => {});
  });

  async function findVisible(selector) {
    const locator = page.locator(selector).first();
    try {
      await locator.waitFor({ state: "visible", timeout: findTimeoutMs });
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
      throw new PreviewError(
        "ELEMENT_NOT_FOUND",
        `No visible element matches ${selector} after ${findTimeoutMs / 1000}s. ` +
          "It may be missing, hidden, or aria-hidden behind an open overlay (role= selectors skip aria-hidden content).",
        { selector, timeoutMs: findTimeoutMs },
      );
    }
    return locator;
  }

  async function readScrollPosition() {
    try {
      const position = await page.evaluate(() => ({
        x: window.scrollX ?? 0,
        y: window.scrollY ?? 0,
      }));
      if (position && typeof position.x === "number" && typeof position.y === "number") {
        return position;
      }
    } catch {
      // Ignore if page is mid-navigation or fake page returns a non-position value.
    }
    return { x: 0, y: 0 };
  }

  const driver = {
    recordNavigationResponse(response) {
      lastStatus = response && typeof response.status === "function" ? response.status() : null;
    },

    async goto(next) {
      const target = validateTargetUrl(next);
      const response = await page.goto(target.href);
      driver.recordNavigationResponse(response);
      return { url: page.url(), status: lastStatus };
    },

    async back() {
      const response = await page.goBack();
      driver.recordNavigationResponse(response);
      return { url: page.url(), status: lastStatus };
    },

    async forward() {
      const response = await page.goForward();
      driver.recordNavigationResponse(response);
      return { url: page.url(), status: lastStatus };
    },

    async reload() {
      const response = await page.reload();
      driver.recordNavigationResponse(response);
      return { url: page.url(), status: lastStatus };
    },

    async tap({ selector, x, y } = {}) {
      if (selector) {
        const locator = await findVisible(selector);
        await locator.tap();
      } else if (Number.isFinite(x) && Number.isFinite(y)) {
        await page.touchscreen.tap(x, y);
      } else {
        throw new PreviewError("INVALID_INPUT", "Tap needs a selector or both x and y.");
      }
    },

    async type(text, selector) {
      if (selector) {
        const locator = await findVisible(selector);
        await locator.fill(text);
      } else {
        await page.keyboard.type(text);
      }
    },

    async waitFor({ text, selector, timeout = 10 } = {}) {
      if (!text && !selector) {
        throw new PreviewError("INVALID_INPUT", "Wait needs text or selector.");
      }
      if (text && selector) {
        throw new PreviewError("INVALID_INPUT", "Wait accepts either text or selector, not both.");
      }
      if (!Number.isFinite(timeout) || timeout <= 0) {
        throw new PreviewError("INVALID_INPUT", "Timeout must be a positive number of seconds.");
      }
      const locator = selector ? page.locator(selector) : page.getByText(text);
      try {
        await locator.first().waitFor({ state: "visible", timeout: timeout * 1000 });
      } catch (error) {
        if (error.name !== "TimeoutError") throw error;
        const target = selector ?? `"${text}"`;
        const snapshot = await driver.snapshot();
        throw new PreviewError(
          "WAIT_TIMEOUT",
          `${target} did not become visible within ${timeout}s.`,
          { target, timeout, snapshot },
        );
      }
    },

    async scroll({ dx = 0, dy = 0, selector } = {}) {
      // Mobile WebKit has no wheel or swipe input in Playwright, so scroll programmatically.
      if (selector) {
        const locator = await findVisible(selector);
        return locator.evaluate(
          (element, [x, y]) => {
            element.scrollBy(x, y);
            return { x: element.scrollLeft, y: element.scrollTop };
          },
          [dx, dy],
        );
      }
      return page.evaluate(
        ([x, y]) => {
          const target = document.scrollingElement || document.documentElement || document.body;
          if (!target) return { x: 0, y: 0 };
          target.scrollBy(x, y);
          return {
            x: window.scrollX ?? target.scrollLeft ?? 0,
            y: window.scrollY ?? target.scrollTop ?? 0,
          };
        },
        [dx, dy],
      );
    },

    async press(key) {
      await page.keyboard.press(key);
    },

    async evaluate(expression) {
      return page.evaluate(expression);
    },

    async snapshot() {
      const [title, ariaTree, scroll] = await Promise.all([
        page.title(),
        page.locator("body").ariaSnapshot({ timeout: 5_000 }),
        readScrollPosition(),
      ]);
      return {
        url: page.url(),
        title: title.slice(0, maxDiagnosticLength),
        status: lastStatus,
        device: getDeviceSummary(),
        scroll,
        ariaTree: ariaTree.slice(0, maxAccessibilityTreeLength),
        console: consoleLogs.map((entry) => ({ ...entry })),
        failedRequests: failedRequests.map((entry) => ({ ...entry })),
        dialogs: dialogs.map((entry) => ({ ...entry })),
      };
    },

    async screenshot(optionsOrPath = {}) {
      const options =
        typeof optionsOrPath === "string" ? { path: optionsOrPath } : (optionsOrPath ?? {});
      const { path, scale = "css", fullPage = false } = options;
      if (!screenshotScales.includes(scale)) {
        throw new PreviewError("INVALID_INPUT", "Screenshot scale must be css or device.");
      }
      // CSS-pixel scale is the default so coordinates read off the image work for tap().
      return page.screenshot({ path, type: "png", scale, fullPage: Boolean(fullPage) });
    },
  };

  return driver;
}
