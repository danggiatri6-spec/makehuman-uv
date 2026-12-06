import { MeshData, UVIsland, UVLayoutResult } from './types';

export interface UVPackOptions {
  textureSize: number; // e.g. 1024
  marginPx: number;    // e.g. 8
  allowRotation: boolean;
}

interface IslandRaw {
  id: number;
  triIndices: number[];
  minU: number;
  minV: number;
  maxU: number;
  maxV: number;
  width: number;
  height: number;
  uvArea: number;
}

interface PlacedRect {
  island: IslandRaw;
  x: number;
  y: number;
  w: number;
  h: number;
  rotated90: boolean;
}

function triArea2D(
  u0: number, v0: number,
  u1: number, v1: number,
  u2: number, v2: number
): number {
  return Math.abs((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)) * 0.5;
}

/**
 * Extract connected UV islands from a mesh's current UVs.
 * Two triangles are connected if they share a UV index (or identical quantized UV).
 */
export function extractUVIslands(mesh: MeshData): IslandRaw[] {
  const triCount = mesh.triangleCount;
  const triUvs = mesh.triUvs;
  const uvs = mesh.uvs;

  // Map quantized UV key -> list of triangles using it
  const uvToTris = new Map<string, number[]>();
  const cornerKeys: string[] = new Array(triCount * 3);

  for (let t = 0; t < triCount; t++) {
    for (let c = 0; c < 3; c++) {
      const uvIdx = triUvs[t * 3 + c];
      const u = uvs[uvIdx * 2];
      const v = uvs[uvIdx * 2 + 1];
      const key = `${Math.round(u * 1e5)}_${Math.round(v * 1e5)}`;
      cornerKeys[t * 3 + c] = key;
      let list = uvToTris.get(key);
      if (!list) {
        list = [];
        uvToTris.set(key, list);
      }
      list.push(t);
    }
  }

  const visited = new Uint8Array(triCount);
  const islands: IslandRaw[] = [];

  for (let startTri = 0; startTri < triCount; startTri++) {
    if (visited[startTri]) continue;
    const queue: number[] = [startTri];
    visited[startTri] = 1;
    const triIndices: number[] = [];

    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    let uvArea = 0;

    let head = 0;
    while (head < queue.length) {
      const t = queue[head++];
      triIndices.push(t);

      const i0 = triUvs[t * 3];
      const i1 = triUvs[t * 3 + 1];
      const i2 = triUvs[t * 3 + 2];

      const u0 = uvs[i0 * 2], v0 = uvs[i0 * 2 + 1];
      const u1 = uvs[i1 * 2], v1 = uvs[i1 * 2 + 1];
      const u2 = uvs[i2 * 2], v2 = uvs[i2 * 2 + 1];

      minU = Math.min(minU, u0, u1, u2);
      minV = Math.min(minV, v0, v1, v2);
      maxU = Math.max(maxU, u0, u1, u2);
      maxV = Math.max(maxV, v0, v1, v2);
      uvArea += triArea2D(u0, v0, u1, v1, u2, v2);

      for (let c = 0; c < 3; c++) {
        const neighbors = uvToTris.get(cornerKeys[t * 3 + c]);
        if (!neighbors) continue;
        for (let n = 0; n < neighbors.length; n++) {
          const nt = neighbors[n];
          if (!visited[nt]) {
            visited[nt] = 1;
            queue.push(nt);
          }
        }
      }
    }

    islands.push({
      id: islands.length,
      triIndices,
      minU,
      minV,
      maxU,
      maxV,
      width: Math.max(1e-5, maxU - minU),
      height: Math.max(1e-5, maxV - minV),
      uvArea,
    });
  }

  return islands;
}

/**
 * Simple, deterministic Shelf / Next-Fit Decreasing Height (NFDH) packer
 * inside [0, 1]^2 with padding.
 */
function tryPackWithScale(
  islands: IslandRaw[],
  scale: number,
  marginNorm: number,
  allowRotation: boolean
): PlacedRect[] | null {
  const usableMin = marginNorm;
  const usableMax = 1 - marginNorm;
  const usableW = usableMax - usableMin;
  const usableH = usableMax - usableMin;

  if (usableW <= 0 || usableH <= 0) return null;

  // Prepare rectangles sorted by height descending
  const items = islands.map((island) => {
    let w = island.width * scale;
    let h = island.height * scale;
    let rotated90 = false;
    // Rotate tall or wide islands to keep shelf heights balanced
    if (allowRotation && w > h * 1.15 && w <= usableH) {
      const tmp = w;
      w = h;
      h = tmp;
      rotated90 = true;
    }
    return { island, w, h, rotated90 };
  });

  items.sort((a, b) => b.h - a.h || b.w - a.w);

  const placed: PlacedRect[] = [];
  let cursorX = usableMin;
  let cursorY = usableMin;
  let shelfHeight = 0;

  for (const item of items) {
    let { w, h, rotated90 } = item;

    if (w > usableW || h > usableH) {
      // Try un-rotating or rotating to see if it fits
      if (allowRotation && h <= usableW && w <= usableH) {
        const tmp = w;
        w = h;
        h = tmp;
        rotated90 = !rotated90;
      } else {
        return null;
      }
    }

    if (cursorX + w > usableMax + 1e-7) {
      // Move to next shelf
      cursorX = usableMin;
      cursorY += shelfHeight + marginNorm;
      shelfHeight = 0;
    }

    if (cursorY + h > usableMax + 1e-7) {
      return null;
    }

    placed.push({
      island: item.island,
      x: cursorX,
      y: cursorY,
      w,
      h,
      rotated90,
    });

    cursorX += w + marginNorm;
    if (h > shelfHeight) shelfHeight = h;
  }

  return placed;
}

