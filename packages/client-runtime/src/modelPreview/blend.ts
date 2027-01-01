import { decompress } from "fzstd";

const maxBytes = 192 * 1024 * 1024;
const decoder = new TextDecoder();
const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid, unsupported or oversized Blender scene");
}

// Blender saves seekable Zstandard frames. Decode directly into slices of a bounded
// allocation so the compressed input and two copies of a large scene never coexist.
function unpack(bytes: Uint8Array) {
  check(bytes.length <= maxBytes);
  const view = viewOf(bytes);
  if (view.getUint32(0, true) !== 0xfd2fb528) return bytes;
  const count = view.getUint32(bytes.length - 9, true);
  const table = bytes.length - 9 - count * 8;
  check(
    count <= 8192 &&
      view.getUint32(bytes.length - 4, true) === 0x8f92eab1 &&
      view.getUint32(table - 8, true) === 0x184d2a5e,
  );
  let size = 0;
  for (let i = 0; i < count; i++) size += view.getUint32(table + i * 8 + 4, true);
  check(size <= maxBytes);
  const result = new Uint8Array(size);
  let src = 0;
  let dest = 0;
  for (let i = 0; i < count; i++) {
    const compressed = view.getUint32(table + i * 8, true);
    const expanded = view.getUint32(table + i * 8 + 4, true);
    check(src + compressed <= table - 8 && view.getUint32(src, true) === 0xfd2fb528);
    decompress(bytes.subarray(src, src + compressed), result.subarray(dest, dest + expanded));
    src += compressed;
    dest += expanded;
  }
  check(src === table - 8);
  return result;
}

function stringAt(block: DataView, offset: number, limit: number) {
  const bytes = new Uint8Array(
    block.buffer,
    block.byteOffset + offset,
    Math.min(limit, block.byteLength - offset),
  );
  const end = bytes.indexOf(0);
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end));
}

// Blender embeds its C struct layouts (SDNA) in each file. Derive field offsets from
// those declarations instead of guessing offsets from the Blender version.
function readLayout(dna: DataView) {
  check(dna.byteLength <= 1024 * 1024);
  let p = 0;
  function tag(name: string) {
    p = (p + 3) & ~3;
    check(stringAt(dna, p, 4) === name);
    p += 4;
  }
  function count() {
    const n = dna.getUint32(p, true);
    check(n <= 65536);
    p += 4;
    return n;
  }
  function short() {
    p += 2;
    return dna.getUint16(p - 2, true);
  }
  function names() {
    return Array.from({ length: count() }, () => {
      const name = stringAt(dna, p, 256);
      check(name.length < 256);
      p += name.length + 1;
      return name;
    });
  }
  tag("SDNA");
  tag("NAME");
  const fields = names();
  tag("TYPE");
  const types = names();
  tag("TLEN");
  const sizes = types.map(short);
  tag("STRC");
  const offsets = new Map<string, number>();
  for (let i = count(); i > 0; i--) {
    const id = short();
    const type = types[id];
    check(type);
    offsets.set(type, sizes[id]!);
    let offset = 0;
    for (let j = short(); j > 0; j--) {
      const fieldType = short();
      const name = fields[short()];
      check(name);
      offsets.set(`${type}.${name.replace(/^\*+/, "").split("[")[0]}`, offset);
      let size = name.includes("*") ? 8 : sizes[fieldType]!;
      for (const match of name.matchAll(/\[(\d+)\]/g)) size *= Number(match[1]);
      offset += size;
    }
    check(offset === sizes[id]);
  }
  return (name: string) => {
    const offset = offsets.get(name);
    check(offset !== undefined);
    return offset;
  };
}

const DATA = 0x44415441;
const pointer = (block: DataView, offset: number) => block.getBigUint64(offset, true);
const floats = (block: DataView, offset: number, n: number) =>
  Array.from({ length: n }, (_, i) => block.getFloat32(offset + i * 4, true));

