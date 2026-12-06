import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TriangleBVH } from '../src/core/bvh';
import { buildExportFiles } from '../src/core/exporter';
import { estimateDefaultNeckCutY, segmentHeadAndBody } from '../src/core/meshSegmenter';
import { parseOBJ } from '../src/core/objParser';
import { createDefaultBakeConfig, runConversionPipeline } from '../src/core/pipeline';
import { decodePNG, encodePNG } from '../src/core/pngCodec';
import { applyMakeHumanTargets, parseMakeHumanTarget } from '../src/core/targetParser';
import { TextureBuffer } from '../src/core/types';
import { generateIndependentUVLayout } from '../src/core/uvGenerator';

const RES_DIR = path.resolve(__dirname, '../resources/makehuman');

function makeSyntheticSkinTexture(size = 512): TextureBuffer {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = 1 - y / size;
      const idx = (y * size + x) * 4;
      // Rich gradient + fine skin-like variation so monochrome check fails and UV mapping is verifiable
      const wave = Math.sin(u * 40) * Math.cos(v * 40) * 18;
      data[idx] = Math.max(0, Math.min(255, Math.round(195 + u * 45 + wave)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(145 + v * 45 + wave * 0.6)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(120 + (1 - u) * 35)));
      data[idx + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

describe('MakeHuman UV Core Engine', () => {
  const baseObjPath = path.join(RES_DIR, '3dobjs/base.obj');
  const baseText = fs.readFileSync(baseObjPath, 'utf8');
  const baseMesh = parseOBJ(baseText, { name: 'MakeHuman_Base', excludeMakeHumanHelpers: true });

  it('imports MakeHuman base.obj with valid geometry and UVs', () => {
    expect(baseMesh.vertexCount).toBeGreaterThan(13000);
    expect(baseMesh.triangleCount).toBeGreaterThan(25000);
    expect(baseMesh.uvCount).toBeGreaterThan(13000);
    expect(baseMesh.bounds.max.y).toBeGreaterThan(baseMesh.bounds.min.y);
  });

  it('applies female and male MakeHuman .target morphs accurately', () => {
    const femaleTarget = parseMakeHumanTarget(
      fs.readFileSync(path.join(RES_DIR, 'targets/caucasian-female-young.target'), 'utf8')
    );
    const maleTarget = parseMakeHumanTarget(
      fs.readFileSync(path.join(RES_DIR, 'targets/caucasian-male-young.target'), 'utf8')
    );

    const femaleMesh = applyMakeHumanTargets(baseMesh, [{ deltas: femaleTarget }], 'Female');
    const maleMesh = applyMakeHumanTargets(baseMesh, [{ deltas: maleTarget }], 'Male');

    expect(femaleMesh.vertexCount).toBe(baseMesh.vertexCount);
    expect(maleMesh.vertexCount).toBe(baseMesh.vertexCount);

    // Ensure female and male meshes differ in 3D geometry
    let diffSum = 0;
    for (let i = 0; i < femaleMesh.positions.length; i++) {
      diffSum += Math.abs(femaleMesh.positions[i] - maleMesh.positions[i]);
    }
    expect(diffSum).toBeGreaterThan(100);
  });

  it('segments HEAD and BODY watertightly with zero neck gap', () => {
    const cutY = estimateDefaultNeckCutY(baseMesh);
    const seg = segmentHeadAndBody(baseMesh, cutY);

    expect(seg.headMesh.triangleCount).toBeGreaterThan(2000);
    expect(seg.bodyMesh.triangleCount).toBeGreaterThan(15000);
    expect(seg.seamPairs.length).toBeGreaterThan(10);
    expect(seg.stats.maxSeamGap).toBeLessThan(1e-5);

    // Check ears, hands/fingers, feet/toes are in their proper bounds
    expect(seg.headMesh.bounds.max.y).toBeCloseTo(baseMesh.bounds.max.y, 3);
    expect(seg.bodyMesh.bounds.min.y).toBeCloseTo(baseMesh.bounds.min.y, 3);
  });

  it('generates independent HEAD and BODY UV layouts with 0 out-of-bounds and 0 overlaps', () => {
    const seg = segmentHeadAndBody(baseMesh);
    const headUV = generateIndependentUVLayout(seg.headMesh, {
      textureSize: 1024,
      marginPx: 8,
      allowRotation: true,
    });
    const bodyUV = generateIndependentUVLayout(seg.bodyMesh, {
      textureSize: 1024,
      marginPx: 8,
      allowRotation: true,
    });

    expect(headUV.outOfBoundsCount).toBe(0);
    expect(bodyUV.outOfBoundsCount).toBe(0);
    expect(headUV.overlapTrianglePairs).toBe(0);
    expect(bodyUV.overlapTrianglePairs).toBe(0);
    expect(headUV.canvasCoverage).toBeGreaterThan(0.15);
    expect(bodyUV.canvasCoverage).toBeGreaterThan(0.15);
  });

  it('bakes 1024x1024 HEAD.png and BODY.png with BVH/exact correspondence and seam continuity', () => {
    const skin = makeSyntheticSkinTexture(512);
    const config = createDefaultBakeConfig(baseMesh);
    const out = runConversionPipeline(baseMesh, skin, config, {
      modelName: 'MakeHuman_Base',
      skinName: 'SyntheticTest',
    });

    expect(out.headTexture.width).toBe(1024);
    expect(out.headTexture.height).toBe(1024);
    expect(out.bodyTexture.width).toBe(1024);
    expect(out.bodyTexture.height).toBe(1024);
    expect(out.report.headTexture.isBlank).toBe(false);
    expect(out.report.bodyTexture.isBlank).toBe(false);
    expect(out.report.headTexture.isMonochrome).toBe(false);
    expect(out.report.bodyTexture.isMonochrome).toBe(false);
    expect(out.report.seamContinuity.meanColorDeltaAfterBlend).toBeLessThan(8);

    // Verify PNG round-trip
    const pngBuf = encodePNG(out.headTexture);
    const decoded = decodePNG(pngBuf);
    expect(decoded.width).toBe(1024);
    expect(decoded.height).toBe(1024);

    // Verify export bundle keys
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
    expect(Object.keys(files)).toContain('HEAD.png');
    expect(Object.keys(files)).toContain('BODY.png');
    expect(Object.keys(files)).toContain('REASSEMBLED.obj');
    expect(Object.keys(files)).toContain('conversion_report.json');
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
});
