import { hostedFilePreviewUrl } from "@t3tools/shared/filePreview";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useUnloadedAssetUrl } from "../../state/assets.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { useUnadjustedBottomInset } from "../../ui/bottomInsets.ts";
import { useTheme } from "../../ui/theme.ts";
import { WebView } from "../../ui/WebView.tsx";
import { ListMessage } from "../forge/ForgeUI.tsx";

interface HostedFilePreviewProps {
  readonly kind: "epub" | "model";
  readonly url: string | null;
  readonly name: string;
  readonly mimeType?: string;
}

export function HostedFilePreview(props: HostedFilePreviewProps) {
  const file = useUnloadedAssetUrl(props.url);
  return (
    <HostedPage key={file.url} {...props} url={file.url} onLoad={() => file.setLoaded(true)} />
  );
}

function HostedPage(props: HostedFilePreviewProps & { readonly onLoad: () => void }) {
  const theme = useTheme();
  const m = useMessages();
  const bottomInset = useUnadjustedBottomInset();
  // A page that fails to load is tried once more by itself.
  const [attempt, setAttempt] = useState(0);
  const failed = attempt > 1;
  const handleLoadError = () => setAttempt(attempt + 1);
  const [loading, setLoading] = useState(true);
  const viewerUrl = props.url
    ? hostedFilePreviewUrl(props.kind, props.url, props.name, props.mimeType)
    : null;

  if (props.url === null) {
    return (
      <View layout={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
        <ActivityIndicator />
        <Text fontSize={14} color={theme.muted}>
          {m(msg("Loading file..."))}
        </Text>
      </View>
    );
  }

  if (viewerUrl === null || failed) {
    return (
      <ListMessage
        icon={props.kind === "model" ? "cube" : "book"}
        title={m(msg("No preview for this file"))}
        detail={m(msg("The file could not be rendered."))}
      />
    );
  }

  const page = viewerUrl.split("#", 1)[0] ?? viewerUrl;

  return (
    <View layout={{ flex: 1, paddingBottom: bottomInset }} style={{ background: theme.screen }}>
      <WebView
        key={attempt}
        source={{ url: viewerUrl }}
        allowedURLs={["about:blank", "about:srcdoc", page]}
        opensLinksExternally
        scrollEnabled={props.kind !== "model"}
        injectedScript={`window.ReactNativeWebView.postMessage(document.getElementById("t3-${props.kind}-preview") ? "ready" : "unavailable");`}
        onMessage={(data) => {
          if (data === "unavailable") handleLoadError();
          else if (data === "ready") {
            setLoading(false);
            props.onLoad();
          }
        }}
        onLoadEnd={() => setLoading(false)}
        onLoadError={handleLoadError}
        onTerminate={handleLoadError}
        layout={{ flex: 1 }}
      />
      {loading ? (
        <View
          layout={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
          }}
          style={{ background: theme.screen }}
        >
          <ActivityIndicator />
          <Text fontSize={14} color={theme.muted}>
            {m(msg("Loading file..."))}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
