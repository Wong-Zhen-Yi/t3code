import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadSendResult,
} from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import {
  runResultText,
  ThreadLaunchResult,
  type ThreadTools,
  ThreadUsageError,
  titleFromMessage,
  waitForRun,
} from "./thread.ts";

interface DiscordTurn {
  readonly projectId: ProjectId;
  readonly threadId?: ThreadId;
  readonly modelSelection?: ModelSelection;
  readonly message: string;
  readonly requestId: string;
}

const needsInput = "Open the thread in T3 Code to review the pending question or approval.";

const sendDiscordMessage = Effect.fn("cli.discord.sendMessage")(function* (
  tools: ThreadTools,
  input: DiscordTurn,
) {
  const { projectId, threadId, message, requestId: clientRequestId } = input;
  if (threadId === undefined) {
    return yield* tools.call(
      "t3_thread_launch",
      {
        projectId,
        title: titleFromMessage(message),
        message,
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
        runtimeMode: "approval-required",
        clientRequestId,
      },
      ThreadLaunchResult,
    );
  }

  // A user can move or change the mode of a Discord conversation from another T3 client.
  const { thread } = yield* tools.call(
    "t3_thread_read",
    { threadId, limit: 1, runLimit: 1 },
    OrchestratorMcpThreadReadResult,
  );
  if (thread.projectId !== projectId || thread.runtimeMode !== "approval-required") {
    return { threadId, text: "Check this thread's project and approval settings in T3 Code." };
  }
  if (thread.pendingRequestCount > 0) return { threadId, text: needsInput };
  return yield* tools.call(
    "t3_thread_send",
    { threadId, message, mode: "queue", clientRequestId },
    OrchestratorMcpThreadSendResult,
  );
});

export const runDiscordTurn = Effect.fn("cli.discord.runTurn")(function* (
  tools: ThreadTools,
  input: DiscordTurn,
) {
  const turn = yield* sendDiscordMessage(tools, input).pipe(
    Effect.timeout("30 seconds"),
    Effect.mapError(
      (cause) => new ThreadUsageError({ detail: "Could not confirm delivery to T3 Code.", cause }),
    ),
  );
  if ("text" in turn) return turn;
  const { threadId, runId } = turn;
  const text = yield* Effect.gen(function* () {
    if (runId === null) return "No run started. Check the thread in T3 Code.";
    const outcome = yield* waitForRun(tools, threadId, runId);
    if (outcome.type === "needs_input") return needsInput;
    if (outcome.status !== "completed") return "The run stopped. Check the thread in T3 Code.";
    const reply = yield* runResultText(
      tools,
      threadId,
      outcome.runId ?? runId,
      "assistant_message",
    );
    return reply?.trim() || "The run finished without a text reply. Check the thread in T3 Code.";
  }).pipe(
    Effect.timeoutOrElse({
      duration: "12 minutes",
      orElse: () => Effect.succeed("I stopped waiting after 12 minutes. Check the run in T3 Code."),
    }),
    Effect.orElseSucceed(() => "Could not retrieve the reply. Check the thread in T3 Code."),
  );
  return { threadId, text };
});
