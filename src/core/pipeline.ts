import { TriangleBVH } from './bvh';
import { estimateDefaultNeckCutY, segmentHeadAndBody } from './meshSegmenter';
import { bakePartTexture, harmonizeNeckSeam } from './textureBaker';
import {
  BakeConfig,
  ConversionReport,
  MeshData,
  SegmentationResult,
  TextureBuffer,
  UVLayoutResult,
} from './types';
import { applyUVLayoutToMesh, generateIndependentUVLayout } from './uvGenerator';

export interface PipelineProgress {
  stage: string;
  percent: number;
}

export interface PipelineOutput {
  segmentation: SegmentationResult;
  headUV: UVLayoutResult;
  bodyUV: UVLayoutResult;
  /** HEAD mesh with original UVs (for comparison/baking) */
  headOrigUVMesh: MeshData;
  /** BODY mesh with original UVs (for comparison/baking) */
  bodyOrigUVMesh: MeshData;
  /** HEAD mesh with new independent HEAD UV */
  headMesh: MeshData;
  /** BODY mesh with new independent BODY UV */
  bodyMesh: MeshData;
  headTexture: TextureBuffer;
  bodyTexture: TextureBuffer;
  report: ConversionReport;
}

export function createDefaultBakeConfig(mesh?: MeshData): BakeConfig {
  return {
    outputSize: 1024,
    neckCutY: mesh ? Number(estimateDefaultNeckCutY(mesh).toFixed(4)) : 5.5,
    islandMarginPx: 8,
    edgePaddingPx: 16,
    supersample: 1,
    seamBlendStrength: 0.65,
    allowIslandRotation: true,
  };
}

export function runConversionPipeline(
  inputMesh: MeshData,
  sourceTexture: TextureBuffer,
  config: BakeConfig,
  meta: { modelName: string; skinName: string; useBVH?: boolean },
  onProgress?: (p: PipelineProgress) => void
): PipelineOutput {
  const t0 = Date.now();

  onProgress?.({ stage: 'Segmenting HEAD and BODY meshes...', percent: 15 });
  const segmentation = segmentHeadAndBody(inputMesh, config.neckCutY);

  onProgress?.({ stage: 'Generating independent HEAD UV layout...', percent: 30 });
  const headUV = generateIndependentUVLayout(segmentation.headMesh, {
    textureSize: config.outputSize,
    marginPx: config.islandMarginPx,
    allowRotation: config.allowIslandRotation,
  });

  onProgress?.({ stage: 'Generating independent BODY UV layout...', percent: 45 });
  const bodyUV = generateIndependentUVLayout(segmentation.bodyMesh, {
    textureSize: config.outputSize,
    marginPx: config.islandMarginPx,
    allowRotation: config.allowIslandRotation,
  });

  const headMesh = applyUVLayoutToMesh(segmentation.headMesh, headUV);
  const bodyMesh = applyUVLayoutToMesh(segmentation.bodyMesh, bodyUV);

  const sourceBVH = meta.useBVH ? new TriangleBVH(inputMesh) : undefined;

  onProgress?.({ stage: 'Baking 1024x1024 HEAD.png texture...', percent: 60 });
  const headBake = bakePartTexture(headMesh, segmentation.headMesh, sourceTexture, {
    size: config.outputSize,
    edgePaddingPx: config.edgePaddingPx,
    supersample: config.supersample,
    sourceBVH,
    sourceMeshForBVH: meta.useBVH ? inputMesh : undefined,
  });

  onProgress?.({ stage: 'Baking 1024x1024 BODY.png texture...', percent: 80 });
  const bodyBake = bakePartTexture(bodyMesh, segmentation.bodyMesh, sourceTexture, {
    size: config.outputSize,
    edgePaddingPx: config.edgePaddingPx,
    supersample: config.supersample,
    sourceBVH,
    sourceMeshForBVH: meta.useBVH ? inputMesh : undefined,
  });

  onProgress?.({ stage: 'Harmonizing head-neck seam continuity...', percent: 95 });
  const seamContinuity = harmonizeNeckSeam(
    headMesh,
    bodyMesh,
    headBake.texture,
    bodyBake.texture,
    segmentation.seamPairs,
    config.seamBlendStrength
  );

  const durationMs = Date.now() - t0;

  const report: ConversionReport = {
    timestamp: new Date().toISOString(),
    modelName: meta.modelName,
    skinName: meta.skinName,
    config,
    segmentation: segmentation.stats,
    headUV: {
      islandCount: headUV.islands.length,
      canvasCoverage: Number(headUV.canvasCoverage.toFixed(4)),
      packingEfficiency: Number(headUV.packingEfficiency.toFixed(4)),
      emptyRatio: Number(headUV.emptyRatio.toFixed(4)),
      outOfBoundsCount: headUV.outOfBoundsCount,
      overlapTrianglePairs: headUV.overlapTrianglePairs,
    },
    bodyUV: {
      islandCount: bodyUV.islands.length,
      canvasCoverage: Number(bodyUV.canvasCoverage.toFixed(4)),
      packingEfficiency: Number(bodyUV.packingEfficiency.toFixed(4)),
      emptyRatio: Number(bodyUV.emptyRatio.toFixed(4)),
      outOfBoundsCount: bodyUV.outOfBoundsCount,
      overlapTrianglePairs: bodyUV.overlapTrianglePairs,
    },
    headTexture: headBake.stats,
    bodyTexture: bodyBake.stats,
    seamContinuity,
    durationMs,
  };

  onProgress?.({ stage: 'Conversion complete', percent: 100 });

  return {
    segmentation,
    headUV,
    bodyUV,
    headOrigUVMesh: segmentation.headMesh,
    bodyOrigUVMesh: segmentation.bodyMesh,
    headMesh,
    bodyMesh,
    headTexture: headBake.texture,
    bodyTexture: bodyBake.texture,
    report,
  };
}
