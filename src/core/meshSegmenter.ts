import { computeBoundingBox, computeSmoothNormals } from './objParser';
import { MeshData, SeamVertexPair, SegmentationResult } from './types';

/**
 * Anatomically adaptive neck cut Y estimation.
 * Scans horizontal slices between 72% and 88% of mesh height within the central torso/head
 * column and locates the narrowest neck constriction (works across adult, heavy, slim, and baby proportions).
 */
export function estimateDefaultNeckCutY(mesh: MeshData): number {
  const minY = mesh.bounds.min.y;
  const maxY = mesh.bounds.max.y;
  const height = maxY - minY;
  if (height <= 1e-5 || mesh.vertexCount === 0) return minY + height * 0.835;

  const pos = mesh.positions;
  const bodyCenterX = (mesh.bounds.min.x + mesh.bounds.max.x) * 0.5;
  const centralBandX = height * 0.22;

  const scanMin = minY + height * 0.72;
  const scanMax = minY + height * 0.88;
  const numBins = 32;
  const binStep = (scanMax - scanMin) / numBins;

  let bestY = minY + height * 0.835;
  let bestWidth = Infinity;

  for (let b = 0; b < numBins; b++) {
    const yLo = scanMin + b * binStep;
    const yHi = yLo + binStep * 1.5;
    let minX = Infinity;
    let maxX = -Infinity;
    let count = 0;

    for (let v = 0; v < mesh.vertexCount; v++) {
      const x = pos[v * 3];
      const y = pos[v * 3 + 1];
      if (y >= yLo && y <= yHi && Math.abs(x - bodyCenterX) <= centralBandX) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        count++;
      }
    }

    if (count >= 12) {
      const spanX = maxX - minX;
      if (spanX < bestWidth) {
        bestWidth = spanX;
        bestY = (yLo + yHi) * 0.5;
      }
    }
  }

  return bestY;
}

interface PartBuilder {
  positions: number[];
  uvs: number[];
  triVerts: number[];
  triUvs: number[];
  sourceTris: number[];
  vertMap: Map<string, number>;
  uvMap: Map<string, number>;
}

function createBuilder(): PartBuilder {
  return {
    positions: [],
    uvs: [],
    triVerts: [],
    triUvs: [],
    sourceTris: [],
    vertMap: new Map(),
    uvMap: new Map(),
  };
}

function getOrAddVertex(
  b: PartBuilder,
  key: string,
  x: number,
  y: number,
  z: number
): number {
  let idx = b.vertMap.get(key);
  if (idx === undefined) {
    idx = b.positions.length / 3;
    b.positions.push(x, y, z);
    b.vertMap.set(key, idx);
  }
  return idx;
}

function getOrAddUV(b: PartBuilder, key: string, u: number, v: number): number {
  let idx = b.uvMap.get(key);
  if (idx === undefined) {
    idx = b.uvs.length / 2;
    b.uvs.push(u, v);
    b.uvMap.set(key, idx);
  }
  return idx;
}

function addTri(
  b: PartBuilder,
  v0: number,
  v1: number,
  v2: number,
  uv0: number,
  uv1: number,
  uv2: number,
  sourceTri: number
): void {
  b.triVerts.push(v0, v1, v2);
  b.triUvs.push(uv0, uv1, uv2);
  b.sourceTris.push(sourceTri);
}

/**
 * Segment a clean MakeHuman human mesh into watertight HEAD and BODY meshes
 * at the specified neckCutY plane.
 *
 * Triangles straddling neckCutY are clipped cleanly along the plane,
 * producing shared boundary vertices with identical 3D positions so there
 * is zero geometric gap when HEAD and BODY are reassembled.
 */
