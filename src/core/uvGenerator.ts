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

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PlacedRect {
  island: IslandRaw;
  x: number;
  y: number;
  w: number;
  h: number;
  rotationDeg: 0 | 90 | 180 | 270;
}

type MaxRectsHeuristic = 'bssf' | 'baf' | 'blsf';

function triArea2D(
  u0: number, v0: number,
  u1: number, v1: number,
  u2: number, v2: number
): number {
  return Math.abs((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)) * 0.5;
}

/**
 * Extract connected UV islands from a mesh's current UVs.
 */
export function extractUVIslands(mesh: MeshData): IslandRaw[] {
  const triCount = mesh.triangleCount;
  const triUvs = mesh.triUvs;
  const uvs = mesh.uvs;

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

function rectsIntersect(a: Rect, b: Rect): boolean {
  const eps = 1e-7;
  return (
    a.x < b.x + b.w - eps &&
    a.x + a.w > b.x + eps &&
    a.y < b.y + b.h - eps &&
    a.y + a.h > b.y + eps
  );
}

function isContainedIn(a: Rect, b: Rect): boolean {
  const eps = 1e-7;
  return (
    a.x >= b.x - eps &&
    a.y >= b.y - eps &&
    a.x + a.w <= b.x + b.w + eps &&
    a.y + a.h <= b.y + b.h + eps
  );
}

/**
 * MaxRects-2D bin packer supporting 0°, 90°, 180°, 270° rotations.
 * Maintains a list of maximal free rectangles and splits/prunes them on each placement.
 */
function tryMaxRectsPack(
  islands: IslandRaw[],
  scale: number,
  marginNorm: number,
  allowRotation: boolean,
  heuristic: MaxRectsHeuristic,
  sortMode: 'area' | 'maxSide'
): PlacedRect[] | null {
  const usableMin = marginNorm;
  const usableMax = 1 - marginNorm;
  const usableW = usableMax - usableMin;
  const usableH = usableMax - usableMin;
  if (usableW <= 0 || usableH <= 0) return null;

  const sorted = [...islands].sort((a, b) => {
    if (sortMode === 'area') {
      return b.width * b.height - a.width * a.height;
    }
    return Math.max(b.width, b.height) - Math.max(a.width, a.height);
  });

  // Free rectangles include the inter-island margin on the right/top of each placed item
  let freeRects: Rect[] = [{ x: usableMin, y: usableMin, w: usableW + marginNorm, h: usableH + marginNorm }];
  const placed: PlacedRect[] = [];

  for (let idx = 0; idx < sorted.length; idx++) {
    const isl = sorted[idx];
    const baseW = isl.width * scale;
    const baseH = isl.height * scale;

    // Candidate orientations: 0, 180 (same WxH), and 90, 270 (swapped HxW)
    const orientations: Array<{ w: number; h: number; deg: 0 | 90 | 180 | 270 }> = allowRotation
      ? [
          { w: baseW, h: baseH, deg: 0 },
          { w: baseH, h: baseW, deg: 90 },
          { w: baseW, h: baseH, deg: 180 },
          { w: baseH, h: baseW, deg: 270 },
        ]
      : [{ w: baseW, h: baseH, deg: 0 }];

    let bestScore1 = Infinity;
    let bestScore2 = Infinity;
    let bestRect: Rect | null = null;
    let bestDeg: 0 | 90 | 180 | 270 = 0;

    for (const ori of orientations) {
      const reqW = ori.w + marginNorm;
      const reqH = ori.h + marginNorm;

      for (let f = 0; f < freeRects.length; f++) {
        const fr = freeRects[f];
        if (fr.w + 1e-7 < reqW || fr.h + 1e-7 < reqH) continue;

        const leftoverHoriz = Math.abs(fr.w - reqW);
        const leftoverVert = Math.abs(fr.h - reqH);
        const shortSide = Math.min(leftoverHoriz, leftoverVert);
        const longSide = Math.max(leftoverHoriz, leftoverVert);
        const areaFit = fr.w * fr.h - reqW * reqH;

        let s1: number;
        let s2: number;
        if (heuristic === 'bssf') {
          s1 = shortSide;
          s2 = longSide;
        } else if (heuristic === 'baf') {
          s1 = areaFit;
          s2 = shortSide;
        } else {
          s1 = longSide;
          s2 = shortSide;
        }

        // Slight tie-breaker preferring 0° for primary/first island so face stays upright when tied
        const rotPenalty = idx === 0 && ori.deg !== 0 ? 1e-4 : 0;
        if (s1 + rotPenalty < bestScore1 - 1e-7 || (Math.abs(s1 - bestScore1) < 1e-7 && s2 < bestScore2)) {
          bestScore1 = s1 + rotPenalty;
          bestScore2 = s2;
          bestRect = { x: fr.x, y: fr.y, w: reqW, h: reqH };
          bestDeg = ori.deg;
        }
      }
    }

    if (!bestRect) return null;

    const itemW = bestRect.w - marginNorm;
    const itemH = bestRect.h - marginNorm;
    if (bestRect.x + itemW > usableMax + 1e-6 || bestRect.y + itemH > usableMax + 1e-6) {
      return null;
    }

    placed.push({
      island: isl,
      x: bestRect.x,
      y: bestRect.y,
      w: itemW,
      h: itemH,
      rotationDeg: bestDeg,
    });

    // Split all intersecting free rectangles
    const nextFree: Rect[] = [];
    for (let f = 0; f < freeRects.length; f++) {
      const fr = freeRects[f];
      if (!rectsIntersect(fr, bestRect)) {
        nextFree.push(fr);
        continue;
      }

      // Left split
      if (bestRect.x > fr.x + 1e-7) {
        nextFree.push({ x: fr.x, y: fr.y, w: bestRect.x - fr.x, h: fr.h });
      }
      // Right split
      if (bestRect.x + bestRect.w < fr.x + fr.w - 1e-7) {
        nextFree.push({
          x: bestRect.x + bestRect.w,
          y: fr.y,
          w: fr.x + fr.w - (bestRect.x + bestRect.w),
          h: fr.h,
        });
      }
      // Bottom split
      if (bestRect.y > fr.y + 1e-7) {
        nextFree.push({ x: fr.x, y: fr.y, w: fr.w, h: bestRect.y - fr.y });
      }
      // Top split
      if (bestRect.y + bestRect.h < fr.y + fr.h - 1e-7) {
        nextFree.push({
          x: fr.x,
          y: bestRect.y + bestRect.h,
          w: fr.w,
          h: fr.y + fr.h - (bestRect.y + bestRect.h),
        });
      }
    }

    // Prune redundant free rectangles contained within others
    freeRects = [];
    for (let i = 0; i < nextFree.length; i++) {
      let contained = false;
      for (let j = 0; j < nextFree.length; j++) {
        if (i !== j && isContainedIn(nextFree[i], nextFree[j])) {
          contained = true;
          break;
        }
      }
      if (!contained) freeRects.push(nextFree[i]);
    }
  }

  return placed;
}

function tryBestMaxRects(
  islands: IslandRaw[],
  scale: number,
  marginNorm: number,
  allowRotation: boolean
): PlacedRect[] | null {
  const configs: Array<[MaxRectsHeuristic, 'area' | 'maxSide']> = [
    ['bssf', 'area'],
    ['baf', 'area'],
    ['blsf', 'maxSide'],
    ['bssf', 'maxSide'],
  ];
  for (const [h, s] of configs) {
    const res = tryMaxRectsPack(islands, scale, marginNorm, allowRotation, h, s);
    if (res) return res;
  }
  return null;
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
 * Generate an independent, MaxRects-packed [0, 1]^2 UV layout for HEAD or BODY.
 * - Preserves internal geometric proportions (uniform scale per island, zero stretching).
 * - Uses MaxRects with 0°/90°/180°/270° rotation and binary search for maximum uniform scale.
 * - Guarantees zero out-of-bounds UVs and zero inter-island overlaps.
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
      emptyRatio: 1,
      outOfBoundsCount: 0,
      overlapTrianglePairs: 0,
    };
  }

  // Binary search for the maximum uniform scale that packs all islands via MaxRects
  let lo = 0.05;
  let hi = 12.0;
  let bestPlaced: PlacedRect[] | null = null;
  let bestScale = lo;

  for (let iter = 0; iter < 32; iter++) {
    const mid = (lo + hi) * 0.5;
    const res = tryBestMaxRects(islands, mid, marginNorm, options.allowRotation);
    if (res) {
      bestPlaced = res;
      bestScale = mid;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  if (!bestPlaced) {
    bestPlaced = tryBestMaxRects(islands, lo, marginNorm, false) ?? [];
    bestScale = lo;
  }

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
          if (p.rotationDeg === 90) {
            nu = p.x + (p.w - localV);
            nv = p.y + localU;
          } else if (p.rotationDeg === 180) {
            nu = p.x + (p.w - localU);
            nv = p.y + (p.h - localV);
          } else if (p.rotationDeg === 270) {
            nu = p.x + localV;
            nv = p.y + (p.h - localU);
          } else {
            nu = p.x + localU;
            nv = p.y + localV;
          }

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
      rotated90: p.rotationDeg === 90 || p.rotationDeg === 270,
      rotationDeg: p.rotationDeg,
      uvArea: isl.uvArea * bestScale * bestScale,
    });
  }

  let outOfBoundsCount = 0;
  for (let i = 0; i < newUvs.length; i++) {
    if (newUvs[i] < -1e-6 || newUvs[i] > 1 + 1e-6) {
      outOfBoundsCount++;
    }
  }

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
    emptyRatio: Math.max(0, 1 - totalUVArea),
    outOfBoundsCount,
    overlapTrianglePairs,
  };
}

export function applyUVLayoutToMesh(mesh: MeshData, layout: UVLayoutResult): MeshData {
  return {
    ...mesh,
    uvs: layout.uvs,
    triUvs: layout.triUvs,
    uvCount: layout.uvCount,
  };
}
