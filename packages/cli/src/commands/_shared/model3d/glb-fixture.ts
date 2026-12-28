/** Small GLB files for tests, written by hand so no 3D library is needed. */

type Json = Record<string, unknown>;

/** A GLB container holding `json` and `bin`. */
export function packGlb(json: Json, bin: Buffer = Buffer.alloc(0)): Buffer {
  const pad = (data: Buffer, fill: number) => Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, fill)]);
  const chunk = (type: number, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, data]);
  };
  const chunks = [chunk(0x4e4f534a, pad(Buffer.from(JSON.stringify(json)), 0x20)), ...(bin.length > 0 ? [chunk(0x004e4942, pad(bin, 0))] : [])];
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([header, body]);
}

const floats = (values: number[]) => Buffer.from(new Float32Array(values).buffer);

/** A valid tetrahedron 1 m wide, 2 m high and 1 m deep, standing on the origin: 4 vertices, 4 triangles. */
export function tetrahedron(): { json: Json & { nodes: Json[]; meshes: Json[]; accessors: Json[]; bufferViews: Json[]; buffers: Json[] }; bin: Buffer } {
  const positions = floats([0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1]);
  const indices = Buffer.from(new Uint16Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]).buffer);
  const bin = Buffer.concat([positions, indices]);
  return {
    json: {
      asset: { version: "2.0", generator: "test" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
      materials: [{}],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [1, 2, 1] },
        { bufferView: 1, componentType: 5123, count: 12, type: "SCALAR" },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: positions.length, target: 34962 },
        { buffer: 0, byteOffset: positions.length, byteLength: indices.length, target: 34963 },
      ],
      buffers: [{ byteLength: bin.length }],
    },
    bin,
  };
}

/** The tetrahedron modeled in centimeters, held at its real size by a skeleton, with one 2 s clip. */
export function skinnedTetrahedron(): Buffer {
  const { json, bin } = tetrahedron();
  // Vertices ×100; the joint is scaled by 0.01, so the mesh stands 2 m high. The mesh node's own scale must be ignored.
  const positions = floats([0, 0, 0, 100, 0, 0, 0, 200, 0, 0, 0, 100]);
  const parts = [
    positions,
    bin.subarray(48),
    Buffer.alloc(16),
    floats([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    floats([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    floats([0, 2]),
    floats([0, 0, 0, 1, 0, 0, 0, 1]),
  ];
  let offset = 0;
  json.bufferViews = parts.map((part, i) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: part.length, ...(i === 1 ? { target: 34963 } : i === 0 || i === 2 || i === 3 ? { target: 34962 } : {}) };
    offset += part.length;
    return view;
  });
  json.buffers = [{ byteLength: offset }];
  json.accessors = [
    { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [100, 200, 100] },
    { bufferView: 1, componentType: 5123, count: 12, type: "SCALAR" },
    { bufferView: 2, componentType: 5121, count: 4, type: "VEC4" },
    { bufferView: 3, componentType: 5126, count: 4, type: "VEC4" },
    { bufferView: 4, componentType: 5126, count: 1, type: "MAT4" },
    { bufferView: 5, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [2] },
    { bufferView: 6, componentType: 5126, count: 2, type: "VEC4" },
  ];
  json.scenes = [{ nodes: [0, 1] }];
  json.nodes = [{ mesh: 0, skin: 0, scale: [50, 50, 50] }, { name: "hips", scale: [0.01, 0.01, 0.01] }];
  json.meshes = [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 1, material: 0 }] }];
  return packGlb(
    {
      ...json,
      skins: [{ name: "rig", joints: [1], inverseBindMatrices: 4 }],
      animations: [{ name: "walk", samplers: [{ input: 5, output: 6 }], channels: [{ sampler: 0, target: { node: 1, path: "rotation" } }] }],
    },
    Buffer.concat(parts),
  );
}

/** A flat `cells` x `cells` grid, 1 m wide, bulging 0.2 m high: 2 * cells^2 triangles that simplify well. */
export function denseGrid(cells: number): Buffer {
  const side = cells + 1;
  const points: number[] = [];
  const triangles: number[] = [];
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) points.push(x / cells, 0.2 * Math.sin((Math.PI * x) / cells) * Math.sin((Math.PI * z) / cells), z / cells);
  }
  for (let z = 0; z < cells; z++) {
    for (let x = 0; x < cells; x++) {
      const a = z * side + x;
      triangles.push(a, a + side, a + 1, a + 1, a + side, a + side + 1);
    }
  }
  const positions = floats(points);
  const indices = Buffer.from(new Uint32Array(triangles).buffer);
  const { json } = tetrahedron();
  const top = Math.max(...new Float32Array(points).filter((_, i) => i % 3 === 1));
  json.accessors = [
    { bufferView: 0, componentType: 5126, count: points.length / 3, type: "VEC3", min: [0, 0, 0], max: [1, top, 1] },
    { bufferView: 1, componentType: 5125, count: triangles.length, type: "SCALAR" },
  ];
  json.bufferViews = [
    { buffer: 0, byteOffset: 0, byteLength: positions.length, target: 34962 },
    { buffer: 0, byteOffset: positions.length, byteLength: indices.length, target: 34963 },
  ];
  json.buffers = [{ byteLength: positions.length + indices.length }];
  return packGlb(json, Buffer.concat([positions, indices]));
}
