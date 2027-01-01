import * as NodeModule from "node:module";

const { devices: playwrightDevices } = NodeModule.createRequire(import.meta.url)("playwright-core");

export const defaultDevice = "iPhone 15";
export const appearances = Object.freeze(["light", "dark"]);
export const reducedMotionModes = Object.freeze(["no-preference", "reduce"]);

export class PreviewError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PreviewError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

function classifyHardware(deviceName) {
  if (/^iPhone (6|7|8|SE)\b/.test(deviceName)) {
    return {
      cutout: "home-button",
      portraitSafeArea: { top: 20, right: 0, bottom: 0, left: 0 },
      landscapeSafeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    };
  }
  if (/^iPhone (X|XR|11)\b/.test(deviceName)) {
    return {
      cutout: "notch",
      portraitSafeArea: { top: 44, right: 0, bottom: 34, left: 0 },
      landscapeSafeArea: { top: 0, right: 44, bottom: 21, left: 44 },
    };
  }
  if (/^iPhone (12|13) Mini$/.test(deviceName)) {
    return {
      cutout: "notch",
      portraitSafeArea: { top: 50, right: 0, bottom: 34, left: 0 },
      landscapeSafeArea: { top: 0, right: 50, bottom: 21, left: 50 },
    };
  }
  if (/^iPhone (12|13|14(?! Pro)|16e|17e)\b/.test(deviceName)) {
    return {
      cutout: "notch",
      portraitSafeArea: { top: 47, right: 0, bottom: 34, left: 0 },
      landscapeSafeArea: { top: 0, right: 47, bottom: 21, left: 47 },
    };
  }
  if (/^iPhone (16 Pro|17|Air)\b/.test(deviceName)) {
    return {
      cutout: "dynamic-island",
      portraitSafeArea: { top: 62, right: 0, bottom: 34, left: 0 },
      landscapeSafeArea: { top: 0, right: 62, bottom: 21, left: 62 },
    };
  }
  return {
    cutout: "dynamic-island",
    portraitSafeArea: { top: 59, right: 0, bottom: 34, left: 0 },
    landscapeSafeArea: { top: 0, right: 59, bottom: 21, left: 59 },
  };
}

export function listDeviceNames(registry = playwrightDevices) {
  return Object.keys(registry).filter(
    (name) => name.startsWith("iPhone ") && !name.endsWith(" landscape"),
  );
}

export const deviceProfiles = Object.freeze(listDeviceNames());

export function validateTargetUrl(target) {
  const url = typeof target === "string" && URL.canParse(target) ? new URL(target) : null;
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    throw new PreviewError(
      "INVALID_INPUT",
      "Provide one HTTP or HTTPS URL, such as http://localhost:5173.",
    );
  }
  return url;
}

export function validateHeaders(headers = {}) {
  if (headers === null || typeof headers !== "object" || Array.isArray(headers)) {
    throw new PreviewError("INVALID_INPUT", "Headers must be an object of string values.");
  }
  if (Object.values(headers).some((value) => typeof value !== "string")) {
    throw new PreviewError("INVALID_INPUT", "Header values must be strings.");
  }
  return { ...headers };
}

function resolveRawProfile(device, landscape, registry) {
  const portrait = registry[device];
  if (!landscape) {
    return portrait;
  }
  const landscapeEntry = registry[`${device} landscape`];
  if (landscapeEntry) {
    return landscapeEntry;
  }
  return {
    ...portrait,
    viewport: {
      width: portrait.viewport.height,
      height: portrait.viewport.width,
    },
  };
}

function resolveScreenGeometry(rawProfile, landscape) {
  const base = rawProfile.screen ?? rawProfile.viewport;
  const shortSide = Math.min(base.width, base.height);
  const longSide = Math.max(base.width, base.height);
  return landscape
    ? { width: longSide, height: shortSide }
    : { width: shortSide, height: longSide };
}

