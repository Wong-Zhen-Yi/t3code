# CLI reference (`t3`)

The `t3` command runs and manages T3 Code servers, background services, remote access, threads, workflows, and diagnostics. Run `t3 --help` or `t3 <command> --help` for full flags.

See [Install T3 Code](./install.md#command-line) for installation (`curl -fsSL https://t3.codes/install.sh | sh`, `irm https://t3.codes/install.ps1 | iex`, or `npx t3@latest`).

## Running and connecting

| Command                  | Description                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `t3 [path]` / `t3 start` | Start a foreground server and open the web app (optionally in a project directory).                                              |
| `t3 serve`               | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                     |
| `t3 app [path]`          | Open a directory as a project/thread in the running desktop app.                                                                 |
| `t3 up`                  | Interactive setup for remote access (T3 Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `t3 connect`             | Manage T3 Connect (`t3 connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                     |
| `t3 status`              | Show how other devices can reach this host (`--json`).                                                                           |
| `t3 pair`                | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                    |

## Discord

Start T3 Code, add the project, and choose a default model in project settings. Create a dedicated app in the [Discord Developer Portal](https://discord.com/developers/applications). Set `DISCORD_BOT_TOKEN` for the bridge process only. Use the application's bot token and keep it out of project files.

**Group DMs** use [Discord user installation](https://docs.discord.com/developers/tutorials/developing-a-user-installable-app). In Installation, enable **User Install** with the `applications.commands` scope. Leave **Interactions Endpoint URL** empty so Discord delivers commands over the gateway. Enable Developer Mode in Discord to copy the group channel ID.

```sh
t3 discord --channel <group-dm-id> --project .
```

Open the account installation link printed by the command and choose **Add to My Apps**. In the group, run `/help` for a private guide to the available commands and options. Run `/t3` to check the connection or `/t3 prompt:What changed?` to start a thread. Choose `fresh:True` to start over. Replies are visible only to you unless you choose `share:True`. The app receives commands and cannot join the group as a member or read the conversation.

Run `/model` to open a private provider and model picker. Choose a model to start a new conversation on your next message. Choose **Project default** to follow the project's settings again. Use `/model search:` to narrow the list. The selection survives a bridge restart and applies only to this app, group, user, and project.

If you also run a separate Hermes Agent connector, pass `--hermes-dir <directory>` to include it in the same picker. Choose the agent first, then its provider and model. Use `/ask` to chat with Hermes. The connector must publish a `models.json` catalog containing its name, default, and allowed models and read the chosen provider and model from `selection.json` before each turn. Each model entry contains `instanceId` and `model`. Keep bot tokens and provider credentials out of this directory.

**Private app links** are optional. Add `--pair-config <path>` to the group DM command. Run `/pair` once to leave a **Show my links** button in the group. Everyone can see the button. Only the Discord app owner can open it. The group message contains no addresses.

Connect your phone to Tailscale, then tap **Show my links**. Each computer has four app buttons. A gray button means the bridge couldn't verify the app. Tap **Refresh** to recheck availability. If Discord clears the private reply, tap **Show my links** again. These actions don't call an AI model, start apps or create pairing credentials.

Keep this JSON file outside your repository. Use one entry per computer, up to two. Replace the example values with your Tailscale IPv4 addresses, ports and Incredible environment IDs. Verify each ID against the running fork's `/.well-known/t3/environment` response and its local `userdata/environment-id` file.

```json
[
  {
    "name": "Windows",
    "address": "100.64.0.1",
    "computerLinkPort": 47820,
    "rubiconPort": 8420,
    "budgetTerminalPort": 8081,
    "incrediblePort": 3774,
    "incredibleEnvironmentId": "replace-with-the-host-environment-id"
  }
]
```

Tap **Incredible** to open the workspace in a browser. When you connect directly to the host's Tailscale IP, the host verifies that both devices belong to the same Tailscale account. No pairing code is needed. If the host requires device approval, approve the device there and reload the page. In the native mobile app, add the address shown for that computer and leave the pairing code blank.

To keep `/pair` available while the main bridge is offline, run the following on a second trusted computer with a private copy of the same bot token and host configuration. The backup handles only `/pair` and needs no project session.

```sh
t3 discord --channel <group-dm-id> --pair-config <path> --pair-only
```

**Server channels** use a bot installation. Enable Guild Install and run the command with both IDs. If the bot cannot see the channel, the command prints an installation link. Install it and run the command again.

```sh
t3 discord --guild <server-id> --channel <text-channel-id> --project .
```

Mention the bot with your prompt. Each top-level mention starts a public Discord thread. Mention it again inside that thread to continue. Everyone with access to the thread can see the answers. Neither mode needs Message Content Intent.

Only the Discord application owner can issue requests by default. Use `--user <user-id>` to select one other trusted account instead. That account can ask the agent to read project files and propose changes. Review approvals and questions in T3 Code. Keep the bridge running alongside the server, using the same `--base-dir` if you set one. Ctrl+C disconnects the bridge. Restarting it starts new conversations and leaves previous threads in T3 Code.

## Background service and updates

| Command               | Description                                                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t3 service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `t3 update [version]` | Update `t3` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                                    |
| `t3 install`          | Install this version as the `t3` command. To install the background service, run `t3 service install`.                                              |
| `t3 uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.t3/userdata` and `service.env`).                                        |

## Threads, projects, and workflows

| Command       | Description                                                                                                                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t3 thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-t3-thread). |
| `t3 project`  | Manage projects on the host (e.g. `t3 project add <path> --track <folder>`).                                                                                                                                                                                |
| `t3 workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                      |

## Environments, auth, themes, and policy

| Command          | Description                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t3 environment` | Name this environment on every device (`t3 environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `t3 auth`        | Manage pairing codes, sessions, and T3 Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                |
| `t3 theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                   |
| `t3 policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                               |

## Diagnostics and maintenance

| Command            | Description                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `t3 doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `t3 browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `t3 browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `t3 trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `t3 triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the T3 triage playbook.                    |
| `t3 feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
