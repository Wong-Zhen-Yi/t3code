import { REST } from "@discordjs/rest";
import { WebSocketManager, WebSocketShardEvents } from "@discordjs/ws";
import { ChannelType, GatewayIntentBits, PermissionFlagsBits, Routes } from "discord-api-types/v10";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { projectLocationFlags } from "./config.ts";
import {
  helpCommand,
  makeDiscordBridge,
  modelCommand,
  pairCommand,
  privateCommand,
} from "./discordBridge.ts";
import { makeHermesModels } from "./discordHermesModels.ts";
import { makeDiscordModels } from "./discordModels.ts";
import { makeDiscordPairing } from "./discordPairing.ts";
import { runDiscordTurn } from "./discordThread.ts";
import { reportThreadErrors, resolveProject, ThreadUsageError, withThreadTools } from "./thread.ts";

const snowflake = Schema.String.check(Schema.isPattern(/^[1-9][0-9]{16,19}$/));
const decodeApp = Schema.decodeUnknownEffect(
  Schema.Struct({
    id: snowflake,
    owner: Schema.optional(Schema.Struct({ id: snowflake })),
    team: Schema.optional(Schema.NullOr(Schema.Struct({ owner_user_id: snowflake }))),
    interactions_endpoint_url: Schema.optional(Schema.NullOr(Schema.String)),
    integration_types_config: Schema.optional(
      Schema.Struct({ "1": Schema.optional(Schema.Unknown) }),
    ),
  }),
);
const decodeChannel = Schema.decodeUnknownEffect(
  Schema.Struct({
    guild_id: snowflake,
    type: Schema.Literal(ChannelType.GuildText),
  }),
);

const setupError = (detail: string) => new ThreadUsageError({ detail });
const discordRequest = (request: () => Promise<unknown>, detail: string) =>
  Effect.tryPromise({ try: request, catch: () => setupError(detail) });

