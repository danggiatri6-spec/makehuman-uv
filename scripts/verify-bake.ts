import fs from 'node:fs';
import path from 'node:path';
import { buildExportFiles } from '../src/core/exporter';
import { parseOBJ } from '../src/core/objParser';
import { createDefaultBakeConfig, runConversionPipeline } from '../src/core/pipeline';
import { decodePNG, encodePNG } from '../src/core/pngCodec';
import { applyMakeHumanTargets, parseMakeHumanTarget } from '../src/core/targetParser';

const ROOT = path.resolve(__dirname, '..');
const RES = path.join(ROOT, 'resources', 'makehuman');
const OUT_ROOT = path.join(ROOT, 'test-output');

function runCase(
  caseName: string,
  targetFile: string,
  skinFile: string
) {
  console.log(`\n=== Running Real MakeHuman Conversion: ${caseName} ===`);
  const baseText = fs.readFileSync(path.join(RES, '3dobjs', 'base.obj'), 'utf8');
  const baseMesh = parseOBJ(baseText, { name: `MakeHuman_${caseName}`, excludeMakeHumanHelpers: true });

  const targetText = fs.readFileSync(path.join(RES, 'targets', targetFile), 'utf8');
  const deltas = parseMakeHumanTarget(targetText);
  const mesh = applyMakeHumanTargets(baseMesh, [{ deltas }], `MakeHuman_${caseName}`);

  const skinPng = fs.readFileSync(path.join(RES, 'skins', skinFile));
  const skinTex = decodePNG(skinPng);

  const config = createDefaultBakeConfig(mesh);
  config.supersample = 2; // High quality 2x supersampling

  const out = runConversionPipeline(mesh, skinTex, config, {
    modelName: `MakeHuman_${caseName}`,
    skinName: skinFile,
  });

  const outDir = path.join(OUT_ROOT, caseName);
  fs.mkdirSync(outDir, { recursive: true });

  const files = buildExportFiles({
    headMesh: out.headMesh,
    bodyMesh: out.bodyMesh,
    headTexture: out.headTexture,
    bodyTexture: out.bodyTexture,
    texturesByResolution: out.texturesByResolution,
    skinManifest: out.skinManifest,
    headUV: out.headUV,
    bodyUV: out.bodyUV,
    report: out.report,
    encodePng: encodePNG,
  });

  for (const [name, content] of Object.entries(files)) {
    const p = path.join(outDir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (typeof content === 'string') {
      fs.writeFileSync(p, content, 'utf8');
    } else {
      fs.writeFileSync(p, content);
    }
  }

  console.log(JSON.stringify(out.report, null, 2));

  // Assertions
  if (out.report.headUV.outOfBoundsCount !== 0 || out.report.bodyUV.outOfBoundsCount !== 0) {
    throw new Error(`${caseName}: UV out of bounds detected`);
  }
  if (out.report.headUV.overlapTrianglePairs !== 0 || out.report.bodyUV.overlapTrianglePairs !== 0) {
    throw new Error(`${caseName}: UV island overlap detected`);
  }
  if (out.report.headTexture.isBlank || out.report.bodyTexture.isBlank) {
    throw new Error(`${caseName}: Blank texture generated`);
  }
  if (out.report.headTexture.isMonochrome || out.report.bodyTexture.isMonochrome) {
    throw new Error(`${caseName}: Monochrome texture generated`);
  }
  if (out.report.segmentation.maxSeamGap > 1e-4) {
    throw new Error(`${caseName}: Neck seam gap too large: ${out.report.segmentation.maxSeamGap}`);
  }
}

runCase('female', 'caucasian-female-young.target', 'young_lightskinned_female_diffuse.png');
runCase('male', 'caucasian-male-young.target', 'young_lightskinned_male_diffuse.png');
console.log('\nAll real MakeHuman female & male conversion tests PASSED!');
