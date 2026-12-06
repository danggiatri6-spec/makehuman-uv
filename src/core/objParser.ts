import { BoundingBox, MeshData } from './types';

export interface ParseOBJOptions {
  name?: string;
  /** If true, exclude MakeHuman helper/joint groups (keep only actual body/skin mesh) */
  excludeMakeHumanHelpers?: boolean;
}

const HELPER_GROUP_PREFIXES = ['helper-', 'joint-', 'HelperGeometry', 'JointCubes'];

function isHelperGroup(groupName: string): boolean {
  const lower = groupName.toLowerCase();
  return HELPER_GROUP_PREFIXES.some((p) => lower.startsWith(p.toLowerCase()));
}

export function computeBoundingBox(positions: Float32Array): BoundingBox {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    return { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  }
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
  };
}

export function computeSmoothNormals(
  positions: Float32Array,
  triVerts: Uint32Array,
  vertexCount: number
): Float32Array {
  const normals = new Float32Array(vertexCount * 3);
  const triCount = triVerts.length / 3;

  for (let t = 0; t < triCount; t++) {
    const i0 = triVerts[t * 3];
    const i1 = triVerts[t * 3 + 1];
    const i2 = triVerts[t * 3 + 2];

    const ax = positions[i0 * 3];
    const ay = positions[i0 * 3 + 1];
    const az = positions[i0 * 3 + 2];

    const bx = positions[i1 * 3] - ax;
    const by = positions[i1 * 3 + 1] - ay;
    const bz = positions[i1 * 3 + 2] - az;

    const cx = positions[i2 * 3] - ax;
    const cy = positions[i2 * 3 + 1] - ay;
    const cz = positions[i2 * 3 + 2] - az;

    // Area-weighted face normal (cross product)
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;

    normals[i0 * 3] += nx;
    normals[i0 * 3 + 1] += ny;
    normals[i0 * 3 + 2] += nz;

    normals[i1 * 3] += nx;
    normals[i1 * 3 + 1] += ny;
    normals[i1 * 3 + 2] += nz;

    normals[i2 * 3] += nx;
    normals[i2 * 3 + 1] += ny;
    normals[i2 * 3 + 2] += nz;
  }

  for (let v = 0; v < vertexCount; v++) {
    const nx = normals[v * 3];
    const ny = normals[v * 3 + 1];
    const nz = normals[v * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      normals[v * 3] = nx / len;
      normals[v * 3 + 1] = ny / len;
      normals[v * 3 + 2] = nz / len;
    } else {
      normals[v * 3 + 1] = 1;
    }
  }

  return normals;
}

export function parseOBJ(text: string, options: ParseOBJOptions = {}): MeshData {
  const { name = 'mesh', excludeMakeHumanHelpers = true } = options;
  const posArr: number[] = [];
  const uvArr: number[] = [];
  const triVertArr: number[] = [];
  const triUvArr: number[] = [];
  const triGroupArr: number[] = [];
  const groupNames: string[] = ['default'];
  const groupMap = new Map<string, number>([['default', 0]]);
  let currentGroup = 'default';
  let currentGroupId = 0;

  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li].trim();
    if (!raw || raw.charCodeAt(0) === 35 /* # */) continue;

    const parts = raw.split(/\s+/);
    const tag = parts[0];

    if (tag === 'v' && parts.length >= 4) {
      posArr.push(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3]));
    } else if (tag === 'vt' && parts.length >= 3) {
      uvArr.push(parseFloat(parts[1]), parseFloat(parts[2]));
    } else if (tag === 'g' || tag === 'o') {
      const gName = parts.slice(1).join(' ') || 'default';
      currentGroup = gName;
      let gid = groupMap.get(gName);
      if (gid === undefined) {
        gid = groupNames.length;
        groupNames.push(gName);
        groupMap.set(gName, gid);
      }
      currentGroupId = gid;
    } else if (tag === 'f' && parts.length >= 4) {
      if (excludeMakeHumanHelpers && isHelperGroup(currentGroup)) {
        continue;
      }

      const faceV: number[] = [];
      const faceUV: number[] = [];
      const vTotal = posArr.length / 3;
      const uvTotal = uvArr.length / 2;

      for (let i = 1; i < parts.length; i++) {
        const segs = parts[i].split('/');
        let vi = parseInt(segs[0], 10);
        if (vi < 0) vi = vTotal + vi;
        else vi = vi - 1;

        let uvi = 0;
        if (segs.length >= 2 && segs[1] !== '') {
          uvi = parseInt(segs[1], 10);
          if (uvi < 0) uvi = uvTotal + uvi;
          else uvi = uvi - 1;
        }
        faceV.push(vi);
        faceUV.push(uvi);
      }

      // Fan triangulation for triangles, quads, or n-gons
      for (let i = 1; i < faceV.length - 1; i++) {
        triVertArr.push(faceV[0], faceV[i], faceV[i + 1]);
        triUvArr.push(faceUV[0], faceUV[i], faceUV[i + 1]);
        triGroupArr.push(currentGroupId);
      }
    }
  }

  // If helper vertices were excluded, compact unused vertices & UVs so vertexCount matches the clean body mesh
  if (excludeMakeHumanHelpers) {
    return compactMesh(
      name,
      new Float32Array(posArr),
      uvArr.length > 0 ? new Float32Array(uvArr) : new Float32Array([0, 0]),
      new Uint32Array(triVertArr),
      new Uint32Array(triUvArr),
      new Uint16Array(triGroupArr),
      groupNames
    );
  }

  const positions = new Float32Array(posArr);
  const uvs = uvArr.length > 0 ? new Float32Array(uvArr) : new Float32Array([0, 0]);
  const triVerts = new Uint32Array(triVertArr);
  const triUvs = new Uint32Array(triUvArr);
  const triGroupIds = new Uint16Array(triGroupArr);
  const vertexCount = positions.length / 3;
  const normals = computeSmoothNormals(positions, triVerts, vertexCount);

  return {
    name,
    positions,
    uvs,
    normals,
    triVerts,
    triUvs,
    triGroupIds,
    groupNames,
    vertexCount,
    uvCount: uvs.length / 2,
    triangleCount: triVerts.length / 3,
    bounds: computeBoundingBox(positions),
  };
}

