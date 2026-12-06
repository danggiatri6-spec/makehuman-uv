import { TriangleBVH } from './bvh';
import { sampleTextureBilinear } from './textureSampler';
import {
  MeshData,
  SeamVertexPair,
  TextureBuffer,
  TextureStats,
} from './types';

export interface BakePartOptions {
  size: number;
  edgePaddingPx: number;
  supersample: 1 | 2;
  /** Optional BVH of source mesh if targetMesh has different topology */
  sourceBVH?: TriangleBVH;
  sourceMeshForBVH?: MeshData;
}

export interface BakePartResult {
  texture: TextureBuffer;
  /** 1 = rasterized triangle interior, 2 = edge-padded, 0 = transparent background */
  mask: Uint8Array;
  stats: TextureStats;
}

function edgeFunction(
  ax: number, ay: number,
  bx: number, by: number,
  px: number, py: number
): number {
  return (px - ax) * (by - ay) - (py - ay) * (bx - ax);
}

/**
 * Dilate (pad) UV island borders outward by `paddingPx` pixels using 8-neighbor BFS.
 * Prevents black/transparent seam artifacts during GPU bilinear filtering and mipmapping.
 */
export function dilateTextureEdges(
  tex: TextureBuffer,
  mask: Uint8Array,
  paddingPx: number
): void {
  if (paddingPx <= 0) return;
  const w = tex.width;
  const h = tex.height;
  const data = tex.data;

  let frontier: number[] = [];
  // Find initial border pixels (mask === 1 that have at least one 0-neighbor)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (mask[idx] !== 1) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (mask[ny * w + nx] === 0) {
            frontier.push(ny * w + nx);
            mask[ny * w + nx] = 3; // queued
          }
        }
      }
    }
  }

  for (let step = 0; step < paddingPx && frontier.length > 0; step++) {
    const nextFrontier: number[] = [];
    // Compute colors from current mask (1 or 2)
    for (let i = 0; i < frontier.length; i++) {
      const idx = frontier[i];
      const x = idx % w;
      const y = (idx - x) / w;

      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = ny * w + nx;
          if (mask[nIdx] === 1 || mask[nIdx] === 2) {
            r += data[nIdx * 4];
            g += data[nIdx * 4 + 1];
            b += data[nIdx * 4 + 2];
            a += data[nIdx * 4 + 3];
            count++;
          }
        }
      }

      if (count > 0) {
        data[idx * 4] = Math.round(r / count);
        data[idx * 4 + 1] = Math.round(g / count);
        data[idx * 4 + 2] = Math.round(b / count);
        data[idx * 4 + 3] = Math.round(a / count);
      }
    }

    // Mark newly filled pixels as 2 and queue their 0-neighbors
    for (let i = 0; i < frontier.length; i++) {
      const idx = frontier[i];
      mask[idx] = 2;
      const x = idx % w;
      const y = (idx - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = ny * w + nx;
          if (mask[nIdx] === 0) {
            mask[nIdx] = 3;
            nextFrontier.push(nIdx);
          }
        }
      }
    }

    frontier = nextFrontier;
  }

  // Clean any remaining queued=3 back to 0
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 3) mask[i] = 0;
  }
}

export function computeTextureStats(tex: TextureBuffer, mask?: Uint8Array): TextureStats {
  const total = tex.width * tex.height;
  const d = tex.data;
  let coveredPixels = 0;
  let nonBlankPixels = 0;
  let sumR = 0, sumG = 0, sumB = 0;
  const colorSet = new Set<number>();

  for (let i = 0; i < total; i++) {
    const a = d[i * 4 + 3];
    const isCovered = mask ? mask[i] === 1 : a > 0;
    if (isCovered) coveredPixels++;
    if (a > 0) {
      nonBlankPixels++;
      const r = d[i * 4];
      const g = d[i * 4 + 1];
      const b = d[i * 4 + 2];
      sumR += r;
      sumG += g;
      sumB += b;
      if (i % 4 === 0 && colorSet.size < 20000) {
        // Quantized RGB bucket to detect monochrome vs rich skin detail
        const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
        colorSet.add(key);
      }
    }
  }

  const denom = Math.max(1, nonBlankPixels);
  return {
    width: tex.width,
    height: tex.height,
    coveredPixels,
    coverageRatio: coveredPixels / total,
    nonBlankPixels,
    uniqueColorSampleCount: colorSet.size,
    meanRGB: [
      Math.round(sumR / denom),
      Math.round(sumG / denom),
      Math.round(sumB / denom),
    ],
    isBlank: nonBlankPixels === 0,
    isMonochrome: colorSet.size <= 3,
  };
}