/** Parse only embedded mesh data. Never resolve libraries, paths, scripts, or shader nodes. */
export function readBlend(input: Uint8Array) {
  const bytes = unpack(input);
  const view = viewOf(bytes);
  const header = stringAt(view, 0, 17);
  const large = header.startsWith("BLENDER17-01v");
  check(large || header.startsWith("BLENDER-v"));
  const headerSize = large ? 32 : 24;
  const blockSize = (p: number) =>
    large ? Number(view.getBigUint64(p + 16, true)) : view.getUint32(p + 4, true);
  const blockAt = (p: number) => {
    const size = blockSize(p);
    check(p + headerSize + size <= bytes.length);
    return new DataView(bytes.buffer, bytes.byteOffset + p + headerSize, size);
  };
  const sources = new Map<bigint, DataView>();
  const materials = new Map<bigint, DataView>();
  const models = new Map<bigint, number>();
  let dna: DataView | undefined;
  let blocks = 0;
  for (let p = large ? 17 : 12; p < bytes.length; p += headerSize + blockSize(p)) {
    check(++blocks <= 750_000);
    if (view.getUint32(p) === DATA) continue;
    const code = stringAt(view, p, 4);
    if (code === "ENDB") break;
    if (code === "DNA1") dna = blockAt(p);
    if (code === "ME") models.set(pointer(view, p + 8), p);
    if (code === "MA") materials.set(pointer(view, p + 8), blockAt(p));
    if (code === "OB") sources.set(pointer(view, p + 8), blockAt(p));
    check(models.size + materials.size + sources.size <= 20_000);
  }
  check(dna);
  const field = readLayout(dna);
  const colors = new Map(
    Array.from(materials, ([id, material]) => [id, floats(material, field("Material.r"), 3)]),
  );

  let vertices = 0;
  let corners = 0;
  let slots = 0;
  function readMesh(start: number) {
    const mesh = blockAt(start);
    const vertexCount = mesh.getUint32(field("Mesh.totvert"), true);
    const faceCount = mesh.getUint32(field("Mesh.totpoly"), true);
    const cornerCount = mesh.getUint32(field("Mesh.totloop"), true);
    if (!faceCount) return null;
    const slotCount = Math.max(1, mesh.getUint16(field("Mesh.totcol"), true));
    vertices += vertexCount;
    corners += cornerCount;
    slots += slotCount;
    check(vertices <= 2_000_000 && corners <= 6_000_000 && slots <= 16_384);
    check(faceCount * 3 <= cornerCount);

    // DATA addresses may be reused by the next mesh. They are scoped to the owning ID.
    const data = new Map<bigint, DataView>();
    for (
      let p = start + headerSize + mesh.byteLength;
      view.getUint32(p) === DATA;
      p += headerSize + blockSize(p)
    ) {
      data.set(pointer(view, p + 8), blockAt(p));
    }
    const lookup = (owner: DataView, offset: number) => data.get(pointer(owner, offset));
    const attributes = new Map<string, DataView>();
    if (large) {
      const layers = lookup(
        mesh,
        field("Mesh.attribute_storage") + field("AttributeStorage.dna_attributes"),
      );
      if (layers) {
        const stride = field("Attribute");
        check(stride > 0 && layers.byteLength <= stride * 4096);
        for (let p = 0; p < layers.byteLength; p += stride) {
          const name = lookup(layers, p + field("Attribute.name"));
          const array = lookup(layers, p + field("Attribute.data"));
          const values = array && lookup(array, field("AttributeArray.data"));
          if (name && values) attributes.set(stringAt(name, 0, 64), values);
        }
      }
    } else {
      for (const domain of ["vdata", "pdata", "ldata"]) {
        const layers = lookup(mesh, field(`Mesh.${domain}`) + field("CustomData.layers"));
        if (!layers) continue;
        const stride = field("CustomDataLayer");
        check(stride > 0 && layers.byteLength <= stride * 4096);
        for (let p = 0; p < layers.byteLength; p += stride) {
          const name = stringAt(layers, p + field("CustomDataLayer.name"), 64);
          const values = lookup(layers, p + field("CustomDataLayer.data"));
          if (values) attributes.set(name, values);
        }
      }
    }

    const points = attributes.get("position");
    const loops = attributes.get(".corner_vert");
    const offsets = lookup(mesh, field("Mesh.poly_offset_indices"));
    const materialIndices = attributes.get("material_index");
    const palette = lookup(mesh, field("Mesh.mat"));
    check(points && loops && offsets && offsets.getUint32(0, true) === 0);
    const positions = new Float32Array(vertexCount * 3);
    for (let i = 0; i < positions.length; i++) positions[i] = points.getFloat32(i * 4, true);
    check(positions.every(Number.isFinite));

    // Count by material first so alternating face colors don't produce one draw per face.
    const counts = new Uint32Array(slotCount);
    const slot = (i: number) =>
      Math.min(slotCount - 1, materialIndices?.getUint32(i * 4, true) ?? 0);
    const faceStart = (i: number) => offsets.getUint32(i * 4, true);
    for (let i = 0; i < faceCount; i++) {
      const size = faceStart(i + 1) - faceStart(i);
      check(size >= 3 && faceStart(i + 1) <= cornerCount);
      counts[slot(i)]! += (size - 2) * 3;
    }
    check(faceStart(faceCount) === cornerCount);
    let length = 0;
    const groups = Array.from(counts, (count, i) => {
      const color = palette && colors.get(pointer(palette, i * 8));
      const start = length;
      counts[i] = start;
      length += count;
      return { start, count, color };
    }).filter((group) => group.count > 0);
    const indices = new Uint32Array(length);
    const vertex = (corner: number) => loops.getUint32(corner * 4, true);
    for (let i = 0; i < faceCount; i++) {
      const material = slot(i);
      let dest = counts[material]!;
      const first = faceStart(i);
      for (let j = first + 2; j < faceStart(i + 1); j++) {
        indices[dest++] = vertex(first);
        indices[dest++] = vertex(j - 1);
        indices[dest++] = vertex(j);
      }
      counts[material] = dest;
    }
    check(indices.every((index) => index < vertexCount));
    return { positions, indices, groups };
  }

  const meshes = [];
  const meshIndices = new Map<bigint, number>();
  for (const [id, start] of models) {
    const mesh = readMesh(start);
    if (!mesh) continue;
    meshIndices.set(id, meshes.length);
    meshes.push(mesh);
  }
  // Cached view-layer flags omit helper geometry in disabled collections. Some
  // files have never evaluated a view layer and store zero for every object.
  const inViewLayer = (source: DataView) => source.getUint16(field("Object.base_flag"), true) !== 0;
  const hasViewLayer = Array.from(sources.values()).some(inViewLayer);
  const objects = Array.from(sources, ([id, source]) => ({
    id,
    mesh: meshIndices.get(pointer(source, field("Object.data"))),
    parent: pointer(source, field("Object.parent")),
    parentInverse: floats(source, field("Object.parentinv"), 16),
    position: floats(source, field("Object.loc"), 3),
    scale: floats(source, field("Object.size"), 3),
    mode: source.getInt16(field("Object.rotmode"), true),
    euler: floats(source, field("Object.rot"), 3),
    quaternion: floats(source, field("Object.quat"), 4),
    axis: floats(source, field("Object.rotAxis"), 3),
    angle: source.getFloat32(field("Object.rotAngle"), true),
    hidden:
      Boolean(source.getUint16(field("Object.restrictflag"), true) & 1) ||
      (hasViewLayer && !inViewLayer(source)),
  }));
  return { meshes, objects };
}

export type BlendScene = ReturnType<typeof readBlend>;