function serverInstallLink(applicationId: string, guildId: string) {
  const permissions =
    PermissionFlagsBits.ViewChannel |
    PermissionFlagsBits.SendMessages |
    PermissionFlagsBits.ReadMessageHistory |
    PermissionFlagsBits.CreatePublicThreads |
    PermissionFlagsBits.SendMessagesInThreads;
  return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot&permissions=${permissions}&guild_id=${guildId}&disable_guild_select=true`;
}

export const discordCommand = Command.make("discord", {
  ...projectLocationFlags,
  project: Flag.String("project").pipe(
    Flag.withDescription("Project ID or path. Defaults to this directory."),
    Flag.withDefault("."),
  ),
  channel: Flag.String("channel").pipe(
    Flag.withSchema(snowflake),
    Flag.withDescription("Discord group DM or server text channel ID."),
  ),
  guild: Flag.String("guild").pipe(
    Flag.withSchema(snowflake),
    Flag.withDescription("Server ID for @mentions. Omit for group DM commands."),
    Flag.optional,
  ),
  user: Flag.String("user").pipe(
    Flag.withSchema(snowflake),
    Flag.withDescription("Only accept this Discord user ID. Defaults to the app owner."),
    Flag.optional,
  ),
  pairConfig: Flag.String("pair-config").pipe(
    Flag.withDescription("JSON file listing the owner's Tailscale hosts for /pair in a group DM."),
    Flag.optional,
  ),
  pairOnly: Flag.Boolean("pair-only").pipe(
    Flag.withDescription("Run a backup listener for /pair without starting a project session."),
    Flag.withDefault(false),
  ),
  hermesDir: Flag.String("hermes-dir").pipe(
    Flag.withDescription("Directory for the standalone Hermes model picker in a group DM."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("Connect a Discord group DM or server channel to a T3 Code project."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const token = yield* Config.Redacted("DISCORD_BOT_TOKEN").pipe(
        Effect.mapError(() => setupError("Set DISCORD_BOT_TOKEN in the bridge process.")),
      );
      const secret = Redacted.value(token).trim().replace(/^Bot /, "");
      if (!secret) return yield* setupError("DISCORD_BOT_TOKEN is empty.");
      const session = {
        baseDir: flags.baseDir,
        json: true,
        clientLabel: "T3 Discord",
        access: "approval-required",
      } as const;
      const guildId = Option.getOrUndefined(flags.guild);
      if (flags.pairOnly && Option.isNone(flags.pairConfig)) {
        return yield* setupError("--pair-only requires --pair-config.");
      }
      if (Option.isSome(flags.pairConfig) && guildId) {
        return yield* setupError("Pairing links are only available in a group DM.");
      }
      const pairing = Option.isSome(flags.pairConfig)
        ? yield* makeDiscordPairing(flags.pairConfig.value)
        : undefined;
      const project = flags.pairOnly
        ? undefined
        : yield* withThreadTools(session, (tools) => resolveProject(tools, flags.project));
      const api = new REST().setToken(secret);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          api.clearHashSweeper();
          api.clearHandlerSweeper();
        }),
      );
      const raw = yield* discordRequest(
        () => api.get(Routes.currentApplication()),
        "Could not authenticate with Discord. Check the bot token and network.",
      );
      const app = yield* decodeApp(raw).pipe(
        Effect.mapError(() => setupError("Unexpected Discord application details.")),
      );
      const ownerId = app.team?.owner_user_id ?? app.owner?.id;
      const userId = Option.getOrUndefined(flags.user) ?? ownerId;
      if (pairing && (!ownerId || userId !== ownerId))
        return yield* setupError("Only the Discord app owner can enable /pair.");
      if (!userId) return yield* setupError("Discord did not identify an owner. Specify --user.");
      const commands = flags.pairOnly
        ? [pairCommand]
        : [privateCommand, modelCommand, ...(pairing ? [pairCommand] : []), helpCommand];
      if (guildId) {
        const channel = yield* discordRequest(
          () => api.get(Routes.channel(flags.channel)),
          `Give the bot access to the channel. Install it with ${serverInstallLink(app.id, guildId)}`,
        );
        const invalid = () => setupError("Choose a text channel in the specified Discord server.");
        const verified = yield* decodeChannel(channel).pipe(Effect.mapError(invalid));
        if (verified.guild_id !== guildId) return yield* invalid();
      } else {
        if (!app.integration_types_config?.["1"] || app.interactions_endpoint_url) {
          return yield* setupError(
            "Enable User Install with applications.commands and clear the Interactions Endpoint URL in the Discord Developer Portal.",
          );
        }
        // Upsert only our commands. Replacing the registry would delete unrelated commands.
        for (const body of commands) {
          yield* discordRequest(
            () => api.post(Routes.applicationCommands(app.id), { body }),
            `Could not register /${body.name}. Check User Install and the applications.commands scope.`,
          );
        }
        yield* Console.log(
          `Add the app to your Discord account: https://discord.com/oauth2/authorize?client_id=${app.id}&integration_type=1&scope=applications.commands`,
        );
      }

      const models =
        guildId || !project
          ? undefined
          : yield* makeDiscordModels(session, {
              applicationId: app.id,
              userId,
              channelId: flags.channel,
              projectId: project.id,
            });
      const hermes =
        !guildId && !flags.pairOnly && Option.isSome(flags.hermesDir)
          ? yield* makeHermesModels(flags.hermesDir.value)
          : undefined;
      const dispatch = makeDiscordBridge(
        api,
        {
          applicationId: app.id,
          userId,
          channelId: flags.channel,
          ...(guildId ? { guildId } : {}),
          pairOnly: flags.pairOnly,
        },
        (request) =>
          project
            ? withThreadTools(session, (tools) =>
                runDiscordTurn(tools, { ...request, projectId: project.id }),
              )
            : Effect.fail(setupError("Only /pair is enabled.")),
        models,
        hermes,
        pairing,
      );
      const gateway = new WebSocketManager({
        token: secret,
        rest: api,
        intents: guildId ? GatewayIntentBits.GuildMessages : 0,
      });
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await gateway.destroy();
        }),
      );
      const submit = yield* FiberSet.makeRuntime<Effect.Services<ReturnType<typeof dispatch>>>();
      gateway.on(WebSocketShardEvents.Dispatch, (payload) => {
        submit(dispatch(payload));
      });
      const fatal = Effect.callback<never, ThreadUsageError>((resume) => {
        gateway.on(WebSocketShardEvents.Error, () => {
          resume(
            Effect.fail(
              setupError("Discord closed the connection. Check the token and gateway intents."),
            ),
          );
        });
      });
      const listen = Effect.gen(function* () {
        yield* discordRequest(() => gateway.connect(), "Could not connect to the Discord gateway.");
        yield* Console.log(
          `Listening for ${guildId ? "@mentions" : commands.map(({ name }) => "/" + name).join(", ")} in Discord channel ${flags.channel}${project ? ` for project ${project.title}` : " (backup)"}.`,
        );
        return yield* Effect.never;
      });
      return yield* Effect.raceFirst(fatal, listen);
    }).pipe(Effect.scoped, reportThreadErrors),
  ),
);