/**
 * Bake a target texture (1024x1024) for a mesh part (HEAD or BODY).
 *
 * @param targetMesh Mesh with the NEW independent target UVs (triUvs / uvs)
 * @param sourceUVMesh Same-topology mesh carrying the ORIGINAL MakeHuman UVs (triUvs / uvs)
 * @param sourceTexture Original MakeHuman skin texture
 */
export function bakePartTexture(
  targetMesh: MeshData,
  sourceUVMesh: MeshData,
  sourceTexture: TextureBuffer,
  options: BakePartOptions
): BakePartResult {
  const { size, edgePaddingPx, supersample, sourceBVH, sourceMeshForBVH } = options;
  const data = new Uint8ClampedArray(size * size * 4);
  const mask = new Uint8Array(size * size);

  const tUvs = targetMesh.uvs;
  const tTriUvs = targetMesh.triUvs;
  const sUvs = sourceUVMesh.uvs;
  const sTriUvs = sourceUVMesh.triUvs;
  const pos = targetMesh.positions;
  const tv = targetMesh.triVerts;

  const useBVH = Boolean(sourceBVH && sourceMeshForBVH);

  // Precompute subpixel offsets
  const subOffsets: Array<[number, number]> =
    supersample === 2
      ? [
          [0.25, 0.25],
          [0.75, 0.25],
          [0.25, 0.75],
          [0.75, 0.75],
        ]
      : [[0.5, 0.5]];

  for (let tri = 0; tri < targetMesh.triangleCount; tri++) {
    const tu0 = tTriUvs[tri * 3];
    const tu1 = tTriUvs[tri * 3 + 1];
    const tu2 = tTriUvs[tri * 3 + 2];

    const ax = tUvs[tu0 * 2] * size;
    const ay = (1 - tUvs[tu0 * 2 + 1]) * size;
    const bx = tUvs[tu1 * 2] * size;
    const by = (1 - tUvs[tu1 * 2 + 1]) * size;
    const cx = tUvs[tu2 * 2] * size;
    const cy = (1 - tUvs[tu2 * 2 + 1]) * size;

    const area = edgeFunction(ax, ay, bx, by, cx, cy);
    if (Math.abs(area) < 1e-6) continue;
    const invArea = 1 / area;

    // Source UVs for exact topology correspondence
    const su0 = sTriUvs[tri * 3];
    const su1 = sTriUvs[tri * 3 + 1];
    const su2 = sTriUvs[tri * 3 + 2];
    const sua = sUvs[su0 * 2], sva = sUvs[su0 * 2 + 1];
    const sub = sUvs[su1 * 2], svb = sUvs[su1 * 2 + 1];
    const suc = sUvs[su2 * 2], svc = sUvs[su2 * 2 + 1];

    // 3D vertices for BVH fallback
    const v0 = tv[tri * 3], v1 = tv[tri * 3 + 1], v2 = tv[tri * 3 + 2];

    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)) - 1);
    const maxX = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)) + 1);
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)) - 1);
    const maxY = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)) + 1);

    // Conservative edge tolerance in pixel-area units
    const edgeTol = -Math.abs(area) * 0.015;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        let sumR = 0, sumG = 0, sumB = 0, sumA = 0, hitCount = 0;

        for (let s = 0; s < subOffsets.length; s++) {
          const px = x + subOffsets[s][0];
          const py = y + subOffsets[s][1];

          let e0 = edgeFunction(bx, by, cx, cy, px, py);
          let e1 = edgeFunction(cx, cy, ax, ay, px, py);
          let e2 = edgeFunction(ax, ay, bx, by, px, py);

          if (area < 0) {
            e0 = -e0;
            e1 = -e1;
            e2 = -e2;
          }

          if (e0 >= edgeTol && e1 >= edgeTol && e2 >= edgeTol) {
            // Clamp slightly negative edge-tolerance weights and renormalize
            let w0 = Math.max(0, e0 * Math.abs(invArea));
            let w1 = Math.max(0, e1 * Math.abs(invArea));
            let w2 = Math.max(0, e2 * Math.abs(invArea));
            const wSum = w0 + w1 + w2 || 1;
            w0 /= wSum;
            w1 /= wSum;
            w2 /= wSum;

            let srcU: number;
            let srcV: number;

            if (useBVH && sourceBVH && sourceMeshForBVH) {
              const p3x = pos[v0 * 3] * w0 + pos[v1 * 3] * w1 + pos[v2 * 3] * w2;
              const p3y = pos[v0 * 3 + 1] * w0 + pos[v1 * 3 + 1] * w1 + pos[v2 * 3 + 1] * w2;
              const p3z = pos[v0 * 3 + 2] * w0 + pos[v1 * 3 + 2] * w1 + pos[v2 * 3 + 2] * w2;
              const hit = sourceBVH.findClosestPoint(p3x, p3y, p3z);
              const hi0 = sourceMeshForBVH.triUvs[hit.triIndex * 3];
              const hi1 = sourceMeshForBVH.triUvs[hit.triIndex * 3 + 1];
              const hi2 = sourceMeshForBVH.triUvs[hit.triIndex * 3 + 2];
              srcU =
                sourceMeshForBVH.uvs[hi0 * 2] * hit.b0 +
                sourceMeshForBVH.uvs[hi1 * 2] * hit.b1 +
                sourceMeshForBVH.uvs[hi2 * 2] * hit.b2;
              srcV =
                sourceMeshForBVH.uvs[hi0 * 2 + 1] * hit.b0 +
                sourceMeshForBVH.uvs[hi1 * 2 + 1] * hit.b1 +
                sourceMeshForBVH.uvs[hi2 * 2 + 1] * hit.b2;
            } else {
              srcU = sua * w0 + sub * w1 + suc * w2;
              srcV = sva * w0 + svb * w1 + svc * w2;
            }

            const [r, g, b, a] = sampleTextureBilinear(sourceTexture, srcU, srcV, true);
            sumR += r;
            sumG += g;
            sumB += b;
            sumA += a;
            hitCount++;
          }
        }

        if (hitCount > 0) {
          const pIdx = y * size + x;
          data[pIdx * 4] = Math.round(sumR / hitCount);
          data[pIdx * 4 + 1] = Math.round(sumG / hitCount);
          data[pIdx * 4 + 2] = Math.round(sumB / hitCount);
          data[pIdx * 4 + 3] = Math.round(sumA / hitCount);
          mask[pIdx] = 1;
        }
      }
    }
  }

  const texture: TextureBuffer = { width: size, height: size, data };
  dilateTextureEdges(texture, mask, edgePaddingPx);
  const stats = computeTextureStats(texture, mask);

  return { texture, mask, stats };
}

