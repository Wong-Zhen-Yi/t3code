import { useAtomValue } from "@effect/atom-react";
import {
  deviceSimulatorDocument,
  simulatorMessage,
} from "@t3tools/client-runtime/deviceSimulator/document";
import { createDeviceSimulatorAtoms } from "@t3tools/client-runtime/state/deviceSimulator";
import { atomCommandFailureMessage, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { WebView, type PostToPage } from "../../ui/WebView.tsx";

const simulator = createDeviceSimulatorAtoms(connectionAtomRuntime);
const inactive = Atom.make(AsyncResult.initial<never, never>());

interface DeviceTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export function DevicePreviewScreen(props?: { readonly inspector?: DeviceTarget }) {
  const params = useRoute().params as DetailRoutes["ThreadDevicePreview"];
  const { environmentId, threadId } = props?.inspector ?? params;
  const m = useMessages();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const active = focused && foreground;
  const post = useRef<PostToPage | null>(null);
  const html = useMemo(() => deviceSimulatorDocument(m), [m]);
  const query = useAtomValue(
    active ? simulator.frames({ environmentId, input: { threadId } }) : inactive,
  );
  const data = AsyncResult.getOrElse(query, () => null);
  const queryError = query._tag === "Failure" ? atomCommandFailureMessage(query, m) : null;
  const allowed = useAtomValue(simulator.act.permissionAtom(environmentId));
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const receive = async (input: string) => {
    const action = simulatorMessage(input);
    if (action === "ready") return setReady(true);
    if (!action || !active || !allowed) return;
    const navigation =
      action._tag === "open" || action._tag === "navigate" || action._tag === "configure";
    if (navigation) setPending(true);
    setError(null);
    try {
      const result = await runAtomCommand(
        appAtomRegistry,
        simulator.act,
        {
          environmentId,
          input: { threadId, action },
        },
        { reportFailure: false },
      );
      if (result._tag === "Failure") setError(atomCommandFailureMessage(result, m));
    } finally {
      if (navigation) setPending(false);
    }
  };
  useEffect(() => {
    if (ready && active)
      post.current?.({
        kind: "deviceSimulator",
        frame: data,
        allowed,
        pending,
        error: error ?? queryError,
      });
  }, [active, allowed, data, error, pending, queryError, ready]);
  return (
    <WebView
      source={{ html }}
      allowedURLs={["about:blank"]}
      ephemeral
      scrollEnabled={false}
      layout={{ flex: 1 }}
      onMessage={(value) => void receive(value)}
      onAttach={(send) => {
        post.current = send;
        return () => {
          post.current = null;
        };
      }}
    />
  );
}
