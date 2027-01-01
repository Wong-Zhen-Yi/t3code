import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import {
  ComponentType,
  type APIActionRowComponent,
  type APIStringSelectComponent,
} from "discord-api-types/v10";
import * as Effect from "effect/Effect";

import type { DiscordModels } from "./discordModels.ts";

type Agent = "t3" | "hermes";
type Menu = {
  id: string;
  search?: string | undefined;
  agent?: Agent;
  choices: readonly (ModelSelection | undefined)[];
};
type Action = { search: string | undefined } | { menuId: string; value: string };

function message(content: string, menu?: APIStringSelectComponent) {
  const components: APIActionRowComponent<APIStringSelectComponent>[] = menu
    ? [{ type: ComponentType.ActionRow, components: [menu] }]
    : [];
  return { content, components, allowed_mentions: { parse: [] } };
}

export function makeModelPicker<R>(
  t3: DiscordModels<R>,
  hermes: DiscordModels<R> | undefined,
  resetThread: () => void,
) {
  const current = { t3: t3.initial, hermes: hermes?.initial };
  const name = (agent: Agent) =>
    agent === "t3" ? "Incredible" : (hermes?.title ?? "Hermes Agent");
  const label = (agent: Agent, selected?: ModelSelection) =>
    selected
      ? `${selected.instanceId} · ${selected.model}`
      : agent === "t3"
        ? "Project default"
        : (hermes?.defaultLabel ?? "Hermes default");
  // Only the last private menu is active. Never use a Discord value as a provider or model ID.
  let pending: Menu | undefined;
  const expired = () => message("This menu has expired. Run `/model` again.");
  const handle = Effect.fn("cli.discord.pickModel")(
    function* (id: string, action: Action) {
      const customId = `model:${id}`;
      let agent: Agent = "t3";
      let search: string | undefined;
      if ("search" in action) {
        search = action.search;
        if (hermes) {
          pending = { id: customId, search, choices: [] };
          return message("Which agent do you want to change?", {
            type: ComponentType.StringSelect,
            custom_id: customId,
            placeholder: "Choose an agent",
            options: [
              {
                label: "Incredible",
                value: "t3",
                description: graphemePrefix(`/t3 · ${label("t3", current.t3)}`, 100),
              },
              {
                label: graphemePrefix(name("hermes"), 100),
                value: "hermes",
                description: graphemePrefix(`/ask · ${label("hermes", current.hermes)}`, 100),
              },
            ],
          });
        }
      } else {
        const menu = pending;
        if (!menu || menu.id !== action.menuId) return expired();
        pending = undefined;
        if (menu.agent) {
          agent = menu.agent;
          const index = menu.choices.findIndex((_, i) => String(i) === action.value);
          if (index === -1) return expired();
          const selected = menu.choices[index];
          const before = current[agent];
          const settings = agent === "t3" ? t3 : hermes;
          if (!settings) return expired();
          if (before?.instanceId === selected?.instanceId && before?.model === selected?.model) {
            return message(`${name(agent)} is still using **${label(agent, selected)}**.`);
          }
          yield* settings.save(selected);
          current[agent] = selected;
          if (agent === "t3") resetThread();
          return message(
            `${name(agent)} will use **${label(agent, selected)}** for your next conversation. Send a message with \`${agent === "t3" ? "/t3" : "/ask"}\`.`,
          );
        }
        if (action.value !== "t3" && action.value !== "hermes") return expired();
        agent = action.value;
        search = menu.search;
      }
      pending = undefined;
      const settings = agent === "t3" ? t3 : hermes;
      if (!settings) return expired();
      const all = yield* settings.list(search);
      const shown = all.slice(0, 24);
      pending = {
        id: customId,
        agent,
        choices: [undefined, ...shown.map((item) => item.selection)],
      };
      const hint =
        all.length > 24
          ? " Use `/model search:` to narrow the list."
          : all.length === 0
            ? " No matching models were found."
            : "";
      return message(
        `**${name(agent)}** currently uses **${label(agent, current[agent])}**. Changing models starts a new conversation.${hint}`,
        {
          type: ComponentType.StringSelect,
          custom_id: customId,
          placeholder: "Choose a provider and model",
          options: [
            {
              label:
                agent === "t3"
                  ? "Project default"
                  : graphemePrefix(`Default · ${label(agent)}`, 100),
              value: "0",
            },
            ...shown.map(({ label }, index) => ({
              label: graphemePrefix(label, 100),
              value: String(index + 1),
            })),
          ],
        },
      );
    },
    Effect.catch((error: string) => Effect.succeed(message(error))),
  );
  return { handle, selection: () => current.t3 };
}
