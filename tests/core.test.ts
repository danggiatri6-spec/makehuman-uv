import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TriangleBVH } from '../src/core/bvh';
import { evaluateDeviceCapability, resolveEffectiveResolution } from '../src/core/deviceProfiler';
import { buildExportFiles } from '../src/core/exporter';
import { estimateDefaultNeckCutY, segmentHeadAndBody } from '../src/core/meshSegmenter';
import { computeBoundingBox, computeSmoothNormals, parseOBJ } from '../src/core/objParser';
import { createDefaultBakeConfig, runConversionPipeline } from '../src/core/pipeline';
import { decodePNG, encodePNG } from '../src/core/pngCodec';
import { applyMakeHumanTargets, parseMakeHumanTarget } from '../src/core/targetParser';
import { MeshData, TextureBuffer } from '../src/core/types';

const RES_DIR = path.resolve(__dirname, '../resources/makehuman');

function makeSyntheticSkinTexture(size = 512): TextureBuffer {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = 1 - y / size;
      const idx = (y * size + x) * 4;
      const wave = Math.sin(u * 40) * Math.cos(v * 40) * 18;
      data[idx] = Math.max(0, Math.min(255, Math.round(195 + u * 45 + wave)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(145 + v * 45 + wave * 0.6)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(120 + (1 - u) * 35)));
      data[idx + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

describe('MakeHuman UV Core Engine — Round 2 Technical Audit', () => {
  const baseObjPath = path.join(RES_DIR, '3dobjs/base.obj');
  const baseText = fs.readFileSync(baseObjPath, 'utf8');
  const baseMesh = parseOBJ(baseText, { name: 'MakeHuman_Base', excludeMakeHumanHelpers: true });

  it('imports MakeHuman base.obj with valid geometry and UVs', () => {
    expect(baseMesh.vertexCount).toBeGreaterThan(13000);
    expect(baseMesh.triangleCount).toBeGreaterThan(25000);
    expect(baseMesh.uvCount).toBeGreaterThan(13000);
    expect(baseMesh.bounds.max.y).toBeGreaterThan(baseMesh.bounds.min.y);
  });

  it('segments raised-arm pose without misclassifying arms/hands as HEAD', () => {
    const cutY = estimateDefaultNeckCutY(baseMesh);
    const raisedPos = new Float32Array(baseMesh.positions);
    for (let v = 0; v < baseMesh.vertexCount; v++) {
      const x = raisedPos[v * 3];
      if (Math.abs(x) > 2.2) {
        raisedPos[v * 3 + 1] = cutY + 2.5 + Math.abs(x) * 0.4;
      }
    }
    const raisedMesh: MeshData = {
      ...baseMesh,
      name: 'RaisedArmsPose',
      positions: raisedPos,
      normals: computeSmoothNormals(raisedPos, baseMesh.triVerts, baseMesh.vertexCount),
      bounds: computeBoundingBox(raisedPos),
    };

    const seg = segmentHeadAndBody(raisedMesh, cutY);
    expect(Math.abs(seg.headMesh.bounds.max.x)).toBeLessThan(2.0);
    expect(Math.abs(seg.headMesh.bounds.min.x)).toBeLessThan(2.0);
    expect(seg.bodyMesh.bounds.max.y).toBeGreaterThan(cutY + 2.5);
    expect(seg.stats.maxSeamGap).toBeLessThan(1e-5);
  });

  it('segments tilted-head pose without clipping ears or cheek', () => {
    const cutY = estimateDefaultNeckCutY(baseMesh);
    const tiltedPos = new Float32Array(baseMesh.positions);
    for (let v = 0; v < baseMesh.vertexCount; v++) {
      const y = tiltedPos[v * 3 + 1];
      if (y > cutY && Math.abs(tiltedPos[v * 3]) < 2.2) {
        tiltedPos[v * 3] += (y - cutY) * 1.4;
      }
    }
    const tiltedMesh: MeshData = {
      ...baseMesh,
      name: 'TiltedHeadPose',
      positions: tiltedPos,
      normals: computeSmoothNormals(tiltedPos, baseMesh.triVerts, baseMesh.vertexCount),
      bounds: computeBoundingBox(tiltedPos),
    };

    const seg = segmentHeadAndBody(tiltedMesh, cutY);
    expect(seg.headMesh.bounds.max.x).toBeGreaterThan(3.0);
    expect(seg.stats.maxSeamGap).toBeLessThan(1e-5);
  });

  it('adapts neck cut and bakes cleanly across varied body types & skins (heavy male, slim female, baby)', () => {
    const cases = [
      {
        name: 'HeavyMale_DarkSkin',
        target: 'targets/universal-male-heavy.target',
        skin: 'skins/young_darkskinned_male_diffuse.png',
      },
      {
        name: 'SlimFemale_AsianSkin',
        target: 'targets/universal-female-slim.target',
        skin: 'skins/young_lightskinned_female_diffuse3.png',
      },
      {
        name: 'Baby_DarkFemaleSkin',
        target: 'targets/universal-female-baby.target',
        skin: 'skins/young_darkskinned_female_diffuse.png',
      },
    ];

    for (const c of cases) {
      const deltas = parseMakeHumanTarget(fs.readFileSync(path.join(RES_DIR, c.target), 'utf8'));
      const mesh = applyMakeHumanTargets(baseMesh, [{ deltas }], c.name);
      const skin = decodePNG(fs.readFileSync(path.join(RES_DIR, c.skin)));
      const cfg = createDefaultBakeConfig(mesh);

      const out = runConversionPipeline(mesh, skin, cfg, {
        modelName: c.name,
        skinName: c.skin,
      });

      expect(out.report.segmentation.maxSeamGap).toBeLessThan(1e-5);
      expect(out.report.headUV.outOfBoundsCount).toBe(0);
      expect(out.report.bodyUV.outOfBoundsCount).toBe(0);
      expect(out.report.headUV.overlapTrianglePairs).toBe(0);
      expect(out.report.bodyUV.overlapTrianglePairs).toBe(0);
      expect(out.report.headTexture.isBlank).toBe(false);
      expect(out.report.bodyTexture.isBlank).toBe(false);
      expect(out.report.seamContinuity.meanColorDeltaAfterBlend).toBeLessThan(8);
    }
  });

  it('exports HEAD/BODY/REASSEMBLED OBJ+MTL+PNG and re-imports them cleanly', () => {
    const skin = makeSyntheticSkinTexture(512);
    const config = createDefaultBakeConfig(baseMesh);
    const out = runConversionPipeline(baseMesh, skin, config, {
      modelName: 'RoundTripTest',
      skinName: 'Synthetic',
    });

    const files = buildExportFiles({
      headMesh: out.headMesh,
      bodyMesh: out.bodyMesh,
      headTexture: out.headTexture,
      bodyTexture: out.bodyTexture,
      headUV: out.headUV,
      bodyUV: out.bodyUV,
      report: out.report,
      encodePng: encodePNG,
    });

    const reHead = parseOBJ(files['HEAD.obj'] as string, { excludeMakeHumanHelpers: false });
    const reBody = parseOBJ(files['BODY.obj'] as string, { excludeMakeHumanHelpers: false });
    const reFull = parseOBJ(files['REASSEMBLED.obj'] as string, { excludeMakeHumanHelpers: false });

    expect(reHead.vertexCount).toBe(out.headMesh.vertexCount);
    expect(reHead.triangleCount).toBe(out.headMesh.triangleCount);
    expect(reBody.vertexCount).toBe(out.bodyMesh.vertexCount);
    expect(reBody.triangleCount).toBe(out.bodyMesh.triangleCount);
    expect(reFull.triangleCount).toBe(out.headMesh.triangleCount + out.bodyMesh.triangleCount);
    expect(reFull.groupNames).toContain('HEAD');
    expect(reFull.groupNames).toContain('BODY');

    expect(files['REASSEMBLED.mtl'] as string).toContain('map_Kd HEAD.png');
    expect(files['REASSEMBLED.mtl'] as string).toContain('map_Kd BODY.png');

    const pngHead = decodePNG(files['HEAD.png'] as Uint8Array);
    const pngBody = decodePNG(files['BODY.png'] as Uint8Array);
    expect(pngHead.width).toBe(1024);
    expect(pngHead.height).toBe(1024);
    expect(pngBody.width).toBe(1024);
    expect(pngBody.height).toBe(1024);
  });

  it('supports TriangleBVH surface correspondence queries', () => {
    const bvh = new TriangleBVH(baseMesh);
    const hit = bvh.findClosestPoint(
      baseMesh.positions[0],
      baseMesh.positions[1],
      baseMesh.positions[2]
    );
    expect(hit.distSq).toBeLessThan(1e-6);
    expect(hit.b0 + hit.b1 + hit.b2).toBeCloseTo(1, 5);
  });

  it('generates unified-UV 2048 & 1024 from HD master, and refuses to upscale 1024 source to fake 2048', () => {
    const hdSkin = decodePNG(
      fs.readFileSync(path.join(RES_DIR, 'skins/young_lightskinned_female_diffuse.png'))
    );
    const cfg = createDefaultBakeConfig(baseMesh);
    const hdOut = runConversionPipeline(baseMesh, hdSkin, cfg, {
      modelName: 'DualRes_HD',
      skinName: 'young_lightskinned_female_diffuse.png',
    });

    expect(hdOut.skinManifest.supportedResolutions).toEqual([1024, 2048]);
    expect(hdOut.skinManifest.masterSource.isTrueHDMaster).toBe(true);
    expect(hdOut.texturesByResolution[2048]?.head.width).toBe(2048);
    expect(hdOut.texturesByResolution[2048]?.body.width).toBe(2048);
    expect(hdOut.texturesByResolution[1024]?.head.width).toBe(1024);
    expect(hdOut.texturesByResolution[1024]?.body.width).toBe(1024);

    // Non-HD source (512x512) must NOT be upscaled to 2048
    const sdSkin = makeSyntheticSkinTexture(512);
    const sdOut = runConversionPipeline(baseMesh, sdSkin, cfg, {
      modelName: 'DualRes_SD',
      skinName: 'Synthetic512',
    });
    expect(sdOut.skinManifest.supportedResolutions).toEqual([1024]);
    expect(sdOut.skinManifest.masterSource.isTrueHDMaster).toBe(false);
    expect(sdOut.texturesByResolution[2048]).toBeUndefined();
  });

  it('evaluates device capability and resolves auto/performance/quality modes accurately', () => {
    const highEnd = evaluateDeviceCapability({
      freeSystemMemoryMB: 6144,
      totalSystemMemoryMB: 16384,
      estimatedVramMB: 4096,
      maxTextureSize: 8192,
      gpuRenderer: 'Generic GPU',
      sceneTriangleCount: 26756,
    });
    expect(highEnd.recommendedResolution).toBe(2048);
    expect(resolveEffectiveResolution('auto', highEnd, [1024, 2048])).toBe(2048);
    expect(resolveEffectiveResolution('performance', highEnd, [1024, 2048])).toBe(1024);
    expect(resolveEffectiveResolution('quality', highEnd, [1024])).toBe(1024);

    const lowVram = evaluateDeviceCapability({
      freeSystemMemoryMB: 4096,
      totalSystemMemoryMB: 8192,
      estimatedVramMB: 1024,
      maxTextureSize: 4096,
      gpuRenderer: 'Generic GPU',
      sceneTriangleCount: 26756,
    });
    expect(lowVram.recommendedResolution).toBe(1024);

    const highLoad = evaluateDeviceCapability({
      freeSystemMemoryMB: 4096,
      totalSystemMemoryMB: 8192,
      estimatedVramMB: 2048,
      maxTextureSize: 4096,
      gpuRenderer: 'Generic GPU',
      sceneTriangleCount: 300000,
    });
    expect(highLoad.recommendedResolution).toBe(1024);
  });
});
