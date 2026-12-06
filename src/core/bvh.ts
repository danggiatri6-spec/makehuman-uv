import { MeshData } from './types';

interface BVHNode {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  left: BVHNode | null;
  right: BVHNode | null;
  triStart: number;
  triCount: number;
}

export interface ClosestSurfaceHit {
  triIndex: number;
  distSq: number;
  /** Barycentric coordinates (b0, b1, b2) on the triangle */
  b0: number;
  b1: number;
  b2: number;
}

/**
 * Closest point on triangle ABC to point P (Christer Ericson, Real-Time Collision Detection).
 * Returns barycentric coordinates (b0, b1, b2) and squared distance.
 */
export function closestPointOnTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number
): { distSq: number; b0: number; b1: number; b2: number } {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    const dx = px - ax, dy = py - ay, dz = pz - az;
    return { distSq: dx * dx + dy * dy + dz * dz, b0: 1, b1: 0, b2: 0 };
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    const dx = px - bx, dy = py - by, dz = pz - bz;
    return { distSq: dx * dx + dy * dy + dz * dz, b0: 0, b1: 1, b2: 0 };
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const qx = ax + v * abx, qy = ay + v * aby, qz = az + v * abz;
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { distSq: dx * dx + dy * dy + dz * dz, b0: 1 - v, b1: v, b2: 0 };
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    const dx = px - cx, dy = py - cy, dz = pz - cz;
    return { distSq: dx * dx + dy * dy + dz * dz, b0: 0, b1: 0, b2: 1 };
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const qx = ax + w * acx, qy = ay + w * acy, qz = az + w * acz;
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { distSq: dx * dx + dy * dy + dz * dz, b0: 1 - w, b1: 0, b2: w };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const qx = bx + w * (cx - bx), qy = by + w * (cy - by), qz = bz + w * (cz - bz);
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { distSq: dx * dx + dy * dy + dz * dz, b0: 0, b1: 1 - w, b2: w };
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  const qx = ax + abx * v + acx * w;
  const qy = ay + aby * v + acy * w;
  const qz = az + abz * v + acz * w;
  const dx = px - qx, dy = py - qy, dz = pz - qz;
  return { distSq: dx * dx + dy * dy + dz * dz, b0: u, b1: v, b2: w };
}

function pointToBoxDistSq(
  px: number, py: number, pz: number,
  node: BVHNode
): number {
  let dx = 0;
  if (px < node.minX) dx = node.minX - px;
  else if (px > node.maxX) dx = px - node.maxX;

  let dy = 0;
  if (py < node.minY) dy = node.minY - py;
  else if (py > node.maxY) dy = py - node.maxY;

  let dz = 0;
  if (pz < node.minZ) dz = node.minZ - pz;
  else if (pz > node.maxZ) dz = pz - node.maxZ;

  return dx * dx + dy * dy + dz * dz;
}

/**
 * Fast 3D Triangle BVH for surface correspondence queries.
 */
export class TriangleBVH {
  private mesh: MeshData;
  private triOrder: Uint32Array;
  private centroids: Float32Array;
  private triBounds: Float32Array;
  private root: BVHNode;

  constructor(mesh: MeshData) {
    this.mesh = mesh;
    const n = mesh.triangleCount;
    this.triOrder = new Uint32Array(n);
    this.centroids = new Float32Array(n * 3);
    this.triBounds = new Float32Array(n * 6);

    const pos = mesh.positions;
    const tv = mesh.triVerts;

    for (let t = 0; t < n; t++) {
      this.triOrder[t] = t;
      const i0 = tv[t * 3];
      const i1 = tv[t * 3 + 1];
      const i2 = tv[t * 3 + 2];

      const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
      const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
      const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];

      this.centroids[t * 3] = (x0 + x1 + x2) / 3;
      this.centroids[t * 3 + 1] = (y0 + y1 + y2) / 3;
      this.centroids[t * 3 + 2] = (z0 + z1 + z2) / 3;

      this.triBounds[t * 6] = Math.min(x0, x1, x2);
      this.triBounds[t * 6 + 1] = Math.min(y0, y1, y2);
      this.triBounds[t * 6 + 2] = Math.min(z0, z1, z2);
      this.triBounds[t * 6 + 3] = Math.max(x0, x1, x2);
      this.triBounds[t * 6 + 4] = Math.max(y0, y1, y2);
      this.triBounds[t * 6 + 5] = Math.max(z0, z1, z2);
    }

