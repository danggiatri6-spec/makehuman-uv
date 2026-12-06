import { serializeOBJ } from './objParser';
import {
  ConversionReport,
  MeshData,
  SkinManifest,
  SkinResolution,
  TextureBuffer,
  UVLayoutResult,
} from './types';

export interface ExportBundleInput {
  headMesh: MeshData;
  bodyMesh: MeshData;
  headTexture: TextureBuffer;
  bodyTexture: TextureBuffer;
  texturesByResolution?: Partial<Record<SkinResolution, { head: TextureBuffer; body: TextureBuffer }>>;
  skinManifest?: SkinManifest;
  headUV: UVLayoutResult;
  bodyUV: UVLayoutResult;
  report: ConversionReport;
  encodePng: (tex: TextureBuffer) => Uint8Array;
}

export function buildReassembledOBJ(headMesh: MeshData, bodyMesh: MeshData): {
  objText: string;
  mtlText: string;
} {
  const mtlText = [
    '# MakeHuman UV Studio - Reassembled Material Library',
    'newmtl HEAD',
    'Ka 0.200000 0.200000 0.200000',
    'Kd 1.000000 1.000000 1.000000',
    'Ks 0.050000 0.050000 0.050000',
    'map_Kd HEAD.png',
    '',
    'newmtl BODY',
    'Ka 0.200000 0.200000 0.200000',
    'Kd 1.000000 1.000000 1.000000',
    'Ks 0.050000 0.050000 0.050000',
    'map_Kd BODY.png',
    '',
  ].join('\n');

  const lines: string[] = [];
  lines.push('# Reassembled MakeHuman Model (HEAD + BODY Dual-UV)');
  lines.push('mtllib REASSEMBLED.mtl');
  lines.push('o MakeHuman_Reassembled');

  // Vertices: head first, then body
  for (let v = 0; v < headMesh.vertexCount; v++) {
    lines.push(
      `v ${headMesh.positions[v * 3].toFixed(6)} ${headMesh.positions[v * 3 + 1].toFixed(6)} ${headMesh.positions[v * 3 + 2].toFixed(6)}`
    );
  }
  for (let v = 0; v < bodyMesh.vertexCount; v++) {
    lines.push(
      `v ${bodyMesh.positions[v * 3].toFixed(6)} ${bodyMesh.positions[v * 3 + 1].toFixed(6)} ${bodyMesh.positions[v * 3 + 2].toFixed(6)}`
    );
  }

  // UVs: head first, then body
  for (let uv = 0; uv < headMesh.uvCount; uv++) {
    lines.push(`vt ${headMesh.uvs[uv * 2].toFixed(6)} ${headMesh.uvs[uv * 2 + 1].toFixed(6)}`);
  }
  for (let uv = 0; uv < bodyMesh.uvCount; uv++) {
    lines.push(`vt ${bodyMesh.uvs[uv * 2].toFixed(6)} ${bodyMesh.uvs[uv * 2 + 1].toFixed(6)}`);
  }

  // Normals: head first, then body
  for (let v = 0; v < headMesh.vertexCount; v++) {
    lines.push(
      `vn ${headMesh.normals[v * 3].toFixed(6)} ${headMesh.normals[v * 3 + 1].toFixed(6)} ${headMesh.normals[v * 3 + 2].toFixed(6)}`
    );
  }
  for (let v = 0; v < bodyMesh.vertexCount; v++) {
    lines.push(
      `vn ${bodyMesh.normals[v * 3].toFixed(6)} ${bodyMesh.normals[v * 3 + 1].toFixed(6)} ${bodyMesh.normals[v * 3 + 2].toFixed(6)}`
    );
  }

  lines.push('g HEAD');
  lines.push('usemtl HEAD');
  for (let t = 0; t < headMesh.triangleCount; t++) {
    const v0 = headMesh.triVerts[t * 3] + 1;
    const v1 = headMesh.triVerts[t * 3 + 1] + 1;
    const v2 = headMesh.triVerts[t * 3 + 2] + 1;
    const uv0 = headMesh.triUvs[t * 3] + 1;
    const uv1 = headMesh.triUvs[t * 3 + 1] + 1;
    const uv2 = headMesh.triUvs[t * 3 + 2] + 1;
    lines.push(`f ${v0}/${uv0}/${v0} ${v1}/${uv1}/${v1} ${v2}/${uv2}/${v2}`);
  }

  const vOff = headMesh.vertexCount;
  const uvOff = headMesh.uvCount;
  lines.push('g BODY');
  lines.push('usemtl BODY');
  for (let t = 0; t < bodyMesh.triangleCount; t++) {
    const v0 = bodyMesh.triVerts[t * 3] + 1 + vOff;
    const v1 = bodyMesh.triVerts[t * 3 + 1] + 1 + vOff;
    const v2 = bodyMesh.triVerts[t * 3 + 2] + 1 + vOff;
    const uv0 = bodyMesh.triUvs[t * 3] + 1 + uvOff;
    const uv1 = bodyMesh.triUvs[t * 3 + 1] + 1 + uvOff;
    const uv2 = bodyMesh.triUvs[t * 3 + 2] + 1 + uvOff;
    lines.push(`f ${v0}/${uv0}/${v0} ${v1}/${uv1}/${v1} ${v2}/${uv2}/${v2}`);
  }

  return { objText: lines.join('\n') + '\n', mtlText };
}

