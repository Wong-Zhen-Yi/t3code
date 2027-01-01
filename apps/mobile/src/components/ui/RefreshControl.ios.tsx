import { requireNativeView } from "expo";
import type { RefreshControlProps } from "react-native";
import { withUniwind } from "uniwind";

const PullToRefresh = requireNativeView<RefreshControlProps>("T3NativeControls", "PullToRefresh");

// Keep the first native child mounted when refresh becomes available. Adding it after the
// content would make Fabric use the control as the visible-row anchor during a prepend.
function IosRefreshControl({
  enabled,
  onRefresh,
  refreshing,
  tintColor,
  progressViewOffset,
}: RefreshControlProps) {
  return (
    <PullToRefresh
      pointerEvents="none"
      style={{ position: "absolute" }}
      enabled={enabled !== false && !!onRefresh}
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={tintColor}
      progressViewOffset={progressViewOffset}
    />
  );
}

export const RefreshControl = withUniwind(IosRefreshControl);
