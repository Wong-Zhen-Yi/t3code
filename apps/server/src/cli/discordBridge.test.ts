import type { REST } from "@discordjs/rest";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type APIStringSelectComponent,
  ApplicationCommandOptionType,
  ApplicationCommandType,
  ApplicationIntegrationType,
  ButtonStyle,
  ChannelType,
  ComponentType,
  GatewayDispatchEvents,
  type GatewayInteractionCreateDispatch,
  type GatewayMessageCreateDispatch,
  InteractionContextType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
  MessageType,
  Routes,
} from "discord-api-types/v10";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";

import { type DiscordRequest, makeDiscordBridge } from "./discordBridge.ts";
import {
  type DiscordPairing,
  openPairingId,
  refreshPairingId,
  resolveDiscordPairing,
} from "./discordPairing.ts";

const target = { applicationId: "100", channelId: "200", userId: "300" };
const user = { id: target.userId };
const channel = { id: target.channelId, type: ChannelType.GroupDM };

function command(id: string, { fresh = false, ...overrides }: Record<string, unknown> = {}) {
  return {
    t: GatewayDispatchEvents.InteractionCreate,
    d: {
      id,
      token: "interaction",
      application_id: target.applicationId,
      type: InteractionType.ApplicationCommand,
      context: InteractionContextType.PrivateChannel,
      user,
      channel,
      authorizing_integration_owners: { [ApplicationIntegrationType.UserInstall]: user.id },
      data: {
        name: "t3",
        type: ApplicationCommandType.ChatInput,
        options: [
          { name: "prompt", type: ApplicationCommandOptionType.String, value: "hello" },
          { name: "fresh", type: ApplicationCommandOptionType.Boolean, value: fresh },
        ],
      },
      ...overrides,
    },
  } as GatewayInteractionCreateDispatch;
}

function mention(id: string, overrides: Record<string, unknown> = {}) {
  return {
    t: GatewayDispatchEvents.MessageCreate,
    d: {
      id,
      guild_id: "400",
      channel_id: channel.id,
      author: user,
      type: MessageType.Default,
      content: "<@!100> hello",
      mentions: [{ id: target.applicationId }],
      ...overrides,
    },
  } as GatewayMessageCreateDispatch;
}

const selection = { instanceId: ProviderInstanceId.make("codex-work"), model: "gpt-6.1-sol" };

function modelSettings(initial?: ModelSelection) {
  return {
    initial,
    list: vi.fn((_search: string | undefined) =>
      Effect.succeed([{ label: "Work Codex", selection }]),
    ),
    save: vi
      .fn<(value: ModelSelection | undefined) => Effect.Effect<void, string>>()
      .mockReturnValue(Effect.void),
  };
}

function modelCommand(id: string, overrides: Record<string, unknown> = {}) {
  return command(id, {
    data: {
      name: "model",
      type: ApplicationCommandType.ChatInput,
      options: [{ name: "search", type: ApplicationCommandOptionType.String, value: "codex" }],
    },
    ...overrides,
  });
}

function select(
  id: string,
  menu: APIStringSelectComponent,
  index: number,
  overrides: Record<string, unknown> = {},
) {
  return command(id, {
    type: InteractionType.MessageComponent,
    data: {
      component_type: ComponentType.StringSelect,
      custom_id: menu.custom_id,
      values: [menu.options[index]?.value ?? "unknown-choice"],
    },
    ...overrides,
  });
}

function setup(
  options: {
    guildId?: string;
    text?: string;
    models?: ReturnType<typeof modelSettings>;
    hermes?: ReturnType<typeof modelSettings>;
    pairing?: DiscordPairing;
    pairOnly?: boolean;
  } = {},
) {
  const post = vi.fn<REST["post"]>().mockResolvedValue({ id: "500" });
  const patch = vi.fn<REST["patch"]>().mockResolvedValue({});
  const run = vi.fn((request: DiscordRequest) =>
    Effect.succeed({
      threadId: request.threadId ?? ThreadId.make(`t3-${request.requestId}`),
      text: options.text ?? "reply",
    }),
  );
  const dispatch = makeDiscordBridge(
    { post, patch },
    {
      ...target,
      ...(options.guildId ? { guildId: options.guildId } : {}),
      pairOnly: options.pairOnly === true,
    },
    run,
    options.models,
    options.hermes,
    options.pairing,
  );
  const lastMenu = () => {
    const body = patch.mock.lastCall?.[1]?.body as {
      components: [{ components: [APIStringSelectComponent] }];
    };
    const menu = body.components[0].components[0];
    assert.equal(menu.type, ComponentType.StringSelect);
    return menu;
  };
  return { dispatch, post, patch, run, lastMenu };
}

