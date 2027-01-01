import type { ModelPreviewFormat } from "@t3tools/shared/filePreview";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Schema from "effect/Schema";
import {
  DoubleSide,
  ImageBitmapLoader,
  LoadingManager,
  Mesh,
  MeshStandardMaterial,
  Points,
  PointsMaterial,
  type Object3D,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { readBoundedResponse } from "../readBoundedResponse.ts";
import type { BlendScene } from "./blend.ts";
import { blendGroup } from "./blendGroup.ts";

export class ModelPreviewError extends Schema.TaggedError<ModelPreviewError>()(
  "ModelPreviewError",
  {
    code: Schema.Literals(["size", "external", "graphics"]),
  },
) {}

async function decodeBlend(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
  const worker = new Worker(new URL("./blend.worker.ts", import.meta.url), { type: "module" });
  const result = Promise.withResolvers<BlendScene>();
  const abort = () => result.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    worker.onmessage = (event: MessageEvent<BlendScene | null>) => {
      if (event.data) result.resolve(event.data);
      else result.reject(new Error("Unsupported Blender file"));
    };
    worker.onerror = () => result.reject(new Error("Blender worker failed"));
    worker.postMessage(bytes, [bytes.buffer]);
    return blendGroup(await result.promise);
  } finally {
    signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}

async function decodeGltf(buffer: ArrayBuffer, signal: AbortSignal) {
  // A signed URL grants one file. Accept embedded data and only the object URLs
  // Three creates for embedded buffer views, never model-supplied locations.
  const manager = new LoadingManager().setURLModifier((url) => {
    if (url.startsWith("data:") || url.startsWith("blob:")) return url;
    throw new ModelPreviewError({ code: "external" });
  });
  const loader = new GLTFLoader(manager).register((parser) => {
    const model: {
      buffers?: { uri?: string }[];
      images?: { uri?: string; bufferView?: number }[];
      textures?: { source?: number }[];
      accessors?: { count: number }[];
    } = parser.json;
    for (const resource of [...(model.buffers ?? []), ...(model.images ?? [])]) {
      if (resource.uri !== undefined && !resource.uri.startsWith("data:")) {
        throw new ModelPreviewError({ code: "external" });
      }
    }
    // Sparse accessors can expand beyond the size of the file on disk.
    let count = 0;
    for (const accessor of model.accessors ?? []) {
      if (!Number.isSafeInteger(accessor.count) || accessor.count < 0)
        throw new Error("Invalid accessor");
      count += accessor.count;
      if (count > 32_000_000) throw new ModelPreviewError({ code: "size" });
    }
    // A small GLB can contain many 4K textures. Decode them one at a time
    // and keep only preview-sized bitmaps on the GPU.
    let pending = Promise.resolve();
    const edge = Math.min(1024, Math.floor(Math.sqrt(24_000_000 / (model.images?.length || 1))));
    return {
      name: "T3_embedded_resources",
      loadTexture(index) {
        const source = model.textures?.[index]?.source;
        if (source === undefined || typeof createImageBitmap !== "function") return null;
        const view = model.images?.[source]?.bufferView;
        if (view === undefined) return null;
        const result = pending.then(async () => {
          signal.throwIfAborted();
          const data: ArrayBuffer = await parser.getDependency("bufferView", view);
          const size = readImageDimensions(new Uint8Array(data));
          const imageLoader = new ImageBitmapLoader(manager);
          if (size && Math.max(size.width, size.height) > edge) {
            const scale = edge / Math.max(size.width, size.height);
            imageLoader.setOptions({
              premultiplyAlpha: "none",
              resizeWidth: Math.max(1, Math.round(size.width * scale)),
              resizeHeight: Math.max(1, Math.round(size.height * scale)),
            });
          }
          return parser.loadTextureImage(index, source, imageLoader);
        });
        pending = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    };
  });
  return (await loader.parseAsync(buffer, "")).scene;
}

export async function loadModel(
  url: string,
  format: ModelPreviewFormat,
  signal: AbortSignal,
): Promise<Object3D> {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Browser file previews use abortable signed and local Blob URLs.
  const response = await fetch(url, { signal, credentials: "omit" });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Model download failed");
  }
  // Text geometry expands into arrays of JS numbers before conversion to GPU buffers.
  const limitMiB = format === "obj" || format === "ply" ? 32 : 128;
  const bytes = await readBoundedResponse(response, limitMiB * 1024 * 1024);
  signal.throwIfAborted();
  if (!bytes) throw new ModelPreviewError({ code: "size" });
  if (format === "blend") return decodeBlend(bytes, signal);
  if (format === "glb" || format === "gltf") return decodeGltf(bytes.buffer, signal);
  if (format === "obj") return new OBJLoader().parse(new TextDecoder().decode(bytes));
  if (format === "stl") {
    // STLLoader allocates according to the binary header's claimed face count.
    const faces = new DataView(bytes.buffer).getUint32(80, true);
    if (84 + faces * 50 !== bytes.length) {
      if (!new TextDecoder().decode(bytes.subarray(0, 9)).includes("solid"))
        throw new Error("Invalid STL");
      if (bytes.length > 32 * 1024 * 1024) throw new ModelPreviewError({ code: "size" });
    }
  }
  const geometry = (format === "stl" ? new STLLoader() : new PLYLoader()).parse(bytes.buffer);
  const vertexColors = geometry.hasAttribute("color");
  if (format === "ply" && !geometry.index) {
    return new Points(
      geometry,
      new PointsMaterial({ vertexColors, size: 2, sizeAttenuation: false }),
    );
  }
  if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals();
  const mesh = new Mesh(
    geometry,
    new MeshStandardMaterial({
      color: vertexColors ? 0xffffff : 0xb5c3d3,
      vertexColors,
      side: DoubleSide,
    }),
  );
  if (format === "stl") mesh.rotation.x = -Math.PI / 2;
  return mesh;
}