export function renderUVLayoutSVG(mesh: MeshData, strokeColor = '#38bdf8'): string {
  const size = 1024;
  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`,
    `<rect width="${size}" height="${size}" fill="#0f172a"/>`,
    `<g stroke="${strokeColor}" stroke-width="0.6" fill="rgba(56,189,248,0.12)">`,
  ];

  for (let t = 0; t < mesh.triangleCount; t++) {
    const i0 = mesh.triUvs[t * 3];
    const i1 = mesh.triUvs[t * 3 + 1];
    const i2 = mesh.triUvs[t * 3 + 2];
    const x0 = (mesh.uvs[i0 * 2] * size).toFixed(2);
    const y0 = ((1 - mesh.uvs[i0 * 2 + 1]) * size).toFixed(2);
    const x1 = (mesh.uvs[i1 * 2] * size).toFixed(2);
    const y1 = ((1 - mesh.uvs[i1 * 2 + 1]) * size).toFixed(2);
    const x2 = (mesh.uvs[i2 * 2] * size).toFixed(2);
    const y2 = ((1 - mesh.uvs[i2 * 2 + 1]) * size).toFixed(2);
    lines.push(`<polygon points="${x0},${y0} ${x1},${y1} ${x2},${y2}"/>`);
  }

  lines.push('</g></svg>');
  return lines.join('\n');
}

export function buildExportFiles(input: ExportBundleInput): Record<string, Uint8Array | string> {
  const headPng = input.encodePng(input.headTexture);
  const bodyPng = input.encodePng(input.bodyTexture);

  const headMtl = [
    'newmtl HEAD',
    'Kd 1.000000 1.000000 1.000000',
    'map_Kd HEAD.png',
    '',
  ].join('\n');

  const bodyMtl = [
    'newmtl BODY',
    'Kd 1.000000 1.000000 1.000000',
    'map_Kd BODY.png',
    '',
  ].join('\n');

  const headObj = serializeOBJ(input.headMesh, { mtlFile: 'HEAD.mtl', defaultMaterial: 'HEAD' });
  const bodyObj = serializeOBJ(input.bodyMesh, { mtlFile: 'BODY.mtl', defaultMaterial: 'BODY' });
  const reassembled = buildReassembledOBJ(input.headMesh, input.bodyMesh);

  const outFiles: Record<string, Uint8Array | string> = {
    'HEAD.png': headPng,
    'BODY.png': bodyPng,
    'HEAD.obj': headObj,
    'HEAD.mtl': headMtl,
    'BODY.obj': bodyObj,
    'BODY.mtl': bodyMtl,
    'REASSEMBLED.obj': reassembled.objText,
    'REASSEMBLED.mtl': reassembled.mtlText,
    'HEAD_uv.svg': renderUVLayoutSVG(input.headMesh, '#38bdf8'),
    'BODY_uv.svg': renderUVLayoutSVG(input.bodyMesh, '#34d399'),
    'HEAD_uv.json': JSON.stringify(
      {
        islandCount: input.headUV.islands.length,
        canvasCoverage: input.headUV.canvasCoverage,
        packingEfficiency: input.headUV.packingEfficiency,
        islands: input.headUV.islands,
      },
      null,
      2
    ),
    'BODY_uv.json': JSON.stringify(
      {
        islandCount: input.bodyUV.islands.length,
        canvasCoverage: input.bodyUV.canvasCoverage,
        packingEfficiency: input.bodyUV.packingEfficiency,
        islands: input.bodyUV.islands,
      },
      null,
      2
    ),
    'config.json': JSON.stringify(input.report.config, null, 2),
    'conversion_report.json': JSON.stringify(input.report, null, 2),
  };

  if (input.texturesByResolution) {
    for (const [resKey, pair] of Object.entries(input.texturesByResolution)) {
      if (!pair) continue;
      outFiles[`${resKey}/HEAD.png`] = input.encodePng(pair.head);
      outFiles[`${resKey}/BODY.png`] = input.encodePng(pair.body);
    }
  }

  if (input.skinManifest) {
    outFiles['skin_manifest.json'] = JSON.stringify(input.skinManifest, null, 2);
  }

  return outFiles;
}
