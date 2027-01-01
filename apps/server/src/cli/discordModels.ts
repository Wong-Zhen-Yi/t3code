import { type ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestratorMcpCapabilitiesResult } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Config from "effect/Config";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveBaseDir } from "../os-jank.ts";
import { ThreadUsageError, withThreadTools } from "./thread.ts";

export interface DiscordModelChoice {
  readonly label: string;
  readonly selection: ModelSelection;
}

export interface DiscordModels<R = never> {
  readonly title?: string;
  readonly defaultLabel?: string;
  readonly initial: ModelSelection | undefined;
  readonly list: (
    search: string | undefined,
  ) => Effect.Effect<ReadonlyArray<DiscordModelChoice>, string, R>;
  readonly save: (selection: ModelSelection | undefined) => Effect.Effect<void, string>;
}

const preference = Schema.fromJsonString(
  Schema.Struct({ instanceId: ProviderInstanceId, model: TrimmedNonEmptyString }),
);

function modelChoices({ providers }: OrchestratorMcpCapabilitiesResult): DiscordModelChoice[] {
  // Show each usable account's first choice before any account's second choice.
  return providers
    .filter(
      (p) =>
        p.canRunChildTask &&
        (!p.runtimeModes?.length || p.runtimeModes.includes("approval-required")),
    )
    .flatMap(({ providerInstanceId, models }) =>
      models
        .toSorted((a, b) => Number(b.favorite === true) - Number(a.favorite === true))
        .map(({ id }, rank) => ({
          rank,
          choice: {
            label: `${providerInstanceId} · ${id}`,
            selection: { instanceId: providerInstanceId, model: id },
          },
        })),
    )
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ choice }) => choice);
}

export const makeDiscordModels = Effect.fn("cli.discord.makeModels")(function* (
  session: Parameters<typeof withThreadTools>[0],
  scope: {
    readonly applicationId: string;
    readonly userId: string;
    readonly channelId: string;
    readonly projectId: ProjectId;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const home = yield* Config.String("T3CODE_HOME").pipe(Config.option);
  const baseDir = yield* resolveBaseDir(
    Option.getOrUndefined(Option.orElse(session.baseDir, () => home)),
  );
  // Project IDs can contain characters that are unsafe in a filename.
  const key = [scope.applicationId, scope.userId, scope.channelId, scope.projectId].join("/");
  const digest = yield* Digest.Digest;
  const id = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(key));
  const filePath = path.join(baseDir, "discord", "models", `${id}.json`);
  const initial = yield* fs.readFileString(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
    Effect.flatMap((raw) =>
      raw === undefined ? Effect.undefined : Schema.decodeEffect(preference)(raw),
    ),
    Effect.mapError(
      (cause) => new ThreadUsageError({ detail: "Could not read the saved Discord model.", cause }),
    ),
  );

  const list = (search: string | undefined) =>
    withThreadTools(session, (tools) =>
      tools.call(
        "orchestrator_capabilities",
        search?.trim() ? { search: search.trim() } : {},
        OrchestratorMcpCapabilitiesResult,
      ),
    ).pipe(
      Effect.timeout("30 seconds"),
      Effect.map(modelChoices),
      Effect.mapError(() => "Could not list models. Check the T3 Code server."),
    );
  const save = (selection: ModelSelection | undefined) =>
    (selection === undefined
      ? fs.remove(filePath, { force: true })
      : Schema.encodeEffect(preference)(selection).pipe(
          Effect.flatMap((contents) => writeFileStringAtomically({ filePath, contents })),
          Effect.provideContext(services),
        )
    ).pipe(Effect.mapError(() => "Could not save the model for this group."));

  return { initial, list, save } satisfies DiscordModels<Effect.Services<ReturnType<typeof list>>>;
});
