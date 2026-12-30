import { describe, expect, it } from "vite-plus/test";
import { mSource } from "gt-i18n";

import { normalizeTailscaleHostAddress } from "./client.ts";
import {
  tailscaleBlockerMessage,
  tailscaleStatusHeadline,
  tailscaleStatusTone,
} from "./presentation.ts";

describe("tailscale client helpers", () => {
  it("normalizes Tailscale IP, MagicDNS, and explicit URLs", () => {
    expect(normalizeTailscaleHostAddress("100.64.0.10")).toBe("http://100.64.0.10:3773/");
    expect(normalizeTailscaleHostAddress("100.64.0.10:4000")).toBe("http://100.64.0.10:4000/");
    expect(normalizeTailscaleHostAddress("devbox.tail1234.ts.net")).toBe(
      "http://devbox.tail1234.ts.net:3773/",
    );
    expect(normalizeTailscaleHostAddress("https://devbox.tail1234.ts.net")).toBe(
      "https://devbox.tail1234.ts.net/",
    );
    expect(normalizeTailscaleHostAddress("fd7a:115c:a1e0::1")).toBe(
      "http://[fd7a:115c:a1e0::1]:3773/",
    );
    expect(normalizeTailscaleHostAddress("   ")).toBeNull();
  });

  it("derives status tone, headline, and blocker copy", () => {
    const base = {
      installed: true,
      backendState: "Running",
      running: true,
      needsLogin: false,
      shieldsUp: false,
      needsSetup: false,
      selfName: "workstation",
      selfIpv4: "100.64.0.10",
      magicDnsName: "workstation.tail1234.ts.net",
      account: "alice@example.com",
      authUrl: null,
      health: [],
      acceptDns: true,
      acceptRoutes: false,
      exitNode: null,
      exitNodeAllowLan: false,
      error: null,
    };

    expect(tailscaleStatusTone(base)).toBe("ready");
    expect(tailscaleBlockerMessage(base, mSource)).toBeNull();
    expect(tailscaleStatusHeadline(base, mSource)).toContain("workstation (100.64.0.10)");

    const shields = { ...base, shieldsUp: true, needsSetup: true };
    expect(tailscaleStatusTone(shields)).toBe("warning");
    expect(tailscaleBlockerMessage(shields, mSource)).toContain("Shields Up");

    const needsLogin = {
      ...base,
      backendState: "NeedsLogin",
      running: false,
      needsLogin: true,
      needsSetup: true,
    };
    expect(tailscaleStatusTone(needsLogin)).toBe("offline");
    expect(tailscaleStatusHeadline(needsLogin, mSource)).toBe("Sign in required");
  });
});
