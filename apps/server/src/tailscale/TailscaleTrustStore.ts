import type { TailscalePendingDevice, TailscaleTrustedDevice } from "@t3tools/contracts/tailscale";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { sanitizeTailscaleLabel, type TailscaleAuthorizedPeer } from "@t3tools/tailscale";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

const TRUST_FILE_NAME = "tailscale-trusted-devices.json";
const MAX_TRUST_FILE_BYTES = 256 * 1024;
const MAX_PENDING_DEVICES = 64;

const TailscaleTrustStoreData = Schema.Struct({
  approved: Schema.Array(
    Schema.Struct({
      nodeId: Schema.String,
      deviceName: Schema.String,
      login: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
      approvedAt: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
    }),
  ),
  pending: Schema.Array(
    Schema.Struct({
      nodeId: Schema.String,
      deviceName: Schema.String,
      login: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
      lastSeen: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
    }),
  ),
});

export interface TailscaleTrustSnapshot {
  readonly approved: ReadonlyArray<TailscaleTrustedDevice>;
  readonly pending: ReadonlyArray<TailscalePendingDevice>;
}

export type TailscaleTrustDecision = "allowed" | "pending-approval";

export class TailscaleTrustStoreError extends Schema.TaggedError<TailscaleTrustStoreError>()(
  "TailscaleTrustStoreError",
  {
    operation: Schema.Literals(["read", "write"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} Tailscale trusted devices store.`;
  }
}

const EMPTY_STORE: TailscaleTrustSnapshot = {
  approved: [],
  pending: [],
};

const decodeStoreJson = Schema.decodeUnknownEffect(Schema.fromJsonString(TailscaleTrustStoreData));

function matchesApproved(
  entry: TailscaleTrustedDevice,
  nodeId: string,
  deviceName: string,
): boolean {
  if (nodeId.length > 0 && entry.nodeId.length > 0) {
    return entry.nodeId === nodeId;
  }
  return entry.deviceName.toLowerCase() === deviceName.toLowerCase();
}

function matchesQuery(nodeId: string, deviceName: string, query: string): boolean {
  const q = query.trim();
  if (q.length === 0) return false;
  return (nodeId.length > 0 && nodeId === q) || deviceName.toLowerCase() === q.toLowerCase();
}

export class TailscaleTrustStore extends Context.Service<
  TailscaleTrustStore,
  {
    readonly read: Effect.Effect<TailscaleTrustSnapshot, TailscaleTrustStoreError>;
    readonly checkPeer: (
      peer: TailscaleAuthorizedPeer,
      requireApproval: boolean,
    ) => Effect.Effect<TailscaleTrustDecision, TailscaleTrustStoreError>;
    readonly approve: (
      query: string,
    ) => Effect.Effect<TailscaleTrustedDevice | null, TailscaleTrustStoreError>;
    readonly approveDevice: (input: {
      readonly nodeId: string;
      readonly deviceName: string;
      readonly login: string;
    }) => Effect.Effect<TailscaleTrustedDevice, TailscaleTrustStoreError>;
    readonly revoke: (
      query: string,
    ) => Effect.Effect<TailscaleTrustedDevice | null, TailscaleTrustStoreError>;
    readonly dismissPending: (query: string) => Effect.Effect<boolean, TailscaleTrustStoreError>;
  }
>()("t3/tailscale/TailscaleTrustStore") {}

export const makeInDir = Effect.fn("TailscaleTrustStore.makeInDir")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(dir, TRUST_FILE_NAME);
  const lock = yield* Semaphore.make(1);

  const readUnsafe = Effect.gen(function* (): Effect.fn.Return<
    TailscaleTrustSnapshot,
    TailscaleTrustStoreError
  > {
    const exists = yield* fs
      .exists(filePath)
      .pipe(Effect.mapError((cause) => new TailscaleTrustStoreError({ operation: "read", cause })));
    if (!exists) return EMPTY_STORE;
    const info = yield* fs
      .stat(filePath)
      .pipe(Effect.mapError((cause) => new TailscaleTrustStoreError({ operation: "read", cause })));
    if (info.size > BigInt(MAX_TRUST_FILE_BYTES)) {
      return yield* new TailscaleTrustStoreError({
        operation: "read",
        cause: new Error("Tailscale trust store file exceeds maximum size."),
      });
    }
    const raw = yield* fs
      .readFileString(filePath)
      .pipe(Effect.mapError((cause) => new TailscaleTrustStoreError({ operation: "read", cause })));
    const decoded = yield* decodeStoreJson(raw).pipe(
      Effect.mapError((cause) => new TailscaleTrustStoreError({ operation: "read", cause })),
    );
    return {
      approved: decoded.approved,
      pending: decoded.pending,
    };
  });

  const encodeStoreJson = Schema.encodeEffect(fromJsonStringPretty(TailscaleTrustStoreData));

  const writeUnsafe = Effect.fn("TailscaleTrustStore.writeUnsafe")(
    function* (snapshot: TailscaleTrustSnapshot) {
      const encoded = yield* encodeStoreJson({
        approved: [...snapshot.approved],
        pending: [...snapshot.pending],
      });
      yield* fs.makeDirectory(dir, { recursive: true });
      yield* writeFileStringAtomically({
        filePath,
        contents: `${encoded}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    },
    Effect.mapError((cause) => new TailscaleTrustStoreError({ operation: "write", cause })),
  );

  const update = <A>(
    mutate: (
      store: {
        approved: Array<TailscaleTrustedDevice>;
        pending: Array<TailscalePendingDevice>;
      },
      nowSecs: number,
    ) => A,
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readUnsafe;
        const nowSecs = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        const mutable = {
          approved: [...current.approved],
          pending: [...current.pending],
        };
        const result = mutate(mutable, nowSecs);
        yield* writeUnsafe(mutable);
        return result;
      }),
    );

  const read = lock.withPermits(1)(readUnsafe);

  const checkPeer: TailscaleTrustStore["Service"]["checkPeer"] = Effect.fn(
    "TailscaleTrustStore.checkPeer",
  )(function* (peer, requireApproval) {
    if (!requireApproval) return "allowed" as const;
    return yield* update((store, nowSecs) => {
      if (store.approved.some((entry) => matchesApproved(entry, peer.nodeId, peer.deviceName))) {
        return "allowed" as const;
      }
      const nodeId = sanitizeTailscaleLabel(peer.nodeId);
      const deviceName = sanitizeTailscaleLabel(peer.deviceName);
      const login = sanitizeTailscaleLabel(peer.login);
      store.pending = store.pending.filter((entry) =>
        nodeId.length > 0 && entry.nodeId.length > 0
          ? entry.nodeId !== nodeId
          : entry.deviceName.toLowerCase() !== deviceName.toLowerCase(),
      );
      store.pending.unshift({
        nodeId,
        deviceName,
        login,
        lastSeen: nowSecs,
      });
      if (store.pending.length > MAX_PENDING_DEVICES) {
        store.pending.length = MAX_PENDING_DEVICES;
      }
      return "pending-approval" as const;
    });
  });

  const approve: TailscaleTrustStore["Service"]["approve"] = Effect.fn(
    "TailscaleTrustStore.approve",
  )(function* (query) {
    const trimmed = query.trim();
    if (trimmed.length === 0) return null;
    return yield* update((store, nowSecs) => {
      const pendingIndex = store.pending.findIndex((entry) =>
        matchesQuery(entry.nodeId, entry.deviceName, trimmed),
      );
      if (pendingIndex !== -1) {
        const [pending] = store.pending.splice(pendingIndex, 1);
        const approved: TailscaleTrustedDevice = {
          nodeId: pending!.nodeId,
          deviceName: pending!.deviceName,
          login: pending!.login,
          approvedAt: nowSecs,
        };
        store.approved = store.approved.filter(
          (entry) => !matchesApproved(entry, approved.nodeId, approved.deviceName),
        );
        store.approved.push(approved);
        return approved;
      }
      const existing = store.approved.find((entry) =>
        matchesQuery(entry.nodeId, entry.deviceName, trimmed),
      );
      return existing ?? null;
    });
  });

  const approveDevice: TailscaleTrustStore["Service"]["approveDevice"] = Effect.fn(
    "TailscaleTrustStore.approveDevice",
  )(function* (input) {
    const nodeId = sanitizeTailscaleLabel(input.nodeId.trim());
    const deviceName = sanitizeTailscaleLabel(input.deviceName.trim());
    const login = sanitizeTailscaleLabel(input.login.trim());
    return yield* update((store, nowSecs) => {
      store.pending = store.pending.filter(
        (entry) =>
          !matchesQuery(entry.nodeId, entry.deviceName, nodeId) &&
          !matchesQuery(entry.nodeId, entry.deviceName, deviceName),
      );
      const approved: TailscaleTrustedDevice = {
        nodeId,
        deviceName: deviceName.length > 0 ? deviceName : nodeId,
        login,
        approvedAt: nowSecs,
      };
      store.approved = store.approved.filter(
        (entry) => !matchesApproved(entry, approved.nodeId, approved.deviceName),
      );
      store.approved.push(approved);
      return approved;
    });
  });

  const revoke: TailscaleTrustStore["Service"]["revoke"] = Effect.fn("TailscaleTrustStore.revoke")(
    function* (query) {
      const trimmed = query.trim();
      if (trimmed.length === 0) return null;
      return yield* update((store) => {
        const index = store.approved.findIndex((entry) =>
          matchesQuery(entry.nodeId, entry.deviceName, trimmed),
        );
        if (index === -1) return null;
        const [removed] = store.approved.splice(index, 1);
        return removed ?? null;
      });
    },
  );

  const dismissPending: TailscaleTrustStore["Service"]["dismissPending"] = Effect.fn(
    "TailscaleTrustStore.dismissPending",
  )(function* (query) {
    const trimmed = query.trim();
    if (trimmed.length === 0) return false;
    return yield* update((store) => {
      const before = store.pending.length;
      store.pending = store.pending.filter(
        (entry) => !matchesQuery(entry.nodeId, entry.deviceName, trimmed),
      );
      return store.pending.length !== before;
    });
  });

  return TailscaleTrustStore.of({
    read,
    checkPeer,
    approve,
    approveDevice,
    revoke,
    dismissPending,
  });
});

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  return yield* makeInDir(config.stateDir);
});

export const layer = Layer.effect(TailscaleTrustStore, make);