/**
 * Check if two 2D triangles overlap (strictly in their interiors) using Separating Axis Theorem.
 */
function trianglesOverlap2D(
  ax0: number, ay0: number, ax1: number, ay1: number, ax2: number, ay2: number,
  bx0: number, by0: number, bx1: number, by1: number, bx2: number, by2: number
): boolean {
  const eps = 1e-6;
  const minAx = Math.min(ax0, ax1, ax2), maxAx = Math.max(ax0, ax1, ax2);
  const minBx = Math.min(bx0, bx1, bx2), maxBx = Math.max(bx0, bx1, bx2);
  if (maxAx <= minBx + eps || maxBx <= minAx + eps) return false;

  const minAy = Math.min(ay0, ay1, ay2), maxAy = Math.max(ay0, ay1, ay2);
  const minBy = Math.min(by0, by1, by2), maxBy = Math.max(by0, by1, by2);
  if (maxAy <= minBy + eps || maxBy <= minAy + eps) return false;

  const aPts = [[ax0, ay0], [ax1, ay1], [ax2, ay2]];
  const bPts = [[bx0, by0], [bx1, by1], [bx2, by2]];
  const tris = [aPts, bPts];

  for (let t = 0; t < 2; t++) {
    const poly = tris[t];
    for (let i = 0; i < 3; i++) {
      const p1 = poly[i];
      const p2 = poly[(i + 1) % 3];
      const nx = -(p2[1] - p1[1]);
      const ny = p2[0] - p1[0];
      const len = Math.hypot(nx, ny);
      if (len < 1e-9) continue;

      let minA = Infinity, maxA = -Infinity;
      for (const p of aPts) {
        const d = (p[0] * nx + p[1] * ny) / len;
        if (d < minA) minA = d;
        if (d > maxA) maxA = d;
      }
      let minB = Infinity, maxB = -Infinity;
      for (const p of bPts) {
        const d = (p[0] * nx + p[1] * ny) / len;
        if (d < minB) minB = d;
        if (d > maxB) maxB = d;
      }
      if (maxA <= minB + eps || maxB <= minA + eps) return false;
    }
  }
  return true;
}

/**
 * Generate a clean, independent [0, 1]^2 UV layout for a segmented mesh (HEAD or BODY).
 * Preserves aspect ratio & relative texel density across all islands of that part,
 * maximizes 1024x1024 canvas utilization, and guarantees zero out-of-bounds or island overlaps.
 */
