import { assert, describe, it } from "@effect/vitest";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import { resolveAuthenticTailscalePeerIp } from "./TailscaleAccessService.ts";

function fakeRequest(input: {
  readonly remoteAddress?: string;
  readonly headers?: Record<string, string>;
}): HttpServerRequest.HttpServerRequest {
  return {
    source: {
      socket: {
        remoteAddress: input.remoteAddress,
      },
    },
    headers: input.headers ?? {},
  } as unknown as HttpServerRequest.HttpServerRequest;
}

describe("resolveAuthenticTailscalePeerIp", () => {
  it("accepts direct IPv4 and IPv6 Tailscale peer addresses with no proxy headers", () => {
    assert.equal(
      resolveAuthenticTailscalePeerIp(fakeRequest({ remoteAddress: "100.64.0.25" })),
      "100.64.0.25",
    );
    assert.equal(
      resolveAuthenticTailscalePeerIp(fakeRequest({ remoteAddress: "::ffff:100.100.100.100" })),
      "100.100.100.100",
    );
    assert.equal(
      resolveAuthenticTailscalePeerIp(fakeRequest({ remoteAddress: "fd7a:115c:a1e0::42" })),
      "fd7a:115c:a1e0::42",
    );
  });

  it("rejects LAN, public, and spoofed forwarded addresses", () => {
    assert.isNull(resolveAuthenticTailscalePeerIp(fakeRequest({ remoteAddress: "192.168.1.10" })));
    assert.isNull(resolveAuthenticTailscalePeerIp(fakeRequest({ remoteAddress: "8.8.8.8" })));
    assert.isNull(
      resolveAuthenticTailscalePeerIp(
        fakeRequest({
          remoteAddress: "100.64.0.25",
          headers: { "x-forwarded-for": "100.64.0.99" },
        }),
      ),
    );
    // Plain loopback without Tailscale Serve headers is rejected.
    assert.isNull(
      resolveAuthenticTailscalePeerIp(
        fakeRequest({
          remoteAddress: "127.0.0.1",
          headers: { "x-forwarded-for": "100.64.0.25" },
        }),
      ),
    );
    // Cloudflare-proxied requests are rejected even with forged headers.
    assert.isNull(
      resolveAuthenticTailscalePeerIp(
        fakeRequest({
          remoteAddress: "127.0.0.1",
          headers: {
            "cf-ray": "abc",
            "tailscale-user-login": "alice@example.com",
            "x-forwarded-for": "100.64.0.25",
          },
        }),
      ),
    );
  });

  it("accepts loopback Tailscale Serve forwarded tailnet IPs", () => {
    assert.equal(
      resolveAuthenticTailscalePeerIp(
        fakeRequest({
          remoteAddress: "127.0.0.1",
          headers: {
            "tailscale-user-login": "alice@example.com",
            "x-forwarded-for": "100.64.0.25",
          },
        }),
      ),
      "100.64.0.25",
    );
  });
});