it.effect("checks the group, sender and installing account before acknowledging a prompt", () =>
  Effect.gen(function* () {
    const { dispatch, run, post, patch } = setup();
    const denied = [
      { channel: { ...channel, id: "other" } },
      { channel: { ...channel, type: ChannelType.DM } },
      { user: { id: "other" } },
      { authorizing_integration_owners: { [ApplicationIntegrationType.UserInstall]: "other" } },
      { authorizing_integration_owners: {} },
    ];
    for (const [index, fields] of denied.entries()) yield* dispatch(command(String(index), fields));
    expect(run).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
    assert.lengthOf(post.mock.calls, denied.length);
    for (const [, request] of post.mock.calls) {
      expect(request?.body).toMatchObject({
        type: InteractionResponseType.ChannelMessageWithSource,
        data: { flags: MessageFlags.Ephemeral },
      });
    }
  }),
);

it.effect(
  "answers /help privately without loading models or changing the active conversation",
  () =>
    Effect.gen(function* () {
      const data = { name: "help", type: ApplicationCommandType.ChatInput };
      const models = modelSettings();
      const hermes = modelSettings();
      const { dispatch, run, post, patch } = setup({
        models,
        hermes,
        pairing: Effect.die("Help must not check any hosts"),
      });
      yield* dispatch(command("1"));
      yield* dispatch(command("denied", { data, user: { id: "other" } }));
      expect(post.mock.lastCall?.[1]?.body).toMatchObject({
        type: InteractionResponseType.ChannelMessageWithSource,
        data: { flags: MessageFlags.Ephemeral, content: expect.not.stringContaining("/t3") },
      });
      yield* dispatch(command("help", { data }));
      const body = post.mock.lastCall?.[1]?.body;
      expect(body).toMatchObject({
        type: InteractionResponseType.ChannelMessageWithSource,
        data: { flags: MessageFlags.Ephemeral, allowed_mentions: { parse: [] } },
      });
      for (const text of [
        "/t3",
        "/ask",
        "/model",
        "/pair",
        "/help",
        "fresh:True",
        "share:True",
        "search:",
      ]) {
        expect(body).toMatchObject({ data: { content: expect.stringContaining(text) } });
      }
      expect(patch).toHaveBeenCalledOnce();
      expect(run).toHaveBeenCalledOnce();
      yield* dispatch(command("2"));
      expect(run.mock.lastCall?.[0].threadId).toBe("t3-1");

      const t3Only = setup({ models });
      yield* t3Only.dispatch(command("help", { data }));
      expect(t3Only.post.mock.lastCall?.[1]?.body).toMatchObject({
        type: InteractionResponseType.ChannelMessageWithSource,
        data: { content: expect.not.stringMatching(/\/(ask|pair)\b/) },
      });
      expect(models.list).not.toHaveBeenCalled();
      expect(hermes.list).not.toHaveBeenCalled();
    }),
);

const windowsApps = [
  { label: "Computer Link", url: "http://100.64.0.1:47820/power/" },
  { label: "Rubicon", url: "http://100.64.0.1:8082/" },
  { label: "Budget Terminal", url: "http://100.64.0.1:8081/" },
  { label: "Incredible", url: "http://100.64.0.1:3773/" },
];
const offlineApps = windowsApps.map(({ label }) => ({ label }));
const pairHosts = [
  { name: "Windows", apps: windowsApps },
  { name: "Ubuntu", apps: offlineApps },
];