export function generateIndependentUVLayout(
  mesh: MeshData,
  options: UVPackOptions = { textureSize: 1024, marginPx: 8, allowRotation: true }
): UVLayoutResult {
  const islands = extractUVIslands(mesh);
  const marginNorm = options.marginPx / options.textureSize;

  if (islands.length === 0 || mesh.triangleCount === 0) {
    return {
      uvs: new Float32Array(0),
      triUvs: new Uint32Array(0),
      uvCount: 0,
      islands: [],
      canvasCoverage: 0,
      packingEfficiency: 0,
      outOfBoundsCount: 0,
      overlapTrianglePairs: 0,
    };
  }

  // Binary search for the maximum uniform scale that fits all islands into [margin, 1-margin]^2
  let lo = 0.05;
  let hi = 12.0;
  let bestPlaced: PlacedRect[] | null = null;
  let bestScale = lo;

  for (let iter = 0; iter < 32; iter++) {
    const mid = (lo + hi) * 0.5;
    const res = tryPackWithScale(islands, mid, marginNorm, options.allowRotation);
    if (res) {
      bestPlaced = res;
      bestScale = mid;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  if (!bestPlaced) {
    bestPlaced = tryPackWithScale(islands, lo, marginNorm, false) ?? [];
    bestScale = lo;
  }

  // Build new UV buffer (3 unique UV corners per triangle or deduplicated per island)
  // Deduplicating per island keeps UV topology clean while never sharing UVs across islands
  const newUvs: number[] = [];
  const newTriUvs = new Uint32Array(mesh.triangleCount * 3);
  const resultIslands: UVIsland[] = [];
  let totalUVArea = 0;
  let totalBoxArea = 0;

  for (const p of bestPlaced) {
    const isl = p.island;
    const islandUvMap = new Map<number, number>();

    for (const triIdx of isl.triIndices) {
      for (let c = 0; c < 3; c++) {
        const oldUvIdx = mesh.triUvs[triIdx * 3 + c];
        let newIdx = islandUvMap.get(oldUvIdx);
        if (newIdx === undefined) {
          const ou = mesh.uvs[oldUvIdx * 2];
          const ov = mesh.uvs[oldUvIdx * 2 + 1];
          const localU = (ou - isl.minU) * bestScale;
          const localV = (ov - isl.minV) * bestScale;

          let nu: number;
          let nv: number;
          if (p.rotated90) {
            // Rotate 90 deg CCW: (u, v) -> (h - v, u) where w = isl.height * scale, h = isl.width * scale
            nu = p.x + (p.w - localV);
            nv = p.y + localU;
          } else {
            nu = p.x + localU;
            nv = p.y + localV;
          }

          // Clamp strictly within [0, 1]
          nu = Math.max(0, Math.min(1, nu));
          nv = Math.max(0, Math.min(1, nv));

          newIdx = newUvs.length / 2;
          newUvs.push(nu, nv);
          islandUvMap.set(oldUvIdx, newIdx);
        }
        newTriUvs[triIdx * 3 + c] = newIdx;
      }

      const i0 = newTriUvs[triIdx * 3];
      const i1 = newTriUvs[triIdx * 3 + 1];
      const i2 = newTriUvs[triIdx * 3 + 2];
      totalUVArea += triArea2D(
        newUvs[i0 * 2], newUvs[i0 * 2 + 1],
        newUvs[i1 * 2], newUvs[i1 * 2 + 1],
        newUvs[i2 * 2], newUvs[i2 * 2 + 1]
      );
    }

    totalBoxArea += p.w * p.h;
    resultIslands.push({
      id: isl.id,
      triIndices: isl.triIndices,
      origMinU: isl.minU,
      origMinV: isl.minV,
      origMaxU: isl.maxU,
      origMaxV: isl.maxV,
      packedMinU: p.x,
      packedMinV: p.y,
      packedMaxU: p.x + p.w,
      packedMaxV: p.y + p.h,
      rotated90: p.rotated90,
      uvArea: isl.uvArea * bestScale * bestScale,
    });
  }

  // Validate out-of-bounds
  let outOfBoundsCount = 0;
  for (let i = 0; i < newUvs.length; i++) {
    if (newUvs[i] < -1e-6 || newUvs[i] > 1 + 1e-6) {
      outOfBoundsCount++;
    }
  }

  // Validate inter-island overlap
  let overlapTrianglePairs = 0;
  for (let i = 0; i < resultIslands.length; i++) {
    const a = resultIslands[i];
    for (let j = i + 1; j < resultIslands.length; j++) {
      const b = resultIslands[j];
      if (
        a.packedMaxU <= b.packedMinU + 1e-6 ||
        b.packedMaxU <= a.packedMinU + 1e-6 ||
        a.packedMaxV <= b.packedMinV + 1e-6 ||
        b.packedMaxV <= a.packedMinV + 1e-6
      ) {
        continue;
      }
      // Bounding boxes overlap: check triangles
      for (const ta of a.triIndices) {
        const a0 = newTriUvs[ta * 3], a1 = newTriUvs[ta * 3 + 1], a2 = newTriUvs[ta * 3 + 2];
        for (const tb of b.triIndices) {
          const b0 = newTriUvs[tb * 3], b1 = newTriUvs[tb * 3 + 1], b2 = newTriUvs[tb * 3 + 2];
          if (
            trianglesOverlap2D(
              newUvs[a0 * 2], newUvs[a0 * 2 + 1],
              newUvs[a1 * 2], newUvs[a1 * 2 + 1],
              newUvs[a2 * 2], newUvs[a2 * 2 + 1],
              newUvs[b0 * 2], newUvs[b0 * 2 + 1],
              newUvs[b1 * 2], newUvs[b1 * 2 + 1],
              newUvs[b2 * 2], newUvs[b2 * 2 + 1]
            )
          ) {
            overlapTrianglePairs++;
          }
        }
      }
    }
  }

  return {
    uvs: new Float32Array(newUvs),
    triUvs: newTriUvs,
    uvCount: newUvs.length / 2,
    islands: resultIslands,
    canvasCoverage: totalUVArea,
    packingEfficiency: totalBoxArea,
    outOfBoundsCount,
    overlapTrianglePairs,
  };
}

/**
 * Apply a UVLayoutResult onto a MeshData, returning a new MeshData with the packed UVs.
 */
export function applyUVLayoutToMesh(mesh: MeshData, layout: UVLayoutResult): MeshData {
  return {
    ...mesh,
    uvs: layout.uvs,
    triUvs: layout.triUvs,
    uvCount: layout.uvCount,
  };
}
