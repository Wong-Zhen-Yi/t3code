import { useAtomValue } from "@effect/atom-react";
import {
  deviceSimulatorDocument,
  simulatorMessage,
} from "@t3tools/client-runtime/deviceSimulator/document";
import { createDeviceSimulatorAtoms } from "@t3tools/client-runtime/state/deviceSimulator";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { AppBar } from "../../components/ui/AppBar";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAppForeground } from "../../lib/appState";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

const simulator = createDeviceSimulatorAtoms(connectionAtomRuntime);

export function DevicePreviewRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
}>) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, threadId } = route.params;
  if (!environmentId.trim() || !threadId.trim()) return null;
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Devices`} onBack={() => navigation.goBack()} />
      <DevicePreviewScreen
        environmentId={EnvironmentId.make(environmentId)}
        threadId={ThreadId.make(threadId)}
      />
    </View>
  );
}

export function DevicePreviewScreen({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const m = useMessages();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const active = focused && foreground;
  const view = useRef<WebView<object>>(null);
  const html = useMemo(() => deviceSimulatorDocument(m), [m]);
  const query = useEnvironmentQuery(
    active ? simulator.frames({ environmentId, input: { threadId } }) : null,
  );
  const allowed = useAtomValue(simulator.act.permissionAtom(environmentId));
  const act = useAtomCommand(simulator.act, { reportFailure: false });
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const receive = async (data: string) => {
    const action = simulatorMessage(data);
    if (action === "ready") return setReady(true);
    if (!action || !active || !allowed) return;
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes server frames into the native WebView.
  useEffect(() => {
    if (ready && active)
      view.current?.postMessage(
        JSON.stringify({
          kind: "deviceSimulator",
          frame: query.data,
          allowed,
          pending,
          error: error ?? query.error,
        }),
      );
  }, [active, allowed, error, pending, query.data, query.error, ready]);
  return (
    <WebView
      ref={view}
      source={{ html }}
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) => request.url === "about:blank"}
      onMessage={(event) => void receive(event.nativeEvent.data)}
      allowFileAccess={false}
      scrollEnabled={false}
      style={{ flex: 1 }}
    />
  );
}
