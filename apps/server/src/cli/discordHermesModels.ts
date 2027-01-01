import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { DiscordModels } from "./discordModels.ts";
import { ThreadUsageError } from "./thread.ts";

const model = Schema.Struct({ instanceId: ProviderInstanceId, model: TrimmedNonEmptyString });
const preference = Schema.fromJsonString(model);
const catalog = Schema.fromJsonString(
  Schema.Struct({
    name: TrimmedNonEmptyString,
    default: model,
    models: Schema.Array(model),
  }),
);

// Only model identifiers cross the boundary. The standalone agent owns its credentials and sessions.
export const makeHermesModels = Effect.fn("cli.discord.hermesModels")(function* (
  directory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const filePath = path.resolve(directory, "selection.json");
  const readCatalog = fs.readFileString(path.resolve(directory, "models.json")).pipe(
    Effect.flatMap(Schema.decodeEffect(catalog)),
    Effect.mapError(() => "Could not read the Hermes model list."),
  );
  const info = yield* readCatalog.pipe(
    Effect.mapError((detail) => new ThreadUsageError({ detail })),
  );
  const initial = yield* fs.readFileString(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
    Effect.flatMap((raw) =>
      raw === undefined ? Effect.undefined : Schema.decodeEffect(preference)(raw),
    ),
    Effect.mapError(
      (cause) => new ThreadUsageError({ detail: "Could not read the saved Hermes model.", cause }),
    ),
  );
  const list = (search: string | undefined) =>
    readCatalog.pipe(
      Effect.map(({ models }) =>
        models
          .map((selection) => ({
            label: `${selection.instanceId} · ${selection.model}`,
            selection,
          }))
          .filter(({ label }) => !search || label.toLowerCase().includes(search.toLowerCase())),
      ),
    );
  const save = (selection: ModelSelection | undefined) =>
    (selection === undefined
      ? fs.remove(filePath, { force: true })
      : Schema.encodeEffect(preference)(selection).pipe(
          Effect.flatMap((contents) => writeFileStringAtomically({ filePath, contents })),
          Effect.provideContext(services),
        )
    ).pipe(Effect.mapError(() => "Could not save the Hermes model."));
  return {
    initial,
    list,
    save,
    title: info.name,
    defaultLabel: `${info.default.instanceId} · ${info.default.model}`,
  } satisfies DiscordModels;
});
