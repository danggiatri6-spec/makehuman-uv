import { computeBoundingBox, computeSmoothNormals } from './objParser';
import { MeshData } from './types';

export interface MorphDelta {
  vertexIndex: number;
  dx: number;
  dy: number;
  dz: number;
}

/**
 * Parse a MakeHuman .target file (vertexIndex dx dy dz per line).
 */
export function parseMakeHumanTarget(text: string): MorphDelta[] {
  const deltas: MorphDelta[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 4) continue;
    const vertexIndex = parseInt(parts[0], 10);
    const dx = parseFloat(parts[1]);
    const dy = parseFloat(parts[2]);
    const dz = parseFloat(parts[3]);
    if (
      Number.isFinite(vertexIndex) &&
      Number.isFinite(dx) &&
      Number.isFinite(dy) &&
      Number.isFinite(dz)
    ) {
      deltas.push({ vertexIndex, dx, dy, dz });
    }
  }
  return deltas;
}

/**
 * Apply one or more MakeHuman .target morphs onto a base mesh.
 * Note: base.obj must be parsed with excludeMakeHumanHelpers=false if applying
 * raw base.obj vertex indices, OR we map from raw vertex indices.
 * Since MakeHuman's body group occupies vertices 0..13379 in base.obj,
 * vertex indices < mesh.vertexCount apply directly!
 */
export function applyMakeHumanTargets(
  baseMesh: MeshData,
  targets: Array<{ deltas: MorphDelta[]; weight?: number }>,
  newName?: string
): MeshData {
  const positions = new Float32Array(baseMesh.positions);
  const map = baseMesh.origToCompactedVertex;
  for (const { deltas, weight = 1.0 } of targets) {
    for (const d of deltas) {
      const targetV = map
        ? d.vertexIndex >= 0 && d.vertexIndex < map.length
          ? map[d.vertexIndex]
          : -1
        : d.vertexIndex;
      if (targetV >= 0 && targetV < baseMesh.vertexCount) {
        positions[targetV * 3] += d.dx * weight;
        positions[targetV * 3 + 1] += d.dy * weight;
        positions[targetV * 3 + 2] += d.dz * weight;
      }
    }
  }

  const normals = computeSmoothNormals(positions, baseMesh.triVerts, baseMesh.vertexCount);
  return {
    ...baseMesh,
    name: newName ?? baseMesh.name,
    positions,
    normals,
    bounds: computeBoundingBox(positions),
  };
}
