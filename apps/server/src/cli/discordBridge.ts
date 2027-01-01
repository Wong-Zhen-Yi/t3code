// Adapted from Nous Research's Hermes Agent Discord adapter (MIT).
// See third-party-licenses/hermes-agent.txt for the source and license.
import type { REST } from "@discordjs/rest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  ApplicationIntegrationType,
  ChannelType,
  ComponentType,
  GatewayDispatchEvents,
  type GatewayDispatchPayload,
  InteractionContextType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
  MessageType,
  type RESTPostAPIApplicationCommandsJSONBody,
  Routes,
} from "discord-api-types/v10";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { makeModelPicker } from "./discordModelPicker.ts";
import type { DiscordModels } from "./discordModels.ts";
import {
  type DiscordPairing,
  openPairingId,
  pairingLauncher,
  pairingMessage,
  refreshPairingId,
} from "./discordPairing.ts";

export const privateCommand = {
  name: "t3",
  type: ApplicationCommandType.ChatInput,
  description: "Ask T3 Code or check the connection without a prompt",
  integration_types: [ApplicationIntegrationType.UserInstall],
  contexts: [InteractionContextType.PrivateChannel],
  options: [
    {
      name: "prompt",
      type: ApplicationCommandOptionType.String,
      description: "Message for the project agent",
    },
    {
      name: "fresh",
      type: ApplicationCommandOptionType.Boolean,
      description: "Start a new T3 Code thread",
    },
    {
      name: "share",
      type: ApplicationCommandOptionType.Boolean,
      description: "Show this response to everyone in the group",
    },
  ],
} satisfies RESTPostAPIApplicationCommandsJSONBody;

export const modelCommand = {
  ...privateCommand,
  name: "model",
  description: "Choose an agent's provider and model privately",
  options: [
    {
      type: ApplicationCommandOptionType.String,
      name: "search",
      description: "Filter by provider or model",
      max_length: 200,
    },
  ],
} satisfies RESTPostAPIApplicationCommandsJSONBody;

export const pairCommand = {
  ...privateCommand,
  name: "pair",
  description: "Post a reusable button that opens your Tailscale links privately",
  options: [],
} satisfies RESTPostAPIApplicationCommandsJSONBody;

export const helpCommand = {
  ...privateCommand,
  name: "help",
  description: "Show a private guide to the agent commands and chat options",
  options: [],
} satisfies RESTPostAPIApplicationCommandsJSONBody;

function commandHelp(hasPicker: boolean, hasHermes: boolean, hasPairing: boolean) {
  const lines = [
    "### Agent commands",
    "`/t3 prompt:What changed?` asks Incredible about this project. Run `/t3` alone to check the connection.",
  ];
  if (hasHermes) {
    lines.push(
      "`/ask prompt:Explain recursion` sends your question to Hermes in a separate conversation.",
    );
  }
  if (hasPicker) {
    lines.push(
      hasHermes
        ? "`/model` lets you choose an agent, then its provider and model. Switching starts a new conversation for that agent."
        : "`/model` lets you choose a provider and model for your next conversation.",
      "`/model search:codex` filters the model list.",
    );
  }
  if (hasPairing)
    lines.push(
      "`/pair` leaves a **Show my links** button in the group. Only you can open it. Use **Refresh** to recheck availability. Neither action uses AI tokens.",
    );
  lines.push(
    "`/help` shows this private guide.",
    "",
    hasHermes ? "**Chat options for `/t3` and `/ask`**" : "**Chat options for `/t3`**",
    "`fresh:True` starts a new conversation with your prompt.",
    "`share:True` shows the reply to the group. Replies are private by default.",
    "When sharing with `/t3`, use `fresh:True` to leave earlier messages out.",
  );
  return lines.join("\n");
}

export interface DiscordTarget {
  readonly applicationId: string;
  readonly userId: string;
  readonly channelId: string;
  readonly guildId?: string;
  readonly pairOnly?: boolean;
}

export interface DiscordRequest {
  readonly threadId?: ThreadId;
  readonly modelSelection?: ModelSelection;
  readonly message: string;
  readonly requestId: string;
}

// Discord permits five follow-ups to a user-installed command after the original reply.
function splitReply(text: string) {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > 2000) {
    if (chunks.length === 5) {
      const suffix = "\n… See T3 Code for the rest.";
      return [...chunks, graphemePrefix(rest, 2000 - suffix.length) + suffix];
    }
    const prefix = graphemePrefix(rest, 2000);
    const newline = prefix.lastIndexOf("\n");
    const part = newline > 1000 ? prefix.slice(0, newline) : prefix;
    chunks.push(part);
    rest = rest.slice(part.length).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

// Discord errors can contain interaction tokens in URLs and private messages in request bodies.
const deliver = (send: () => Promise<unknown>) =>
  Effect.tryPromise({ try: send, catch: () => "Discord delivery failed." });

const response = (content: string) => ({ content, allowed_mentions: { parse: [] } });
const threadCreated = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }));