export function resolveDeviceSpec(
  {
    device = defaultDevice,
    landscape = false,
    appearance = "light",
    reducedMotion = "no-preference",
    locale,
    timezone,
  } = {},
  registry = playwrightDevices,
) {
  const available = listDeviceNames(registry);
  if (!available.includes(device)) {
    throw new PreviewError(
      "UNKNOWN_DEVICE",
      `Unknown iPhone profile "${device}". Available: ${available.join(", ")}.`,
      { device, available },
    );
  }
  if (typeof landscape !== "boolean") {
    throw new PreviewError("INVALID_INPUT", "Landscape must be a boolean.");
  }
  if (!appearances.includes(appearance)) {
    throw new PreviewError("INVALID_INPUT", "Appearance must be light or dark.");
  }
  if (!reducedMotionModes.includes(reducedMotion)) {
    throw new PreviewError("INVALID_INPUT", "Reduced motion must be no-preference or reduce.");
  }
  if (locale !== undefined && (typeof locale !== "string" || !locale.trim())) {
    throw new PreviewError("INVALID_INPUT", "Locale must be a non-empty string.");
  }
  if (timezone !== undefined && (typeof timezone !== "string" || !timezone.trim())) {
    throw new PreviewError("INVALID_INPUT", "Timezone must be a non-empty string.");
  }

  const raw = resolveRawProfile(device, landscape, registry);
  const { defaultBrowserType: _defaultBrowserType, ...playwrightProfile } = raw;
  const hardware = classifyHardware(device);
  const safeArea = Object.freeze({
    ...(landscape ? hardware.landscapeSafeArea : hardware.portraitSafeArea),
  });
  const viewport = Object.freeze({ ...playwrightProfile.viewport });
  const screen = Object.freeze(resolveScreenGeometry(raw, landscape));
  const label = device + (landscape ? " landscape" : "");

  const contextOptions = {
    ...playwrightProfile,
    viewport: { ...viewport },
    screen: { ...screen },
    colorScheme: appearance,
    reducedMotion,
    ...(locale ? { locale } : {}),
    ...(timezone ? { timezoneId: timezone } : {}),
  };

  return Object.freeze({
    name: device,
    label,
    landscape,
    appearance,
    reducedMotion,
    locale: locale ?? null,
    timezone: timezone ?? null,
    viewport,
    screen,
    deviceScaleFactor: playwrightProfile.deviceScaleFactor ?? 2,
    userAgent: playwrightProfile.userAgent,
    cutout: hardware.cutout,
    safeArea,
    contextOptions,
  });
}

export function listDeviceSpecs(registry = playwrightDevices) {
  return listDeviceNames(registry).map((device) => {
    const spec = resolveDeviceSpec({ device }, registry);
    return Object.freeze({
      name: spec.name,
      viewport: spec.viewport,
      screen: spec.screen,
      deviceScaleFactor: spec.deviceScaleFactor,
      cutout: spec.cutout,
      safeArea: spec.safeArea,
    });
  });
}

export function normalizeOpenOptions(
  {
    url,
    device = defaultDevice,
    landscape = false,
    appearance = "light",
    reducedMotion = "no-preference",
    locale,
    timezone,
    headless = true,
    headers = {},
  } = {},
  registry = playwrightDevices,
) {
  const target = validateTargetUrl(url);
  const normalizedHeaders = validateHeaders(headers);
  const spec = resolveDeviceSpec(
    { device, landscape, appearance, reducedMotion, locale, timezone },
    registry,
  );
  return {
    target,
    headers: normalizedHeaders,
    headless: Boolean(headless),
    spec,
  };
}

export function summarizeDeviceSpec(spec) {
  return {
    name: spec.name,
    label: spec.label,
    landscape: spec.landscape,
    appearance: spec.appearance,
    reducedMotion: spec.reducedMotion,
    viewport: { ...spec.viewport },
    screen: { ...spec.screen },
    deviceScaleFactor: spec.deviceScaleFactor,
    cutout: spec.cutout,
    safeArea: { ...spec.safeArea },
  };
}

export function deviceEnvironmentPayload(spec) {
  return {
    name: spec.name,
    label: spec.label,
    landscape: spec.landscape,
    appearance: spec.appearance,
    reducedMotion: spec.reducedMotion,
    cutout: spec.cutout,
    deviceScaleFactor: spec.deviceScaleFactor,
    screen: { ...spec.screen },
    viewport: { ...spec.viewport },
    safeArea: { ...spec.safeArea },
  };
}

export function applyDeviceEnvironmentInPage(payload) {
  const applyVars = () => {
    const root = document.documentElement;
    if (!root) return false;
    root.style.setProperty("--safe-area-inset-top", `${payload.safeArea.top}px`);
    root.style.setProperty("--safe-area-inset-right", `${payload.safeArea.right}px`);
    root.style.setProperty("--safe-area-inset-bottom", `${payload.safeArea.bottom}px`);
    root.style.setProperty("--safe-area-inset-left", `${payload.safeArea.left}px`);
    return true;
  };
  if (!applyVars()) {
    document.addEventListener("DOMContentLoaded", applyVars, { once: true });
  }
  Object.defineProperty(window, "__deviceSimulator", {
    value: Object.freeze(payload),
    configurable: true,
    writable: false,
    enumerable: true,
  });
}
