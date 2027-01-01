import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Euler,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from "three";
import type { BlendScene } from "./blend.ts";

// Blender stores the order of extrinsic rotations. Three uses intrinsic rotations.
const orders = ["", "ZYX", "YZX", "ZXY", "XZY", "YXZ", "XYZ"] as const;

export function blendGroup(scene: BlendScene) {
  const objects = new Map(scene.objects.map((object) => [object.id, object]));
  const transforms = new Map<bigint, Matrix4>();
  function worldMatrix(object: BlendScene["objects"][number], depth = 0): Matrix4 {
    if (depth > 64) throw new Error("Invalid Blender object hierarchy");
    const cached = transforms.get(object.id);
    if (cached) return cached;
    const rotation = new Quaternion();
    if (object.mode === 0) {
      const [w, x, y, z] = object.quaternion;
      rotation.set(x!, y!, z!, w!).normalize();
    } else if (object.mode === -1) {
      rotation.setFromAxisAngle(new Vector3().fromArray(object.axis).normalize(), object.angle);
    } else {
      const [x, y, z] = object.euler;
      rotation.setFromEuler(new Euler(x, y, z, orders[object.mode] || "ZYX"));
    }
    const matrix = new Matrix4().compose(
      new Vector3().fromArray(object.position),
      rotation,
      new Vector3().fromArray(object.scale),
    );
    const parent = objects.get(object.parent);
    if (parent) {
      matrix.premultiply(new Matrix4().fromArray(object.parentInverse));
      matrix.premultiply(worldMatrix(parent, depth + 1));
    }
    if (!matrix.elements.every(Number.isFinite))
      throw new Error("Invalid Blender object transform");
    transforms.set(object.id, matrix);
    return matrix;
  }

  const group = new Group();
  group.rotation.x = -Math.PI / 2;
  const meshes = scene.meshes.map(({ positions, indices, groups }) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    const materials = groups.map(({ start, count, color }, slot) => {
      geometry.addGroup(start, count, slot);
      return new MeshStandardMaterial({
        color: color ? new Color().fromArray(color) : 0xbac3cd,
        side: DoubleSide,
      });
    });
    return { geometry, materials };
  });
  let draws = 0;
  let triangles = 0;
  for (const object of scene.objects) {
    if (object.hidden || object.mesh === undefined) continue;
    const { geometry, materials } = meshes[object.mesh]!;
    draws += materials.length;
    triangles += geometry.index!.count / 3;
    if (draws > 16_384 || triangles > 4_000_000) throw new Error("Too many Blender instances");
    const mesh = new Mesh(geometry, materials);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(worldMatrix(object));
    group.add(mesh);
  }
  if (!group.children.length) throw new Error("No visible Blender meshes");
  return group;
}