export function segmentHeadAndBody(
  fullMesh: MeshData,
  neckCutY?: number
): SegmentationResult {
  const cutY = neckCutY ?? estimateDefaultNeckCutY(fullMesh);
  const pos = fullMesh.positions;
  const uvs = fullMesh.uvs;
  const tv = fullMesh.triVerts;
  const tuv = fullMesh.triUvs;

  // Topological connected-component classification for vertices with y >= cutY.
  // This ensures tilted/turned heads & wide ears are never clipped by an X-box,
  // while raised arms/hands above cutY (disconnected from the head) stay on BODY.
  const aboveCut = new Uint8Array(fullMesh.vertexCount);
  for (let v = 0; v < fullMesh.vertexCount; v++) {
    if (pos[v * 3 + 1] >= cutY) {
      aboveCut[v] = 1;
    }
  }

  // Build vertex adjacency only among vertices above cutY
  const adj: number[][] = Array.from({ length: fullMesh.vertexCount }, () => []);
  for (let t = 0; t < fullMesh.triangleCount; t++) {
    const a = tv[t * 3];
    const b = tv[t * 3 + 1];
    const c = tv[t * 3 + 2];
    if (aboveCut[a] && aboveCut[b]) {
      adj[a].push(b);
      adj[b].push(a);
    }
    if (aboveCut[b] && aboveCut[c]) {
      adj[b].push(c);
      adj[c].push(b);
    }
    if (aboveCut[c] && aboveCut[a]) {
      adj[c].push(a);
      adj[a].push(c);
    }
  }

  const visited = new Uint8Array(fullMesh.vertexCount);
  const components: number[][] = [];
  for (let v = 0; v < fullMesh.vertexCount; v++) {
    if (!aboveCut[v] || visited[v]) continue;
    const comp: number[] = [];
    const queue: number[] = [v];
    visited[v] = 1;
    let headIdx = 0;
    while (headIdx < queue.length) {
      const cur = queue[headIdx++];
      comp.push(cur);
      const neighbors = adj[cur];
      for (let i = 0; i < neighbors.length; i++) {
        const nb = neighbors[i];
        if (!visited[nb]) {
          visited[nb] = 1;
          queue.push(nb);
        }
      }
    }
    components.push(comp);
  }

  // Pick the head component (largest connected component above cutY)
  const isHeadVert = new Uint8Array(fullMesh.vertexCount);
  if (components.length > 0) {
    components.sort((a, b) => b.length - a.length);
    for (const v of components[0]) {
      isHeadVert[v] = 1;
    }
  }

  const headB = createBuilder();
  const bodyB = createBuilder();

  // Track boundary edge keys to match seam vertex pairs
  const headBoundaryKeys = new Map<string, number>();
  const bodyBoundaryKeys = new Map<string, number>();

  const addOrigCorner = (b: PartBuilder, vIdx: number, uvIdx: number): [number, number] => {
    const vKey = `v:${vIdx}`;
    const newV = getOrAddVertex(b, vKey, pos[vIdx * 3], pos[vIdx * 3 + 1], pos[vIdx * 3 + 2]);
    const uvKey = `uv:${uvIdx}`;
    const newUV = getOrAddUV(b, uvKey, uvs[uvIdx * 2], uvs[uvIdx * 2 + 1]);
    return [newV, newUV];
  };

  const addCutCorner = (
    b: PartBuilder,
    va: number,
    vb: number,
    uva: number,
    uvb: number,
    t: number,
    boundaryMap: Map<string, number>
  ): [number, number] => {
    const minV = Math.min(va, vb);
    const maxV = Math.max(va, vb);
    const edgeVKey = `cutV:${minV}-${maxV}`;
    const minUV = Math.min(uva, uvb);
    const maxUV = Math.max(uva, uvb);
    const edgeUVKey = `cutUV:${minV}-${maxV}:${minUV}-${maxUV}`;

    const x = pos[va * 3] + (pos[vb * 3] - pos[va * 3]) * t;
    const y = cutY;
    const z = pos[va * 3 + 2] + (pos[vb * 3 + 2] - pos[va * 3 + 2]) * t;

    const newV = getOrAddVertex(b, edgeVKey, x, y, z);
    boundaryMap.set(edgeVKey, newV);

    const u = uvs[uva * 2] + (uvs[uvb * 2] - uvs[uva * 2]) * t;
    const v = uvs[uva * 2 + 1] + (uvs[uvb * 2 + 1] - uvs[uva * 2 + 1]) * t;
    const newUV = getOrAddUV(b, edgeUVKey, u, v);

    return [newV, newUV];
  };

  const computeT = (va: number, vb: number): number => {
    const ya = pos[va * 3 + 1];
    const yb = pos[vb * 3 + 1];
    const denom = yb - ya;
    if (Math.abs(denom) < 1e-10) return 0.5;
    return Math.max(0, Math.min(1, (cutY - ya) / denom));
  };

  for (let tri = 0; tri < fullMesh.triangleCount; tri++) {
    const v0 = tv[tri * 3];
    const v1 = tv[tri * 3 + 1];
    const v2 = tv[tri * 3 + 2];
    const uv0 = tuv[tri * 3];
    const uv1 = tuv[tri * 3 + 1];
    const uv2 = tuv[tri * 3 + 2];

    const h0 = isHeadVert[v0];
    const h1 = isHeadVert[v1];
    const h2 = isHeadVert[v2];
    const sum = h0 + h1 + h2;

    if (sum === 3) {
      const [nv0, nuv0] = addOrigCorner(headB, v0, uv0);
      const [nv1, nuv1] = addOrigCorner(headB, v1, uv1);
      const [nv2, nuv2] = addOrigCorner(headB, v2, uv2);
      addTri(headB, nv0, nv1, nv2, nuv0, nuv1, nuv2, tri);
    } else if (sum === 0) {
      const [nv0, nuv0] = addOrigCorner(bodyB, v0, uv0);
      const [nv1, nuv1] = addOrigCorner(bodyB, v1, uv1);
      const [nv2, nuv2] = addOrigCorner(bodyB, v2, uv2);
      addTri(bodyB, nv0, nv1, nv2, nuv0, nuv1, nuv2, tri);
    } else {
      // Rotate triangle so that `lone` is the single vertex on one side,
      // and `a`, `b` are the two vertices on the other side, preserving winding order.
      const verts = [v0, v1, v2];
      const uvis = [uv0, uv1, uv2];
      const flags = [h0, h1, h2];
      const loneIsHead = sum === 1;
      const loneIdx = flags.findIndex((f) => (loneIsHead ? f === 1 : f === 0));
      const idxA = (loneIdx + 1) % 3;
      const idxB = (loneIdx + 2) % 3;

      const vL = verts[loneIdx];
      const vA = verts[idxA];
      const vB = verts[idxB];
      const uvL = uvis[loneIdx];
      const uvA = uvis[idxA];
      const uvB = uvis[idxB];

      const tLA = computeT(vL, vA);
      const tLB = computeT(vL, vB);

      const loneB = loneIsHead ? headB : bodyB;
      const dualB = loneIsHead ? bodyB : headB;
      const loneBound = loneIsHead ? headBoundaryKeys : bodyBoundaryKeys;
      const dualBound = loneIsHead ? bodyBoundaryKeys : headBoundaryKeys;

      // Lone side gets 1 triangle: (L, cut_LA, cut_LB)
      const [lV, lUV] = addOrigCorner(loneB, vL, uvL);
      const [lCutA, lCutAUV] = addCutCorner(loneB, vL, vA, uvL, uvA, tLA, loneBound);
      const [lCutB, lCutBUV] = addCutCorner(loneB, vL, vB, uvL, uvB, tLB, loneBound);
      addTri(loneB, lV, lCutA, lCutB, lUV, lCutAUV, lCutBUV, tri);

      // Dual side gets 2 triangles: (cut_LA, A, B) and (cut_LA, B, cut_LB)
      const [dCutA, dCutAUV] = addCutCorner(dualB, vL, vA, uvL, uvA, tLA, dualBound);
      const [dCutB, dCutBUV] = addCutCorner(dualB, vL, vB, uvL, uvB, tLB, dualBound);
      const [dA, dAUV] = addOrigCorner(dualB, vA, uvA);
      const [dB, dBUV] = addOrigCorner(dualB, vB, uvB);
      addTri(dualB, dCutA, dA, dB, dCutAUV, dAUV, dBUV, tri);
      addTri(dualB, dCutA, dB, dCutB, dCutAUV, dBUV, dCutBUV, tri);
    }
  }

  // Build MeshData for HEAD and BODY
  const buildMesh = (name: string, b: PartBuilder, groupLabel: string): MeshData => {
    const positions = new Float32Array(b.positions);
    const uvs = new Float32Array(b.uvs);
    const triVerts = new Uint32Array(b.triVerts);
    const triUvs = new Uint32Array(b.triUvs);
    const vertexCount = positions.length / 3;
    const normals = computeSmoothNormals(positions, triVerts, vertexCount);
    const triGroupIds = new Uint16Array(triVerts.length / 3).fill(0);

    return {
      name,
      positions,
      uvs,
      normals,
      triVerts,
      triUvs,
      triGroupIds,
      groupNames: [groupLabel],
      vertexCount,
      uvCount: uvs.length / 2,
      triangleCount: triVerts.length / 3,
      bounds: computeBoundingBox(positions),
    };
  };

  const headMesh = buildMesh('HEAD', headB, 'HEAD');
  const bodyMesh = buildMesh('BODY', bodyB, 'BODY');

  // Re-average normals on exact seam vertices so lighting across the head/body cut is 100% seamless!
  const seamPairs: SeamVertexPair[] = [];
  let maxSeamGap = 0;

  for (const [key, hIdx] of headBoundaryKeys.entries()) {
    const bIdx = bodyBoundaryKeys.get(key);
    if (bIdx === undefined) continue;

    const hx = headMesh.positions[hIdx * 3];
    const hy = headMesh.positions[hIdx * 3 + 1];
    const hz = headMesh.positions[hIdx * 3 + 2];

    const bx = bodyMesh.positions[bIdx * 3];
    const by = bodyMesh.positions[bIdx * 3 + 1];
    const bz = bodyMesh.positions[bIdx * 3 + 2];

    const gap = Math.hypot(hx - bx, hy - by, hz - bz);
    if (gap > maxSeamGap) maxSeamGap = gap;

    // Average normals between HEAD and BODY on the seam
    const nx = headMesh.normals[hIdx * 3] + bodyMesh.normals[bIdx * 3];
    const ny = headMesh.normals[hIdx * 3 + 1] + bodyMesh.normals[bIdx * 3 + 1];
    const nz = headMesh.normals[hIdx * 3 + 2] + bodyMesh.normals[bIdx * 3 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;

    headMesh.normals[hIdx * 3] = nx / len;
    headMesh.normals[hIdx * 3 + 1] = ny / len;
    headMesh.normals[hIdx * 3 + 2] = nz / len;
    bodyMesh.normals[bIdx * 3] = nx / len;
    bodyMesh.normals[bIdx * 3 + 1] = ny / len;
    bodyMesh.normals[bIdx * 3 + 2] = nz / len;

    seamPairs.push({
      headVertexIndex: hIdx,
      bodyVertexIndex: bIdx,
      position: { x: hx, y: hy, z: hz },
    });
  }

  return {
    fullMesh,
    headMesh,
    bodyMesh,
    neckCutY: cutY,
    seamPairs,
    headSourceTris: new Int32Array(headB.sourceTris),
    bodySourceTris: new Int32Array(bodyB.sourceTris),
    stats: {
      originalTotalTriangles: fullMesh.triangleCount,
      cleanBodyTriangles: fullMesh.triangleCount,
      headTriangles: headMesh.triangleCount,
      bodyTriangles: bodyMesh.triangleCount,
      seamVertexCount: seamPairs.length,
      maxSeamGap,
    },
  };
}
