import { assert, describe, it } from "@effect/vitest";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import {
  isDirectTailscaleBrowserRequest,
  resolveAuthenticTailscalePeerIp,
} from "./TailscaleAccessService.ts";

function fakeRequest(input: {
  readonly remoteAddress?: string;
  readonly localAddress?: string;
  readonly localPort?: number;
  readonly headers?: Record<string, string>;
}): HttpServerRequest.HttpServerRequest {
  return {
    source: {
      socket: {
        remoteAddress: input.remoteAddress,
        localAddress: input.localAddress,
        localPort: input.localPort,
      },
    },
    headers: input.headers ?? {},
  } as unknown as HttpServerRequest.HttpServerRequest;
}

describe("Tailscale browser sign-in", () => {
  const socket = {
    remoteAddress: "100.64.0.25",
    localAddress: "::ffff:100.64.0.26",
    localPort: 3774,
  };
  const headers = { host: "100.64.0.26:3774", origin: "http://100.64.0.26:3774" };
  it("only accepts the direct host origin, including its listening port", () => {
    assert.isTrue(isDirectTailscaleBrowserRequest(fakeRequest({ ...socket, headers })));
    for (const override of [
      { origin: "http://100.64.0.26:8081" },
      { origin: "https://unrelated.example" },
      { origin: "null" },
      { host: "host.example:3774", origin: "http://host.example:3774" },
      { "x-forwarded-for": "100.64.0.25" },
      { "x-forwarded-host": "100.64.0.26:3774" },
      { "x-forwarded-proto": "https" },
      { dpop: "invalid" },
    ]) {
      assert.isFalse(
        isDirectTailscaleBrowserRequest(
          fakeRequest({ ...socket, headers: { ...headers, ...override } }),
        ),
      );
    }
    assert.isFalse(
      isDirectTailscaleBrowserRequest(fakeRequest({ ...socket, headers: { host: headers.host } })),
    );
  });

  it("does not sign in a LAN, loopback or forwarded connection using claimed Tailscale headers", () => {
    for (const remoteAddress of ["192.168.1.5", "127.0.0.1", "::1", "203.0.113.8"]) {
      assert.isFalse(
        isDirectTailscaleBrowserRequest(fakeRequest({ ...socket, remoteAddress, headers })),
      );
    }
    assert.isFalse(
      isDirectTailscaleBrowserRequest(
        fakeRequest({
          ...socket,
          localAddress: "192.168.1.10",
          headers: { host: "192.168.1.10:3774", origin: "http://192.168.1.10:3774" },
        }),
      ),
    );
  });
});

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