export function makeDiscordBridge<R, E, ModelServices = never>(
  api: Pick<REST, "post" | "patch">,
  target: DiscordTarget,
  run: (request: DiscordRequest) => Effect.Effect<{ threadId: ThreadId; text: string }, E, R>,
  models?: DiscordModels<ModelServices>,
  hermes?: DiscordModels<ModelServices>,
  pairing?: DiscordPairing,
) {
  const threads = new Map<string, ThreadId>();
  const picker = models
    ? makeModelPicker(models, hermes, () => threads.delete(target.channelId))
    : undefined;
  const busy = new Set<string>();
  const seen = new Set<string>();
  function duplicate(id: string) {
    if (seen.has(id)) return true;
    seen.add(id);
    if (seen.size > 1024) seen.delete(seen.keys().next().value!);
    return false;
  }

  const ask = Effect.fn("cli.discord.ask")(function* (
    channel: string,
    id: string,
    message: string,
    fresh = false,
  ) {
    if (busy.has(channel)) return "A request is still running. Try again when it finishes.";
    busy.add(channel);
    try {
      const threadId = fresh ? undefined : threads.get(channel);
      const modelSelection = picker?.selection();
      return yield* run({
        requestId: id,
        message,
        ...(threadId ? { threadId } : {}),
        ...(modelSelection ? { modelSelection } : {}),
      }).pipe(
        Effect.match({
          onFailure: () => "Couldn't reach the agent. Check the project and server in T3 Code.",
          onSuccess: (result) => {
            threads.set(channel, result.threadId);
            if (threads.size > 256) threads.delete(threads.keys().next().value!);
            return result.text;
          },
        }),
      );
    } finally {
      busy.delete(channel);
    }
  });

  return Effect.fn("cli.discord.dispatch")(
    function* (event: GatewayDispatchPayload) {
      if (event.t === GatewayDispatchEvents.InteractionCreate && !target.guildId) {
        const interaction = event.d;
        if (interaction.application_id !== target.applicationId) return;
        const menu =
          interaction.type === InteractionType.MessageComponent &&
          interaction.data.component_type === ComponentType.StringSelect &&
          interaction.data.custom_id.startsWith("model:")
            ? interaction.data
            : undefined;
        const command =
          interaction.type === InteractionType.ApplicationCommand &&
          interaction.data.type === ApplicationCommandType.ChatInput
            ? interaction.data
            : undefined;
        const choosing = menu !== undefined || command?.name === modelCommand.name;
        const helping = command?.name === helpCommand.name;
        const button =
          interaction.type === InteractionType.MessageComponent &&
          interaction.data.component_type === ComponentType.Button
            ? interaction.data.custom_id
            : undefined;
        const launch = command?.name === pairCommand.name;
        const refreshing = button === refreshPairingId;
        const pairingRequested = launch || button === openPairingId || refreshing;
        if (target.pairOnly && !pairingRequested) return;
        if (choosing && !picker) return;
        if (!choosing && !helping && !pairingRequested && command?.name !== privateCommand.name)
          return;
        if (duplicate(interaction.id)) return;
        const { id, token, channel, user } = interaction;
        const callback = Routes.interactionCallback(id, token);
        const replyPrivately = (content: string) =>
          deliver(() =>
            api.post(callback, {
              auth: false,
              body: {
                type: InteractionResponseType.ChannelMessageWithSource,
                data: { ...response(content), flags: MessageFlags.Ephemeral },
              },
            }),
          );
        if (
          interaction.context !== InteractionContextType.PrivateChannel ||
          channel?.type !== ChannelType.GroupDM ||
          channel.id !== target.channelId ||
          user?.id !== target.userId ||
          user.bot ||
          interaction.authorizing_integration_owners?.[ApplicationIntegrationType.UserInstall] !==
            target.userId
        ) {
          yield* replyPrivately("This account or conversation isn't authorized.");
          return;
        }
        if (helping) {
          yield* replyPrivately(
            commandHelp(picker !== undefined, hermes !== undefined, pairing !== undefined),
          );
          return;
        }
        if (pairingRequested) {
          if (!pairing) {
            yield* replyPrivately("Pairing links aren't configured on this bridge.");
            return;
          }
          // Deferred updates inherit their source message's visibility. Never edit a group
          // message with private addresses, even if it has an outdated refresh button.
          if (
            refreshing &&
            (interaction.type !== InteractionType.MessageComponent ||
              !((interaction.message.flags ?? 0) & MessageFlags.Ephemeral))
          ) {
            yield* replyPrivately("Use **Show my links** to open your private links.");
            return;
          }
          // Both gateways receive the same interaction. Only the one that claims it may probe.
          if (target.pairOnly) yield* Effect.sleep("750 millis");
          const acknowledged = yield* Effect.tryPromise({
            try: () =>
              api.post(callback, {
                auth: false,
                body: launch
                  ? {
                      type: InteractionResponseType.ChannelMessageWithSource,
                      data: pairingLauncher,
                    }
                  : refreshing
                    ? { type: InteractionResponseType.DeferredMessageUpdate }
                    : {
                        type: InteractionResponseType.DeferredChannelMessageWithSource,
                        data: { flags: MessageFlags.Ephemeral },
                      },
              }),
            catch: (error) =>
              typeof error === "object" && error !== null && "code" in error && error.code === 40060
                ? "claimed"
                : "failed",
          }).pipe(Effect.result);
          if (acknowledged._tag === "Failure") {
            if (acknowledged.failure === "claimed") return;
            return yield* Effect.fail("Discord delivery failed.");
          }
          if (launch) return;
          const body = pairingMessage(yield* pairing, yield* Clock.currentTimeMillis);
          yield* deliver(() =>
            api.patch(Routes.webhookMessage(target.applicationId, token, "@original"), {
              auth: false,
              body,
            }),
          );
          yield* Console.log(refreshing ? "Refreshed /pair privately." : "Opened /pair privately.");
          return;
        }
        if (choosing && picker) {
          const search = command?.options?.find((option) => option.name === "search");
          yield* deliver(() =>
            api.post(callback, {
              auth: false,
              body: menu
                ? { type: InteractionResponseType.DeferredMessageUpdate }
                : {
                    type: InteractionResponseType.DeferredChannelMessageWithSource,
                    data: { flags: MessageFlags.Ephemeral },
                  },
            }),
          );
          const update = Routes.webhookMessage(target.applicationId, token, "@original");
          if (busy.has(channel.id)) {
            yield* deliver(() =>
              api.patch(update, {
                auth: false,
                body: {
                  ...response("A request is running. Use `/model` when it finishes."),
                  components: [],
                },
              }),
            );
            return;
          }
          busy.add(channel.id);
          try {
            const body = yield* picker.handle(
              id,
              menu
                ? { menuId: menu.custom_id, value: menu.values[0] ?? "" }
                : {
                    search:
                      search?.type === ApplicationCommandOptionType.String
                        ? search.value.trim() || undefined
                        : undefined,
                  },
            );
            yield* deliver(() => api.patch(update, { auth: false, body }));
          } finally {
            busy.delete(channel.id);
          }
          return;
        }
        if (!command) return;
        const prompt = command.options?.find((option) => option.name === "prompt");
        const message =
          prompt?.type === ApplicationCommandOptionType.String ? prompt.value.trim() : "";
        const enabled = (name: string) =>
          command.options?.some(
            (option) =>
              option.name === name &&
              option.type === ApplicationCommandOptionType.Boolean &&
              option.value === true,
          );
        const flags = enabled("share") ? 0 : MessageFlags.Ephemeral;
        // Acknowledge within Discord's three-second window before starting any agent work.
        yield* deliver(() =>
          api.post(callback, {
            auth: false,
            body: {
              type: InteractionResponseType.DeferredChannelMessageWithSource,
              data: { flags },
            },
          }),
        );
        const text = message
          ? yield* ask(channel.id, id, message, enabled("fresh"))
          : "T3 Code is connected. Use `/t3 prompt:` to ask the agent or `/help` to see all commands. Replies are private unless you choose `share:True`.";
        const parts = splitReply(text);
        for (const [index, part] of parts.entries()) {
          const body = response(part);
          yield* deliver(() =>
            index === 0
              ? api.patch(Routes.webhookMessage(target.applicationId, token, "@original"), {
                  auth: false,
                  body,
                })
              : api.post(Routes.webhook(target.applicationId, token), {
                  auth: false,
                  body: { ...body, flags },
                }),
          );
        }
        yield* Console.log(`Answered /t3 in group DM ${channel.id}.`);
        return;
      }

      if (event.t !== GatewayDispatchEvents.MessageCreate || !target.guildId) return;
      const message = event.d;
      if (
        message.guild_id !== target.guildId ||
        message.author.id !== target.userId ||
        message.author.bot ||
        message.webhook_id ||
        message.author.id === target.applicationId ||
        (message.type !== MessageType.Default && message.type !== MessageType.Reply) ||
        (message.channel_id !== target.channelId && !threads.has(message.channel_id)) ||
        !message.mentions.some((user) => user.id === target.applicationId)
      )
        return;
      const text = message.content
        .replaceAll(`<@${target.applicationId}>`, "")
        .replaceAll(`<@!${target.applicationId}>`, "")
        .trim();
      if (!text || duplicate(message.id)) return;
      let channel = message.channel_id;
      if (channel === target.channelId) {
        const raw = yield* deliver(() =>
          api.post(Routes.threads(message.channel_id, message.id), {
            body: { name: "T3 Code", auto_archive_duration: 1440 },
          }),
        );
        channel = (yield* threadCreated(raw)).id;
      }
      const reply = yield* ask(channel, message.id, text);
      for (const part of splitReply(reply)) {
        yield* deliver(() => api.post(Routes.channelMessages(channel), { body: response(part) }));
      }
      yield* Console.log(`Answered a mention in Discord thread ${channel}.`);
    },
    Effect.catch(() =>
      Console.error("Discord could not deliver a response. Check the app's permissions."),
    ),
  );
}
