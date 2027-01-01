import { PortSchema, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { isTailscaleIpv4Address } from "@t3tools/tailscale";
import {
  ButtonStyle,
  ComponentType,
  MessageFlags,
  type RESTPatchAPIWebhookWithTokenMessageJSONBody,
} from "discord-api-types/v10";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { ThreadUsageError } from "./thread.ts";

const host = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9 -]{0,30}$/)),
  address: Schema.String.check(
    Schema.isPattern(/^100(?:\.(?:0|[1-9][0-9]{0,2})){3}$/),
    Schema.makeFilter(isTailscaleIpv4Address),
  ),
  computerLinkPort: PortSchema,
  rubiconPort: PortSchema,
  budgetTerminalPort: PortSchema,
  incrediblePort: PortSchema,
  incredibleEnvironmentId: TrimmedNonEmptyString,
});

const config = Schema.fromJsonString(
  Schema.Array(host).check(Schema.isMinLength(1), Schema.isMaxLength(2)),
);
const descriptor = Schema.fromJsonString(
  Schema.Struct({
    environmentId: Schema.String,
    capabilities: Schema.Struct({ tailscaleAuth: Schema.Literal(true) }),
  }),
);

type PairApp = { readonly label: string; readonly url?: string };
type PairHost = { readonly name: string; readonly apps: ReadonlyArray<PairApp> };
export type DiscordPairing = Effect.Effect<ReadonlyArray<PairHost>>;

// Match Hermes' phone checks on the tailnet interface. Never forward a cookie, follow a
// redirect, consume an event stream, or use a URL or an error message supplied by an app.
const apps = [
  {
    label: "Computer Link",
    port: "computerLinkPort",
    path: "/power/",
    api: "devices",
    mime: "application/json",
  },
  { label: "Rubicon", port: "rubiconPort", path: "/", api: "api/me", mime: "application/json" },
  {
    label: "Budget Terminal",
    port: "budgetTerminalPort",
    path: "/",
    api: "api/events",
    mime: "text/event-stream",
  },
  {
    label: "Incredible",
    port: "incrediblePort",
    path: "/",
    api: ".well-known/t3/environment",
    mime: "application/json",
  },
] as const;

function probe(fetcher: typeof fetch, url: string, mime: string, bodyMarker?: string) {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await fetcher(url, {
        signal,
        redirect: "error",
        credentials: "omit",
        headers: { Accept: mime },
      });
      try {
        if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== mime)
          return;
        if (bodyMarker === undefined) return "";
        if (!response.body) return;
        const reader = response.body.getReader();
        try {
          const decoder = new TextDecoder();
          let body = "";
          while (body.length < 65536) {
            const { done, value } = await reader.read();
            if (done) return body;
            body += decoder.decode(value, { stream: true });
            if (bodyMarker && body.includes(bodyMarker)) return body;
          }
          return;
        } finally {
          reader.releaseLock();
        }
      } finally {
        await response.body?.cancel();
      }
    },
    catch: () => "Unreachable app",
  });
}

const checkApp = Effect.fn("cli.discord.checkApp")(function* (
  machine: typeof host.Type,
  app: (typeof apps)[number],
  fetcher: typeof fetch,
): Effect.fn.Return<PairApp, string> {
  const { label, port, path, api, mime } = app;
  const url = `http://${machine.address}:${machine[port]}${path}`;
  const incredible = label === "Incredible";
  const marker = incredible ? "Incredible Agent" : `<title>${label}</title>`;
  const page = yield* probe(fetcher, url, "text/html", marker);
  if (!page?.includes(marker)) return { label };
  const result = yield* probe(fetcher, url + api, mime, incredible ? "" : undefined);
  if (result === undefined) return { label };
  if (incredible) {
    const info = yield* Schema.decodeEffect(descriptor)(result).pipe(
      Effect.mapError(() => "Invalid environment"),
    );
    if (info.environmentId !== machine.incredibleEnvironmentId) return { label };
  }
  return { label, url };
});

export function resolveDiscordPairing(
  hosts: ReadonlyArray<typeof host.Type>,
  fetcher: typeof fetch = fetch,
): DiscordPairing {
  return Effect.forEach(
    hosts,
    (machine) =>
      Effect.forEach(
        apps,
        (app) =>
          checkApp(machine, app, fetcher).pipe(
            Effect.timeout("4 seconds"),
            Effect.orElseSucceed(() => ({ label: app.label })),
          ),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((results) => ({ name: machine.name, apps: results }))),
    { concurrency: "unbounded" },
  );
}

export const makeDiscordPairing = Effect.fn("cli.discord.pairing")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const hosts = yield* fs.readFileString(file).pipe(
    Effect.flatMap(Schema.decodeEffect(config)),
    Effect.mapError(
      (cause) =>
        new ThreadUsageError({
          cause,
          detail:
            "Check --pair-config. Provide one or two Tailscale hosts with app ports and Incredible environment IDs.",
        }),
    ),
  );
  return resolveDiscordPairing(hosts);
});

export const openPairingId = "pair:open";
export const refreshPairingId = "pair:refresh";

// Keep the group message independent of the hosts and any expiring interaction token.
export const pairingLauncher = {
  content: "**Pair a device**\nOnly the app owner can open the private links.",
  allowed_mentions: { parse: [] },
  components: [
    {
      type: ComponentType.ActionRow,
      components: [
        {
          type: ComponentType.Button,
          style: ButtonStyle.Primary,
          label: "Show my links",
          custom_id: openPairingId,
        },
      ],
    },
  ],
};

export function pairingMessage(hosts: ReadonlyArray<PairHost>, checkedAt: number) {
  return {
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: { parse: [] },
    components: [
      {
        type: ComponentType.TextDisplay,
        content: `### Pair a device\nConnect to Tailscale, then choose an app. Gray buttons are unavailable.\n-# Checked <t:${Math.floor(checkedAt / 1000)}:R>`,
      },
      ...hosts.map(({ name, apps }, index) => {
        const count = apps.filter((app) => app.url).length;
        const server = apps.find((app) => app.label === "Incredible")?.url;
        const row = (start: number) => ({
          type: ComponentType.ActionRow as const,
          components: apps.slice(start, start + 2).map(({ label, url }, offset) =>
            url
              ? {
                  type: ComponentType.Button as const,
                  style: ButtonStyle.Link as const,
                  label,
                  url,
                }
              : {
                  type: ComponentType.Button as const,
                  style: ButtonStyle.Secondary as const,
                  label,
                  disabled: true,
                  custom_id: `pair:off:${index}:${start + offset}`,
                },
          ),
        });
        return {
          type: ComponentType.Container as const,
          components: [
            {
              type: ComponentType.TextDisplay as const,
              content: `**${name}** · ${count ? `${count} of ${apps.length} available` : "No apps reachable"}`,
            },
            row(0),
            row(2),
            ...(server
              ? [
                  {
                    type: ComponentType.TextDisplay as const,
                    content: `-# Incredible mobile · \`${new URL(server).host}\``,
                  },
                ]
              : []),
          ],
        };
      }),
      {
        type: ComponentType.TextDisplay,
        content:
          "-# Tap Incredible to sign in through Tailscale. In the native app, add the server address and leave the pairing code blank.",
      },
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.Button,
            style: ButtonStyle.Primary,
            label: "Refresh",
            custom_id: refreshPairingId,
          },
        ],
      },
    ],
  } satisfies RESTPatchAPIWebhookWithTokenMessageJSONBody;
}