it.effect("only links matching app pages, APIs and Tailscale-enabled Incredible environments", () =>
  Effect.gen(function* () {
    const ports = {
      computerLinkPort: 47820,
      rubiconPort: 8082,
      budgetTerminalPort: 8081,
      incrediblePort: 3773,
    };
    const hosts = [
      { ...ports, name: "Windows", address: "100.64.0.1", incredibleEnvironmentId: "env-a" },
      { ...ports, name: "Ubuntu", address: "100.64.0.2", incredibleEnvironmentId: "env-b" },
    ];
    let tailscaleAuth = true;
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const { hostname, pathname, port } = new URL(String(input));
      const windows = hostname === "100.64.0.1";
      const html = (title: string) =>
        new Response(`<title>${title}</title>`, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      if (pathname === "/power/") return html(windows ? "Computer Link" : "Computer Link Login");
      if (pathname === "/power/devices") return Response.json([]);
      if (pathname === "/api/me") return Response.json({}, { status: windows ? 200 : 403 });
      if (pathname === "/api/events")
        return windows
          ? new Response(null, { headers: { "Content-Type": "text/event-stream" } })
          : html("Sign in");
      if (pathname === "/.well-known/t3/environment")
        return Response.json({
          environmentId: "env-a",
          capabilities: { tailscaleAuth },
        });
      if (port === "8082") return html("Rubicon");
      if (port === "8081") return html("Budget Terminal");
      return html("Incredible Agent");
    });
    assert.deepStrictEqual(yield* resolveDiscordPairing(hosts, fetcher), pairHosts);
    tailscaleAuth = false;
    const [windows] = yield* resolveDiscordPairing(hosts.slice(0, 1), fetcher);
    expect(windows?.apps.at(-1)).toEqual({ label: "Incredible" });
    for (const [, options] of fetcher.mock.calls) {
      expect(options).toMatchObject({ redirect: "error", credentials: "omit" });
    }
  }),
);

function buttons(node: unknown): unknown[] {
  if (!node || typeof node !== "object") return [];
  if ("type" in node && node.type === ComponentType.Button) return [node];
  return Object.values(node).flatMap(buttons);
}

const openPairing = {
  type: InteractionType.MessageComponent,
  data: { component_type: ComponentType.Button, custom_id: openPairingId },
  message: { flags: 0 },
};

it.effect("/pair leaves one reusable group button without exposing or checking any hosts", () =>
  Effect.gen(function* () {
    const check = vi.fn(() => pairHosts);
    const { dispatch, post, patch, run } = setup({ pairing: Effect.sync(check) });
    const data = { name: "pair", type: ApplicationCommandType.ChatInput };
    yield* dispatch(command("post", { data }));
    yield* dispatch(command("post", { data }));
    expect(post).toHaveBeenCalledOnce();
    const reply = post.mock.lastCall?.[1]?.body;
    expect(reply).toMatchObject({
      type: InteractionResponseType.ChannelMessageWithSource,
      data: { allowed_mentions: { parse: [] } },
    });
    expect(reply).not.toHaveProperty("data.flags");
    expect(buttons(reply)).toEqual([
      expect.objectContaining({ custom_id: openPairingId, label: "Show my links" }),
    ]);
    expect(JSON.stringify(reply)).not.toMatch(/http|100\.|Windows|Ubuntu|interaction/i);
    expect(check).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  }),
);

it.effect(
  "only checks /pair hosts for the authorized user and returns private app buttons once",
  () =>
    Effect.gen(function* () {
      const data = { name: "pair", type: ApplicationCommandType.ChatInput };
      const check = vi.fn(() => pairHosts);
      const models = modelSettings();
      const { dispatch, post, patch, run } = setup({ models, pairing: Effect.sync(check) });
      yield* dispatch(command("sender", { data, user: { id: "other" } }));
      yield* dispatch(command("group", { data, channel: { ...channel, id: "other" } }));
      yield* dispatch(command("owner", { data, authorizing_integration_owners: {} }));
      expect(check).not.toHaveBeenCalled();
      expect(patch).not.toHaveBeenCalled();
      expect(post).toHaveBeenCalledTimes(3);
      for (const [, request] of post.mock.calls) {
        expect(request?.body).toMatchObject({
          data: { flags: MessageFlags.Ephemeral, content: expect.not.stringContaining("http") },
        });
        assert.isEmpty(buttons(request?.body));
      }
      yield* dispatch(command("other-button", { ...openPairing, user: { id: "other" } }));
      yield* dispatch(
        command("wrong-room", { ...openPairing, channel: { ...channel, id: "other" } }),
      );
      yield* dispatch(
        command("wrong-install", { ...openPairing, authorizing_integration_owners: {} }),
      );
      expect(check).not.toHaveBeenCalled();
      expect(patch).not.toHaveBeenCalled();
      post.mockClear();
      yield* dispatch(command("pair", openPairing));
      yield* dispatch(command("pair", openPairing));
      expect(post).toHaveBeenCalledExactlyOnceWith(
        Routes.interactionCallback("pair", "interaction"),
        {
          auth: false,
          body: {
            type: InteractionResponseType.DeferredChannelMessageWithSource,
            data: { flags: MessageFlags.Ephemeral },
          },
        },
      );
      expect(post).toHaveBeenCalledBefore(check);
      expect(check).toHaveBeenCalledOnce();
      expect(patch).toHaveBeenCalledExactlyOnceWith(
        Routes.webhookMessage(target.applicationId, "interaction", "@original"),
        expect.objectContaining({
          auth: false,
          body: expect.objectContaining({ flags: MessageFlags.IsComponentsV2 }),
        }),
      );
      const links = buttons(patch.mock.lastCall?.[1]?.body);
      assert.lengthOf(links, 9);
      expect(links).toContainEqual(
        expect.objectContaining({
          custom_id: refreshPairingId,
          label: "Refresh",
          style: ButtonStyle.Primary,
        }),
      );
      for (const app of windowsApps) {
        expect(links).toContainEqual(expect.objectContaining({ ...app, style: ButtonStyle.Link }));
        expect(links).toContainEqual(
          expect.objectContaining({
            label: app.label,
            style: ButtonStyle.Secondary,
            disabled: true,
          }),
        );
      }
      expect(links).not.toContainEqual(
        expect.objectContaining({ disabled: true, url: expect.anything() }),
      );
      expect(run).not.toHaveBeenCalled();
      expect(models.list).not.toHaveBeenCalled();
    }),
);