/**
 * Downsample a 2048x2048 RGBA TextureBuffer to 1024x1024 using premultiplied-alpha
 * 2x2 area averaging so UV island edges never bleed dark transparent pixels.
 */
export function downsampleTexture2x(src: TextureBuffer): TextureBuffer {
  const dstW = Math.max(1, Math.floor(src.width / 2));
  const dstH = Math.max(1, Math.floor(src.height / 2));
  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  const s = src.data;
  const sw = src.width;

  for (let y = 0; y < dstH; y++) {
    const sy = y * 2;
    for (let x = 0; x < dstW; x++) {
      const sx = x * 2;
      const i00 = (sy * sw + sx) * 4;
      const i10 = (sy * sw + sx + 1) * 4;
      const i01 = ((sy + 1) * sw + sx) * 4;
      const i11 = ((sy + 1) * sw + sx + 1) * 4;

      const a00 = s[i00 + 3], a10 = s[i10 + 3], a01 = s[i01 + 3], a11 = s[i11 + 3];
      const aSum = a00 + a10 + a01 + a11;
      const dIdx = (y * dstW + x) * 4;

      if (aSum === 0) {
        dst[dIdx] = 0;
        dst[dIdx + 1] = 0;
        dst[dIdx + 2] = 0;
        dst[dIdx + 3] = 0;
      } else {
        dst[dIdx] = Math.round((s[i00] * a00 + s[i10] * a10 + s[i01] * a01 + s[i11] * a11) / aSum);
        dst[dIdx + 1] = Math.round((s[i00 + 1] * a00 + s[i10 + 1] * a10 + s[i01 + 1] * a01 + s[i11 + 1] * a11) / aSum);
        dst[dIdx + 2] = Math.round((s[i00 + 2] * a00 + s[i10 + 2] * a10 + s[i01 + 2] * a01 + s[i11 + 2] * a11) / aSum);
        dst[dIdx + 3] = Math.round(aSum / 4);
      }
    }
  }

  return { width: dstW, height: dstH, data: dst };
}

/**
 * Measure and harmonize colors across the HEAD-BODY neck seam so there is no visible seam line.
 */
