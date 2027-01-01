import { lazyPanel } from "~/lib/lazyPanel";
import { FileSurfaceLoading } from "./fileSurfaceChrome";

export const ModelFilePreview = lazyPanel(() => import("./ModelViewer"), <FileSurfaceLoading />);