it.effect(
  "refresh rechecks ownership and replaces the original buttons without an agent turn",
  () =>
    Effect.gen(function* () {
      const check = vi.fn(() => pairHosts);
      const { dispatch, post, patch, run } = setup({ pairing: Effect.sync(check) });
      const refresh = {
        type: InteractionType.MessageComponent,
        data: { component_type: ComponentType.Button, custom_id: refreshPairingId },
        message: { flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral },
      };
      yield* dispatch(
        command("public", { ...refresh, message: { flags: MessageFlags.IsComponentsV2 } }),
      );
      yield* dispatch(command("other", { ...refresh, user: { id: "other" } }));
      expect(post.mock.lastCall?.[1]?.body).toMatchObject({
        data: { flags: MessageFlags.Ephemeral },
      });
      expect(check).not.toHaveBeenCalled();
      expect(patch).not.toHaveBeenCalled();
      yield* dispatch(command("refresh", refresh));
      yield* dispatch(command("refresh", refresh));
      expect(post.mock.lastCall?.[1]?.body).toEqual({
        type: InteractionResponseType.DeferredMessageUpdate,
      });
      expect(check).toHaveBeenCalledOnce();
      expect(patch).toHaveBeenCalledExactlyOnceWith(
        Routes.webhookMessage(target.applicationId, "interaction", "@original"),
        expect.objectContaining({
          auth: false,
          body: expect.objectContaining({ flags: MessageFlags.IsComponentsV2 }),
        }),
      );
      expect(run).not.toHaveBeenCalled();
    }),
);

it.effect("only the listener that acknowledges /pair checks hosts or edits the reply", () =>
  Effect.gen(function* () {
    const check = vi.fn(() => pairHosts);
    const { dispatch, post, patch, run } = setup({ pairOnly: true, pairing: Effect.sync(check) });
    yield* dispatch(command("t3"));
    yield* dispatch(modelCommand("model"));
    yield* dispatch(
      command("help", { data: { name: "help", type: ApplicationCommandType.ChatInput } }),
    );
    expect(post).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    post.mockRejectedValueOnce({ code: 40060 });
    const claimed = yield* Effect.forkChild(dispatch(command("claimed", openPairing)));
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(claimed);
    expect(post).toHaveBeenCalledOnce();
    expect(check).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
    const backup = yield* Effect.forkChild(dispatch(command("backup", openPairing)));
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(backup);
    expect(check).toHaveBeenCalledOnce();
    expect(patch).toHaveBeenCalledOnce();
  }),
);