export function harmonizeNeckSeam(
  headMesh: MeshData,
  bodyMesh: MeshData,
  headTex: TextureBuffer,
  bodyTex: TextureBuffer,
  seamPairs: SeamVertexPair[],
  blendStrength: number
): {
  sampledBoundaryPoints: number;
  meanColorDeltaBeforeBlend: number;
  meanColorDeltaAfterBlend: number;
  maxColorDeltaAfterBlend: number;
} {
  if (seamPairs.length === 0) {
    return {
      sampledBoundaryPoints: 0,
      meanColorDeltaBeforeBlend: 0,
      meanColorDeltaAfterBlend: 0,
      maxColorDeltaAfterBlend: 0,
    };
  }

  // Build vertex -> UV lookup for seam vertices
  const headVertToUV = new Map<number, number>();
  for (let i = 0; i < headMesh.triVerts.length; i++) {
    headVertToUV.set(headMesh.triVerts[i], headMesh.triUvs[i]);
  }
  const bodyVertToUV = new Map<number, number>();
  for (let i = 0; i < bodyMesh.triVerts.length; i++) {
    bodyVertToUV.set(bodyMesh.triVerts[i], bodyMesh.triUvs[i]);
  }

  const measureDelta = (): { mean: number; max: number } => {
    let sum = 0;
    let max = 0;
    let count = 0;
    for (const pair of seamPairs) {
      const huv = headVertToUV.get(pair.headVertexIndex);
      const buv = bodyVertToUV.get(pair.bodyVertexIndex);
      if (huv === undefined || buv === undefined) continue;

      const [hr, hg, hb] = sampleTextureBilinear(
        headTex,
        headMesh.uvs[huv * 2],
        headMesh.uvs[huv * 2 + 1]
      );
      const [br, bg, bb] = sampleTextureBilinear(
        bodyTex,
        bodyMesh.uvs[buv * 2],
        bodyMesh.uvs[buv * 2 + 1]
      );
      const delta = Math.hypot(hr - br, hg - bg, hb - bb);
      sum += delta;
      if (delta > max) max = delta;
      count++;
    }
    return { mean: count > 0 ? sum / count : 0, max };
  };

  const before = measureDelta();

  if (blendStrength > 0) {
    const blendPixel = (
      tex: TextureBuffer,
      u: number,
      v: number,
      targetR: number,
      targetG: number,
      targetB: number,
      alpha: number
    ) => {
      const cx = Math.round(Math.max(0, Math.min(1, u)) * (tex.width - 1));
      const cy = Math.round((1 - Math.max(0, Math.min(1, v))) * (tex.height - 1));
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= tex.height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= tex.width) continue;
          const idx = (ny * tex.width + nx) * 4;
          if (tex.data[idx + 3] === 0) continue;
          const w = dx === 0 && dy === 0 ? alpha : alpha * 0.45;
          tex.data[idx] = Math.round(tex.data[idx] * (1 - w) + targetR * w);
          tex.data[idx + 1] = Math.round(tex.data[idx + 1] * (1 - w) + targetG * w);
          tex.data[idx + 2] = Math.round(tex.data[idx + 2] * (1 - w) + targetB * w);
        }
      }
    };

    for (const pair of seamPairs) {
      const huv = headVertToUV.get(pair.headVertexIndex);
      const buv = bodyVertToUV.get(pair.bodyVertexIndex);
      if (huv === undefined || buv === undefined) continue;

      const hu = headMesh.uvs[huv * 2], hv = headMesh.uvs[huv * 2 + 1];
      const bu = bodyMesh.uvs[buv * 2], bv = bodyMesh.uvs[buv * 2 + 1];

      const [hr, hg, hb] = sampleTextureBilinear(headTex, hu, hv);
      const [br, bg, bb] = sampleTextureBilinear(bodyTex, bu, bv);

      const avgR = (hr + br) * 0.5;
      const avgG = (hg + bg) * 0.5;
      const avgB = (hb + bb) * 0.5;

      blendPixel(headTex, hu, hv, avgR, avgG, avgB, blendStrength);
      blendPixel(bodyTex, bu, bv, avgR, avgG, avgB, blendStrength);
    }
  }

  const after = measureDelta();

  return {
    sampledBoundaryPoints: seamPairs.length,
    meanColorDeltaBeforeBlend: Number(before.mean.toFixed(3)),
    meanColorDeltaAfterBlend: Number(after.mean.toFixed(3)),
    maxColorDeltaAfterBlend: Number(after.max.toFixed(3)),
  };
}