    this.root = this.buildNode(0, n);
  }

  private buildNode(start: number, count: number): BVHNode {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let i = start; i < start + count; i++) {
      const t = this.triOrder[i];
      const b = t * 6;
      if (this.triBounds[b] < minX) minX = this.triBounds[b];
      if (this.triBounds[b + 1] < minY) minY = this.triBounds[b + 1];
      if (this.triBounds[b + 2] < minZ) minZ = this.triBounds[b + 2];
      if (this.triBounds[b + 3] > maxX) maxX = this.triBounds[b + 3];
      if (this.triBounds[b + 4] > maxY) maxY = this.triBounds[b + 4];
      if (this.triBounds[b + 5] > maxZ) maxZ = this.triBounds[b + 5];
    }

    if (count <= 8) {
      return { minX, minY, minZ, maxX, maxY, maxZ, left: null, right: null, triStart: start, triCount: count };
    }

    const dx = maxX - minX;
    const dy = maxY - minY;
    const dz = maxZ - minZ;
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
    const midCoord =
      axis === 0 ? (minX + maxX) * 0.5 : axis === 1 ? (minY + maxY) * 0.5 : (minZ + maxZ) * 0.5;

    let left = start;
    let right = start + count - 1;
    while (left <= right) {
      const t = this.triOrder[left];
      if (this.centroids[t * 3 + axis] < midCoord) {
        left++;
      } else {
        const tmp = this.triOrder[left];
        this.triOrder[left] = this.triOrder[right];
        this.triOrder[right] = tmp;
        right--;
      }
    }

    let split = left;
    if (split === start || split === start + count) {
      split = start + (count >> 1);
    }

    return {
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      left: this.buildNode(start, split - start),
      right: this.buildNode(split, start + count - split),
      triStart: 0,
      triCount: 0,
    };
  }

  public findClosestPoint(px: number, py: number, pz: number): ClosestSurfaceHit {
    let bestDistSq = Infinity;
    let bestTri = 0;
    let bestB0 = 1;
    let bestB1 = 0;
    let bestB2 = 0;

    const pos = this.mesh.positions;
    const tv = this.mesh.triVerts;
    const stack: BVHNode[] = [this.root];

    while (stack.length > 0) {
      const node = stack.pop()!;
      if (pointToBoxDistSq(px, py, pz, node) >= bestDistSq) continue;

      if (node.left === null && node.right === null) {
        for (let i = node.triStart; i < node.triStart + node.triCount; i++) {
          const t = this.triOrder[i];
          const i0 = tv[t * 3], i1 = tv[t * 3 + 1], i2 = tv[t * 3 + 2];
          const res = closestPointOnTriangle(
            px, py, pz,
            pos[i0 * 3], pos[i0 * 3 + 1], pos[i0 * 3 + 2],
            pos[i1 * 3], pos[i1 * 3 + 1], pos[i1 * 3 + 2],
            pos[i2 * 3], pos[i2 * 3 + 1], pos[i2 * 3 + 2]
          );
          if (res.distSq < bestDistSq) {
            bestDistSq = res.distSq;
            bestTri = t;
            bestB0 = res.b0;
            bestB1 = res.b1;
            bestB2 = res.b2;
          }
        }
      } else {
        const dL = node.left ? pointToBoxDistSq(px, py, pz, node.left) : Infinity;
        const dR = node.right ? pointToBoxDistSq(px, py, pz, node.right) : Infinity;
        if (dL < dR) {
          if (dR < bestDistSq && node.right) stack.push(node.right);
          if (dL < bestDistSq && node.left) stack.push(node.left);
        } else {
          if (dL < bestDistSq && node.left) stack.push(node.left);
          if (dR < bestDistSq && node.right) stack.push(node.right);
        }
      }
    }

    return { triIndex: bestTri, distSq: bestDistSq, b0: bestB0, b1: bestB1, b2: bestB2 };
  }
}
