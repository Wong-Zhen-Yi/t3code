import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as TailscaleTrustStore from "./TailscaleTrustStore.ts";

describe("TailscaleTrustStore", () => {
  it.effect("allows any same-user peer when approval is off, and gates pending peers when on", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tailscale-trust-" });
      const store = yield* TailscaleTrustStore.makeInDir(dir);
      const peer = {
        nodeId: "n-laptop",
        deviceName: "laptop",
        login: "alice@example.com",
        userId: 42,
      };

      assert.equal(yield* store.checkPeer(peer, false), "allowed");
      assert.equal(yield* store.checkPeer(peer, true), "pending-approval");

      const pendingSnapshot = yield* store.read;
      assert.equal(pendingSnapshot.pending.length, 1);
      assert.equal(pendingSnapshot.pending[0]!.nodeId, "n-laptop");
      assert.equal(pendingSnapshot.approved.length, 0);

      const approved = yield* store.approve("LAPTOP");
      assert.isNotNull(approved);
      assert.equal(approved!.nodeId, "n-laptop");
      assert.equal(yield* store.checkPeer(peer, true), "allowed");

      const revoked = yield* store.revoke("n-laptop");
      assert.isNotNull(revoked);
      assert.equal(yield* store.checkPeer(peer, true), "pending-approval");

      assert.equal(yield* store.dismissPending("laptop"), true);
      const finalSnapshot = yield* store.read;
      assert.equal(finalSnapshot.pending.length, 0);
      assert.equal(finalSnapshot.approved.length, 0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