it.effect(
  "cancels all four probes for a sleeping computer and keeps the other apps available",
  () =>
    Effect.gen(function* () {
      const ports = {
        computerLinkPort: 47820,
        rubiconPort: 8420,
        budgetTerminalPort: 8081,
        incrediblePort: 3774,
      };
      const hosts = [
        { ...ports, name: "Windows", address: "100.64.0.1", incredibleEnvironmentId: "env-a" },
        { ...ports, name: "Ubuntu", address: "100.64.0.2", incredibleEnvironmentId: "env-b" },
      ];
      const signals: AbortSignal[] = [];
      const fetcher: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname === hosts[0]!.address) {
          const signal = init!.signal!;
          signals.push(signal);
          return new Promise<Response>((_, reject) =>
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
          );
        }
        if (url.pathname === "/power/")
          return new Response("<title>Computer Link</title>", {
            headers: { "content-type": "text/html" },
          });
        if (url.pathname === "/power/devices") return Response.json([]);
        throw new Error("unavailable");
      };
      const fiber = yield* Effect.forkChild(resolveDiscordPairing(hosts, fetcher));
      yield* TestClock.adjust("5 seconds");
      const [windows, ubuntu] = yield* Fiber.join(fiber);
      expect(windows?.apps).toEqual(offlineApps);
      assert.lengthOf(signals, 4);
      assert.isTrue(signals.every((signal) => signal.aborted));
      expect(ubuntu?.apps[0]).toEqual({
        label: "Computer Link",
        url: "http://100.64.0.2:47820/power/",
      });
    }),
);

it.effect("restricts /model and its selection to the authorized group and account", () =>
  Effect.gen(function* () {
    const models = modelSettings();
    const { dispatch, post, run, lastMenu } = setup({ models });
    const denied = [
      { user: { id: "other" } },
      { channel: { ...channel, id: "other" } },
      { authorizing_integration_owners: { [ApplicationIntegrationType.UserInstall]: "other" } },
    ];
    for (const [index, fields] of denied.entries())
      yield* dispatch(modelCommand(`deny-${index}`, fields));
    expect(models.list).not.toHaveBeenCalled();
    yield* dispatch(modelCommand("menu"));
    expect(post.mock.lastCall?.[1]?.body).toMatchObject({
      type: InteractionResponseType.DeferredChannelMessageWithSource,
      data: { flags: MessageFlags.Ephemeral },
    });
    expect(models.list).toHaveBeenCalledWith("codex");
    const menu = lastMenu();
    for (const [index, fields] of denied.entries())
      yield* dispatch(select(`click-${index}`, menu, 1, fields));
    yield* dispatch(select("invalid", menu, 50));
    expect(models.save).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  }),
);

it.effect("switching models saves the choice and starts fresh without accepting a stale menu", () =>
  Effect.gen(function* () {
    const models = modelSettings();
    const { dispatch, lastMenu, run } = setup({ models });
    yield* dispatch(command("1"));
    yield* dispatch(modelCommand("choose"));
    const menu = lastMenu();
    yield* dispatch(select("change", menu, 1));
    yield* dispatch(select("replay", menu, 0));
    expect(models.save).toHaveBeenCalledExactlyOnceWith(selection);
    yield* dispatch(command("2"));
    expect(run).toHaveBeenLastCalledWith({
      requestId: "2",
      message: "hello",
      modelSelection: selection,
    });
    yield* dispatch(command("3", { fresh: true }));
    expect(run).toHaveBeenLastCalledWith({
      requestId: "3",
      message: "hello",
      modelSelection: selection,
    });
    yield* dispatch(modelCommand("reset"));
    yield* dispatch(select("default", lastMenu(), 0));
    expect(models.save).toHaveBeenLastCalledWith(undefined);
    yield* dispatch(command("4"));
    expect(run).toHaveBeenLastCalledWith({ requestId: "4", message: "hello" });
  }),
);

it.effect("keeps the existing conversation if saving a model fails", () =>
  Effect.gen(function* () {
    const models = modelSettings(selection);
    models.save.mockReturnValueOnce(Effect.fail("could not write settings"));
    const { dispatch, lastMenu, run } = setup({ models });
    yield* dispatch(command("1"));
    expect(run).toHaveBeenLastCalledWith({
      requestId: "1",
      message: "hello",
      modelSelection: selection,
    });
    yield* dispatch(modelCommand("choose"));
    yield* dispatch(select("reset", lastMenu(), 0));
    expect(models.save).toHaveBeenCalledExactlyOnceWith(undefined);
    yield* dispatch(command("2"));
    expect(run.mock.lastCall?.[0].threadId).toBe("t3-1");
    yield* dispatch(command("3", { fresh: true }));
    expect(run.mock.lastCall?.[0].modelSelection).toEqual(selection);
  }),
);