export function compactMesh(
  name: string,
  positions: Float32Array,
  uvs: Float32Array,
  triVerts: Uint32Array,
  triUvs: Uint32Array,
  triGroupIds: Uint16Array,
  groupNames: string[]
): MeshData {
  const vMap = new Int32Array(positions.length / 3).fill(-1);
  const uvMap = new Int32Array(Math.max(1, uvs.length / 2)).fill(-1);

  let nextV = 0;
  let nextUV = 0;

  const newTriVerts = new Uint32Array(triVerts.length);
  const newTriUvs = new Uint32Array(triUvs.length);

  for (let i = 0; i < triVerts.length; i++) {
    const oldV = triVerts[i];
    let nv = vMap[oldV];
    if (nv === -1) {
      nv = nextV++;
      vMap[oldV] = nv;
    }
    newTriVerts[i] = nv;

    const oldUV = triUvs[i];
    let nuv = uvMap[oldUV];
    if (nuv === -1) {
      nuv = nextUV++;
      uvMap[oldUV] = nuv;
    }
    newTriUvs[i] = nuv;
  }

  const newPositions = new Float32Array(nextV * 3);
  for (let oldV = 0; oldV < vMap.length; oldV++) {
    const nv = vMap[oldV];
    if (nv !== -1) {
      newPositions[nv * 3] = positions[oldV * 3];
      newPositions[nv * 3 + 1] = positions[oldV * 3 + 1];
      newPositions[nv * 3 + 2] = positions[oldV * 3 + 2];
    }
  }

  const newUvs = new Float32Array(nextUV * 2);
  for (let oldUV = 0; oldUV < uvMap.length; oldUV++) {
    const nuv = uvMap[oldUV];
    if (nuv !== -1) {
      newUvs[nuv * 2] = uvs[oldUV * 2];
      newUvs[nuv * 2 + 1] = uvs[oldUV * 2 + 1];
    }
  }

  const normals = computeSmoothNormals(newPositions, newTriVerts, nextV);

  return {
    name,
    positions: newPositions,
    uvs: newUvs,
    normals,
    triVerts: newTriVerts,
    triUvs: newTriUvs,
    triGroupIds,
    groupNames,
    vertexCount: nextV,
    uvCount: nextUV,
    triangleCount: newTriVerts.length / 3,
    bounds: computeBoundingBox(newPositions),
    origToCompactedVertex: vMap,
  };
}

export function serializeOBJ(
  mesh: MeshData,
  options: { mtlFile?: string; defaultMaterial?: string } = {}
): string {
  const lines: string[] = [];
  lines.push(`# Exported by MakeHuman UV Studio`);
  lines.push(`# Vertices: ${mesh.vertexCount}, UVs: ${mesh.uvCount}, Triangles: ${mesh.triangleCount}`);
  if (options.mtlFile) {
    lines.push(`mtllib ${options.mtlFile}`);
  }
  lines.push(`o ${mesh.name}`);

  for (let v = 0; v < mesh.vertexCount; v++) {
    lines.push(
      `v ${mesh.positions[v * 3].toFixed(6)} ${mesh.positions[v * 3 + 1].toFixed(6)} ${mesh.positions[v * 3 + 2].toFixed(6)}`
    );
  }

  for (let uv = 0; uv < mesh.uvCount; uv++) {
    lines.push(`vt ${mesh.uvs[uv * 2].toFixed(6)} ${mesh.uvs[uv * 2 + 1].toFixed(6)}`);
  }

  for (let v = 0; v < mesh.vertexCount; v++) {
    lines.push(
      `vn ${mesh.normals[v * 3].toFixed(6)} ${mesh.normals[v * 3 + 1].toFixed(6)} ${mesh.normals[v * 3 + 2].toFixed(6)}`
    );
  }

  let lastGroup = -1;
  for (let t = 0; t < mesh.triangleCount; t++) {
    const gid = mesh.triGroupIds[t];
    if (gid !== lastGroup) {
      const gName = mesh.groupNames[gid] || options.defaultMaterial || 'default';
      lines.push(`g ${gName}`);
      if (options.mtlFile) {
        lines.push(`usemtl ${gName}`);
      }
      lastGroup = gid;
    } else if (t === 0 && options.mtlFile && options.defaultMaterial) {
      lines.push(`usemtl ${options.defaultMaterial}`);
    }

    const v0 = mesh.triVerts[t * 3] + 1;
    const v1 = mesh.triVerts[t * 3 + 1] + 1;
    const v2 = mesh.triVerts[t * 3 + 2] + 1;

    const uv0 = mesh.triUvs[t * 3] + 1;
    const uv1 = mesh.triUvs[t * 3 + 1] + 1;
    const uv2 = mesh.triUvs[t * 3 + 2] + 1;

    lines.push(`f ${v0}/${uv0}/${v0} ${v1}/${uv1}/${v1} ${v2}/${uv2}/${v2}`);
  }

  return lines.join('\n') + '\n';
}
