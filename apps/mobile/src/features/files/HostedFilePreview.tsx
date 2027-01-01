import { hostedFilePreviewUrl } from "@t3tools/shared/filePreview";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import {
  useContentBottomInset,
  useContentTopInset,
  useUnadjustedBottomInset,
} from "../../components/ui/useBarInset";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { FilePreviewLoading, FilePreviewNotice } from "./FilePreviewFeedback";

export function HostedFilePreview(props: {
  readonly kind: "epub" | "model";
  readonly uri: string | null;
  readonly name: string;
  readonly mimeType?: string | undefined;
  readonly onLoad?: () => void;
  readonly onLoadError?: () => void;
}) {
  const gt = useGT();
  const header = useContentTopInset();
  const bottom = useContentBottomInset() + useUnadjustedBottomInset();
  const url = props.uri
    ? hostedFilePreviewUrl(props.kind, props.uri, props.name, props.mimeType)
    : null;
  const [failed, setFailed] = useState(false);
  const handleLoadError = () => {
    setFailed(true);
    props.onLoadError?.();
  };
  const cutLoad = useCutWebViewLoad(handleLoadError);
  if (!props.uri) return <FilePreviewLoading message={gt`Loading file...`} />;
  if (!url || failed) {
    return (
      <View className="flex-1 bg-sheet" style={{ paddingTop: header }}>
        <FilePreviewNotice title={gt`No preview for this file`}>
          {gt`The file could not be rendered.`}
        </FilePreviewNotice>
      </View>
    );
  }
  const page = url.split("#", 1)[0];
  return (
    <View
      className="flex-1 bg-sheet"
      style={{ flex: 1, paddingTop: header, paddingBottom: bottom }}
    >
      <WebView
        source={{ uri: url }}
        originWhitelist={["*"]}
        accessibilityLabel={props.name}
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction
        allowFileAccess={false}
        mixedContentMode="never"
        scrollEnabled={props.kind !== "model"}
        textZoom={100}
        injectedJavaScript={`window.ReactNativeWebView.postMessage(document.getElementById("t3-${props.kind}-preview") ? "ready" : "unavailable"); true;`}
        onMessage={(event) => {
          if (event.nativeEvent.data === "unavailable") setFailed(true);
        }}
        onShouldStartLoadWithRequest={(request) =>
          request.url === "about:srcdoc" ||
          request.url === "about:blank" ||
          request.url.split("#", 1)[0] === page
        }
        onOpenWindow={(event) => {
          void tryOpenWebLink(event.nativeEvent.targetUrl, "file-preview");
        }}
        onLoadStart={cutLoad.handleLoadStart}
        onLoadProgress={cutLoad.handleLoadProgress}
        onLoad={(event) => void (event.nativeEvent.loading || props.onLoad?.())}
        onLoadEnd={cutLoad.handleLoadEnd}
        onError={handleLoadError}
        onContentProcessDidTerminate={handleLoadError}
        onRenderProcessGone={handleLoadError}
        onHttpError={(event) => {
          if (event.nativeEvent.url.split("#", 1)[0] === page) handleLoadError();
        }}
        startInLoadingState
        renderLoading={() => <FilePreviewLoading message={gt`Loading file...`} />}
        style={{ flex: 1, backgroundColor: "transparent" }}
      />
    </View>
  );
}
