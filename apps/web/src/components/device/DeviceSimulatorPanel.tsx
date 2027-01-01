import { useAtomValue } from "@effect/atom-react";
import {
  deviceSimulatorDocument,
  simulatorMessage,
} from "@t3tools/client-runtime/deviceSimulator/document";
import { createDeviceSimulatorAtoms } from "@t3tools/client-runtime/state/deviceSimulator";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

const simulator = createDeviceSimulatorAtoms(connectionAtomRuntime);

export function DeviceSimulatorPanel({
  threadRef,
  visible,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const frame = useRef<HTMLIFrameElement>(null);
  const html = deviceSimulatorDocument(m);
  const { environmentId, threadId } = threadRef;
  const query = useEnvironmentQuery(
    visible ? simulator.frames({ environmentId, input: { threadId } }) : null,
  );
  const allowed = useAtomValue(simulator.act.permissionAtom(environmentId));
  const act = useAtomCommand(simulator.act, { reportFailure: false });
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exchanges commands with the sandboxed preview document.
  useEffect(() => {
    const receive = async (event: MessageEvent<unknown>) => {
      if (event.source !== frame.current?.contentWindow) return;
      const action = simulatorMessage(event.data);
      if (!action || action === "ready" || !visible || !allowed) return;
      const navigation =
        action._tag === "open" || action._tag === "navigate" || action._tag === "configure";
      if (navigation) setPending(true);
      setError(null);
      try {
        const result = await act({ environmentId, input: { threadId, action } });
        if (result._tag === "Failure") setError(atomCommandFailureMessage(result, m));
      } finally {
        if (navigation) setPending(false);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [act, allowed, environmentId, m, threadId, visible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes server frames into the sandboxed preview document.
  useEffect(() => {
    if (ready && visible)
      frame.current?.contentWindow?.postMessage(
        {
          kind: "deviceSimulator",
          frame: query.data,
          allowed,
          pending,
          error: error ?? query.error,
        },
        "*",
      );
  }, [allowed, error, pending, query.data, query.error, ready, visible]);

  return (
    <iframe
      ref={frame}
      title={gt`Device website preview`}
      sandbox="allow-forms allow-scripts"
      srcDoc={html}
      onLoad={() => setReady(true)}
      className="size-full min-h-0 flex-1 border-0"
    />
  );
}