it.effect("choosing a Hermes model leaves the T3 conversation and settings alone", () =>
  Effect.gen(function* () {
    const models = modelSettings();
    const hermes = modelSettings();
    const { dispatch, lastMenu, run } = setup({ models, hermes });
    yield* dispatch(command("1"));
    yield* dispatch(modelCommand("choose"));
    yield* dispatch(select("agent", lastMenu(), 1));
    expect(hermes.list).toHaveBeenCalledOnce();
    yield* dispatch(select("model", lastMenu(), 1));
    expect(hermes.save).toHaveBeenCalledExactlyOnceWith(selection);
    expect(models.save).not.toHaveBeenCalled();
    yield* dispatch(command("2"));
    expect(run).toHaveBeenLastCalledWith({ requestId: "2", message: "hello", threadId: "t3-1" });
  }),
);

it.effect(
  "only starts acknowledged turns, deduplicates replays and continues the selected thread",
  () =>
    Effect.gen(function* () {
      const { dispatch, run, post } = setup();
      post.mockRejectedValueOnce(new Error("expired"));
      yield* dispatch(command("expired"));
      yield* dispatch(command("1"));
      yield* dispatch(command("1"));
      yield* dispatch(command("2"));
      yield* dispatch(command("3", { fresh: true }));
      yield* dispatch(command("4"));
      assert.deepStrictEqual(
        run.mock.calls.map(([request]) => request),
        [
          { requestId: "1", message: "hello" },
          { requestId: "2", message: "hello", threadId: ThreadId.make("t3-1") },
          { requestId: "3", message: "hello" },
          { requestId: "4", message: "hello", threadId: ThreadId.make("t3-3") },
        ],
      );
    }),
);

it.effect("defers privately and keeps long answers within the non-pinging follow-up budget", () =>
  Effect.gen(function* () {
    const { dispatch, run, post, patch } = setup({ text: "@everyone ".repeat(1500) });
    yield* dispatch(command("1"));
    expect(post).toHaveBeenCalledBefore(run);
    expect(post).toHaveBeenNthCalledWith(1, Routes.interactionCallback("1", "interaction"), {
      auth: false,
      body: {
        type: InteractionResponseType.DeferredChannelMessageWithSource,
        data: { flags: MessageFlags.Ephemeral },
      },
    });
    expect(patch).toHaveBeenCalledOnce();
    assert.lengthOf(post.mock.calls, 6);
    const replies = [...patch.mock.calls, ...post.mock.calls.slice(1)];
    for (const [index, [route, request]] of replies.entries()) {
      const followUp = index > 0;
      assert.equal(
        route,
        followUp
          ? Routes.webhook(target.applicationId, "interaction")
          : Routes.webhookMessage(target.applicationId, "interaction", "@original"),
      );
      expect(request).toMatchObject({
        auth: false,
        body: {
          content: expect.stringMatching(/^[\s\S]{1,2000}$/),
          allowed_mentions: { parse: [] },
          ...(followUp ? { flags: MessageFlags.Ephemeral } : {}),
        },
      });
    }
  }),
);

it.effect("accepts guild mentions only in the selected channel and its own created threads", () =>
  Effect.gen(function* () {
    const { dispatch, run, post } = setup({ guildId: "400" });
    yield* dispatch(mention("1", { guild_id: "other" }));
    yield* dispatch(mention("2", { channel_id: "other" }));
    yield* dispatch(mention("3", { mentions: [] }));
    yield* dispatch(mention("4", { author: { ...user, bot: true } }));
    yield* dispatch(mention("5", { webhook_id: "other" }));
    yield* dispatch(mention("6", { author: { id: "other" } }));
    post.mockRejectedValueOnce(new Error("missing thread permission"));
    yield* dispatch(mention("7"));
    expect(run).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledOnce();
    yield* dispatch(mention("8"));
    yield* dispatch(mention("9", { channel_id: "500" }));
    assert.deepStrictEqual(
      post.mock.calls.map(([route]) => route),
      [
        Routes.threads(channel.id, "7"),
        Routes.threads(channel.id, "8"),
        Routes.channelMessages("500"),
        Routes.channelMessages("500"),
      ],
    );
    assert.deepStrictEqual(
      run.mock.calls.map(([request]) => request),
      [
        { requestId: "8", message: "hello" },
        { requestId: "9", message: "hello", threadId: ThreadId.make("t3-8") },
      ],
    );
  }),
);
