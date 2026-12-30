import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  canTailscalePeerHost,
  extractTailscaleLoginUrl,
  isTailscaleIpAddress,
  ownsTailscalePeer,
  parseTailscaleFullStatus,
  parseTailscalePrefs,
  parseTailscaleWhoIs,
} from "./tailnet.ts";

describe("tailnet parsing and authorization", () => {
  it("parses full status, filters owned untagged host peers, and excludes mobile devices", () => {
    const raw = JSON.stringify({
      BackendState: "Running",
      AuthURL: "",
      Health: [],
      Self: {
        ID: "n-self",
        HostName: "workstation",
        DNSName: "workstation.tail1234.ts.net.",
        OS: "windows",
        UserID: 42,
        TailscaleIPs: ["100.64.0.10", "fd7a:115c:a1e0::10"],
        Online: true,
      },
      Peer: {
        peer1: {
          ID: "n-linux",
          HostName: "devbox",
          DNSName: "devbox.tail1234.ts.net.",
          OS: "linux",
          UserID: 42,
          TailscaleIPs: ["100.64.0.20"],
          Online: true,
          CurAddr: "192.168.1.50:41641",
          Relay: "sin",
        },
        peer2: {
          ID: "n-phone",
          HostName: "iphone",
          DNSName: "iphone.tail1234.ts.net.",
          OS: "iOS",
          UserID: 42,
          TailscaleIPs: ["100.64.0.30"],
          Online: true,
        },
        peer3: {
          ID: "n-tagged",
          HostName: "ci-runner",
          DNSName: "ci-runner.tail1234.ts.net.",
          OS: "linux",
          UserID: 42,
          Tags: ["tag:ci"],
          TailscaleIPs: ["100.64.0.40"],
          Online: true,
        },
        peer4: {
          ID: "n-other-user",
          HostName: "friend-mac",
          DNSName: "friend-mac.tail1234.ts.net.",
          OS: "macOS",
          UserID: 99,
          TailscaleIPs: ["100.64.0.50"],
          Online: true,
        },
      },
    });

    const parsed = parseTailscaleFullStatus(raw);
    assert.isNotNull(parsed);
    assert.equal(parsed!.self.shortName, "workstation");
    assert.equal(parsed!.self.ipv4, "100.64.0.10");

    const ownedHosts = parsed!.peers.filter(
      (peer) => ownsTailscalePeer(parsed!.self, peer) && canTailscalePeerHost(peer),
    );
    assert.equal(ownedHosts.length, 1);
    assert.equal(ownedHosts[0]!.shortName, "devbox");
    assert.equal(ownedHosts[0]!.curAddr, "192.168.1.50:41641");
  });

  it("parses debug prefs including shields up, DNS, routes, exit node, and account", () => {
    const prefs = parseTailscalePrefs(
      JSON.stringify({
        WantRunning: true,
        LoggedOut: false,
        ShieldsUp: true,
        CorpDNS: true,
        RouteAll: false,
        ExitNodeIP: "100.64.0.99",
        ExitNodeAllowLANAccess: true,
        Config: {
          UserProfile: {
            LoginName: "alice@example.com",
            DisplayName: "Alice",
          },
        },
      }),
    );
    assert.isNotNull(prefs);
    assert.equal(prefs!.shieldsUp, true);
    assert.equal(prefs!.corpDns, true);
    assert.equal(prefs!.routeAll, false);
    assert.equal(prefs!.exitNode, "100.64.0.99");
    assert.equal(prefs!.exitNodeAllowLanAccess, true);
    assert.equal(prefs!.account, "alice@example.com");
  });

  it.effect("accepts untagged same-user whois peer and rejects tagged or foreign peers", () =>
    Effect.gen(function* () {
      const ok = yield* parseTailscaleWhoIs(
        JSON.stringify({
          Node: { StableID: "n-laptop", ComputedName: "laptop", Tags: [] },
          UserProfile: { ID: 42, LoginName: "alice@example.com" },
        }),
        42,
      );
      assert.equal(ok.nodeId, "n-laptop");
      assert.equal(ok.deviceName, "laptop");

      const tagged = yield* Effect.result(
        parseTailscaleWhoIs(
          JSON.stringify({
            Node: { StableID: "n-tag", ComputedName: "bot", Tags: ["tag:server"] },
            UserProfile: { ID: 42, LoginName: "alice@example.com" },
          }),
          42,
        ),
      );
      assert.equal(tagged._tag, "Failure");
      if (tagged._tag === "Failure") {
        assert.equal(tagged.failure.reason, "tagged-device");
      }

      const otherUser = yield* Effect.result(
        parseTailscaleWhoIs(
          JSON.stringify({
            Node: { StableID: "n-bob", ComputedName: "bob-pc" },
            UserProfile: { ID: 99, LoginName: "bob@example.com" },
          }),
          42,
        ),
      );
      assert.equal(otherUser._tag, "Failure");
      if (otherUser._tag === "Failure") {
        assert.equal(otherUser.failure.reason, "different-user");
      }
    }),
  );

  it("extracts login URLs and validates Tailscale IPv4/IPv6 addresses", () => {
    assert.equal(
      extractTailscaleLoginUrl(
        "To authenticate, visit:\n\thttps://login.tailscale.com/a/abc123.\n",
      ),
      "https://login.tailscale.com/a/abc123",
    );
    assert.equal(isTailscaleIpAddress("100.64.1.2"), true);
    assert.equal(isTailscaleIpAddress("::ffff:100.100.100.100"), true);
    assert.equal(isTailscaleIpAddress("fd7a:115c:a1e0::1"), true);
    assert.equal(isTailscaleIpAddress("192.168.1.5"), false);
    assert.equal(isTailscaleIpAddress("127.0.0.1"), false);
  });
});
