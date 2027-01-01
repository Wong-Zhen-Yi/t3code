import type { ModelPreviewFormat } from "@t3tools/shared/filePreview";
import {
  Box3,
  DirectionalLight,
  HemisphereLight,
  NeutralToneMapping,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  Spherical,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createRenderScheduler } from "./renderScheduler.ts";
import { disposeModel } from "./disposeModel.ts";
import { loadModel, ModelPreviewError } from "./loadModel.ts";
export { ModelPreviewError };

function studioLighting(renderer: WebGLRenderer) {
  const generator = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  try {
    return generator.fromScene(room, 0.04, 0.1, 100, { size: 128 });
  } finally {
    room.dispose();
    generator.dispose();
  }
}

export async function openModelViewer(
  canvas: HTMLCanvasElement,
  src: string,
  format: ModelPreviewFormat,
  signal: AbortSignal,
  onGraphicsError: () => void,
) {
  const model = await loadModel(src, format, signal);
  const cleanup: Array<() => void> = [() => disposeModel(model)];
  const dispose = () => {
    for (const release of cleanup.reverse()) release();
  };
  try {
    signal.throwIfAborted();
    const bounds = new Box3().setFromObject(model, true);
    const center = bounds.getCenter(new Vector3());
    const size = bounds.getSize(new Vector3());
    const radius = size.length() / 2;
    if (!Number.isFinite(radius) || radius === 0) throw new Error("Empty model");

    const context = canvas.getContext("webgl2", { alpha: true, antialias: true });
    if (!context) throw new ModelPreviewError({ code: "graphics" });
    const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
    renderer.toneMapping = NeutralToneMapping;
    renderer.toneMappingExposure = 0.85;
    cleanup.push(() => {
      renderer.dispose();
      renderer.forceContextLoss();
    });
    canvas.addEventListener("webglcontextlost", onGraphicsError);
    cleanup.push(() => canvas.removeEventListener("webglcontextlost", onGraphicsError));
    const scene = new Scene();
    const studio = studioLighting(renderer);
    cleanup.push(() => studio.dispose());
    scene.environment = studio.texture;
    scene.environmentIntensity = 0.55;
    const key = new DirectionalLight(0xfff7eb, 1.65);
    key.position.set(4, 7, 5);
    scene.add(model, key, new HemisphereLight(0xe5efff, 0xb3a599, 0.4));

    const camera = new PerspectiveCamera(36, 1, radius / 40, radius * 70);
    const controls = new OrbitControls(camera, canvas);
    cleanup.push(() => controls.dispose());
    controls.minDistance = radius * 0.05;
    controls.maxDistance = radius * 60;
    const frames = createRenderScheduler(() => renderer.render(scene, camera));
    controls.addEventListener("change", frames.invalidate);
    cleanup.push(frames.dispose);

    const flat = size.y < Math.max(size.x, size.z) / 2;
    const direction = new Vector3(0.45, flat ? 0.82 : 0.24, 1).normalize();
    let distance = 0;
    function reset() {
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(direction, distance);
      controls.update();
    }
    function zoom(factor: number) {
      camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target);
      controls.update();
    }
    function resize() {
      const { clientWidth: width, clientHeight: height } = canvas;
      if (!width || !height) return;
      renderer.setDrawingBufferSize(width, height, Math.min(window.devicePixelRatio, 2));
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      // Leave room for an entire orbit while letting tall models fill a phone screen.
      const horizontal = Math.hypot(size.x, size.z) / 2;
      const halfHeight = size.y / 2 + horizontal * direction.y;
      const previous = distance;
      distance = Math.max(
        radius * 1.2,
        radius * 0.52 +
          (1.05 * Math.max(halfHeight, horizontal / camera.aspect)) / Math.tan(Math.PI / 10),
      );
      controls.rotateSpeed = Math.max(1, height / width);
      if (previous) zoom(distance / previous);
      else reset();
      frames.invalidate();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    cleanup.push(() => observer.disconnect());
    resize();
    signal.addEventListener("abort", dispose, { once: true });
    return {
      zoom,
      reset,
      rotate(horizontal: number, vertical: number) {
        const orbit = new Spherical().setFromVector3(camera.position.clone().sub(controls.target));
        orbit.theta += (horizontal * Math.PI) / 12;
        orbit.phi += (vertical * Math.PI) / 12;
        camera.position.setFromSpherical(orbit.makeSafe()).add(controls.target);
        controls.update();
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
