import { readBlend } from "./blend.ts";

self.onmessage = (event: MessageEvent<Uint8Array>) => {
  try {
    const scene = readBlend(event.data);
    self.postMessage(scene, {
      transfer: scene.meshes.flatMap(({ positions, indices }) => [
        positions.buffer,
        indices.buffer,
      ]),
    });
  } catch {
    self.postMessage(null, { transfer: [] });
  }
};
