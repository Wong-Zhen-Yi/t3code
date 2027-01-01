import { ModelPreviewError, openModelViewer } from "@t3tools/client-runtime/model-preview";
import type { ModelPreviewFormat } from "@t3tools/shared/filePreview";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { FileSurfaceFailure, FileSurfaceLoading } from "./fileSurfaceChrome";

type Viewer = Awaited<ReturnType<typeof openModelViewer>>;
const isModelPreviewError = Schema.is(ModelPreviewError);

export default function ModelViewer(props: {
  readonly src: string;
  readonly name: string;
  readonly format: ModelPreviewFormat;
  readonly onLoad?: () => void;
  readonly onRetry?: () => void;
}) {
  const gt = useGT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [failure, setFailure] = useState<"size" | "external" | "graphics" | "load" | null>(null);
  const loaded = useEffectEvent(() => props.onLoad?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the download, worker, gestures and GPU resources for this canvas.
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const controller = new AbortController();
    const { signal } = controller;
    const lost = () => {
      controller.abort();
      setFailure("graphics");
    };
    void openModelViewer(target, props.src, props.format, signal, lost).then(
      (next) => {
        if (signal.aborted) return;
        setViewer(next);
        loaded();
      },
      (error: unknown) => {
        if (signal.aborted) return;
        setFailure(isModelPreviewError(error) ? error.code : "load");
      },
    );
    return () => controller.abort();
  }, [props.src, props.format]);

  if (failure) {
    return (
      <FileSurfaceFailure
        message={
          failure === "size"
            ? gt`This model is too large to preview.`
            : failure === "external"
              ? gt`This model uses other files. Export it as a single GLB file to preview it here.`
              : failure === "graphics"
                ? gt`3D previews require WebGL 2.`
                : gt`Could not preview this model. Try exporting it as a GLB file.`
        }
        onRetry={
          failure === "load" || failure === "graphics"
            ? (props.onRetry ?? (() => location.reload()))
            : undefined
        }
      />
    );
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <canvas
        ref={canvas}
        tabIndex={viewer ? 0 : -1}
        aria-label={props.name}
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + - Home"
        className="min-h-0 w-full flex-1 cursor-grab touch-none outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing"
        onKeyDown={(event) => {
          if (!viewer || event.altKey || event.ctrlKey || event.metaKey) return;
          switch (event.key) {
            case "ArrowLeft":
              viewer.rotate(-1, 0);
              break;
            case "ArrowRight":
              viewer.rotate(1, 0);
              break;
            case "ArrowUp":
              viewer.rotate(0, -1);
              break;
            case "ArrowDown":
              viewer.rotate(0, 1);
              break;
            case "+":
            case "=":
              viewer.zoom(0.8);
              break;
            case "-":
              viewer.zoom(1.25);
              break;
            case "Home":
              viewer.reset();
              break;
            default:
              return;
          }
          event.preventDefault();
          event.stopPropagation();
        }}
      />
      {viewer ? (
        <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2 text-xs text-muted-foreground select-none">
          <span>
            <T>Drag to rotate</T>
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label={gt`Zoom out`}
              onClick={() => viewer.zoom(1.25)}
            >
              <MinusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label={gt`Zoom in`}
              onClick={() => viewer.zoom(0.8)}
            >
              <PlusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label={gt`Reset view`}
              title={gt`Reset view`}
              onClick={viewer.reset}
            >
              <RotateCcwIcon />
            </Button>
          </div>
        </div>
      ) : (
        <FileSurfaceLoading className="absolute inset-0" />
      )}
    </div>
  );
}
