import { TriangleBVH } from './bvh';
import { estimateDefaultNeckCutY, segmentHeadAndBody } from './meshSegmenter';
import {
  bakePartTexture,
  computeTextureStats,
  downsampleTexture2x,
  harmonizeNeckSeam,
} from './textureBaker';
import {
  BakeConfig,
  ConversionReport,
  MeshData,
  SegmentationResult,
  SkinManifest,
  SkinResolution,
  TextureBuffer,
  UVLayoutResult,
} from './types';
import { applyUVLayoutToMesh, generateIndependentUVLayout } from './uvGenerator';

export interface PipelineProgress {
  stage: string;
  percent: number;
}

export interface DualResolutionTextures {
  head: TextureBuffer;
  body: TextureBuffer;
}

export interface PipelineOutput {
  segmentation: SegmentationResult;
  headUV: UVLayoutResult;
  bodyUV: UVLayoutResult;
  /** HEAD mesh with original UVs (for comparison/baking) */
  headOrigUVMesh: MeshData;
  /** BODY mesh with original UVs (for comparison/baking) */
  bodyOrigUVMesh: MeshData;
  /** HEAD mesh with unified independent HEAD UV (shared across 1024 and 2048) */
  headMesh: MeshData;
  /** BODY mesh with unified independent BODY UV (shared across 1024 and 2048) */
  bodyMesh: MeshData;
  /** Default/1024 HEAD texture (kept for backward compatibility) */
  headTexture: TextureBuffer;
  /** Default/1024 BODY texture (kept for backward compatibility) */
  bodyTexture: TextureBuffer;
  /** Textures keyed by supported resolution (1024, and 2048 if true HD master) */
  texturesByResolution: Partial<Record<SkinResolution, DualResolutionTextures>>;
  /** Skin resource manifest */
  skinManifest: SkinManifest;
  report: ConversionReport;
}

export function createDefaultBakeConfig(mesh?: MeshData): BakeConfig {
  return {
    outputSize: 1024,
    resolutionMode: 'auto',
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

  onProgress?.({ stage: 'Segmenting HEAD and BODY meshes...', percent: 10 });
  const segmentation = segmentHeadAndBody(inputMesh, config.neckCutY);

  // Unified UV layout (canonical 1024 reference margin) shared identically by 1024 and 2048
  onProgress?.({ stage: 'Generating unified HEAD UV layout (1024/2048)...', percent: 25 });
  const headUV = generateIndependentUVLayout(segmentation.headMesh, {
    textureSize: 1024,
    marginPx: config.islandMarginPx,
    allowRotation: config.allowIslandRotation,
  });

  onProgress?.({ stage: 'Generating unified BODY UV layout (1024/2048)...', percent: 40 });
  const bodyUV = generateIndependentUVLayout(segmentation.bodyMesh, {
    textureSize: 1024,
    marginPx: config.islandMarginPx,
    allowRotation: config.allowIslandRotation,
  });

  const headMesh = applyUVLayoutToMesh(segmentation.headMesh, headUV);
  const bodyMesh = applyUVLayoutToMesh(segmentation.bodyMesh, bodyUV);
  const sourceBVH = meta.useBVH ? new TriangleBVH(inputMesh) : undefined;

  // Detect whether sourceTexture is a true HD master (>= 1536px) or 1024-only
  const isTrueHDMaster = Math.max(sourceTexture.width, sourceTexture.height) >= 1536;
  const texturesByResolution: Partial<Record<SkinResolution, DualResolutionTextures>> = {};
  const supportedResolutions: SkinResolution[] = [];

  let head1024: TextureBuffer;
  let body1024: TextureBuffer;
  let headStats1024;
  let bodyStats1024;
  let seamContinuity;

  if (isTrueHDMaster) {
    onProgress?.({ stage: 'Baking 2048×2048 HD HEAD.png master...', percent: 55 });
    const headBake2048 = bakePartTexture(headMesh, segmentation.headMesh, sourceTexture, {
      size: 2048,
      edgePaddingPx: config.edgePaddingPx * 2,
      supersample: config.supersample,
      sourceBVH,
      sourceMeshForBVH: meta.useBVH ? inputMesh : undefined,
    });

    onProgress?.({ stage: 'Baking 2048×2048 HD BODY.png master...', percent: 75 });
    const bodyBake2048 = bakePartTexture(bodyMesh, segmentation.bodyMesh, sourceTexture, {
      size: 2048,
      edgePaddingPx: config.edgePaddingPx * 2,
      supersample: config.supersample,
      sourceBVH,
      sourceMeshForBVH: meta.useBVH ? inputMesh : undefined,
    });

    onProgress?.({ stage: 'Harmonizing head-neck seam & generating 1024×1024...', percent: 90 });
    seamContinuity = harmonizeNeckSeam(
      headMesh,
      bodyMesh,
      headBake2048.texture,
      bodyBake2048.texture,
      segmentation.seamPairs,
      config.seamBlendStrength
    );

    head1024 = downsampleTexture2x(headBake2048.texture);
    body1024 = downsampleTexture2x(bodyBake2048.texture);
    headStats1024 = computeTextureStats(head1024);
    bodyStats1024 = computeTextureStats(body1024);

    texturesByResolution[2048] = {
      head: headBake2048.texture,
      body: bodyBake2048.texture,
    };
    texturesByResolution[1024] = {
      head: head1024,
      body: body1024,
    };
    supportedResolutions.push(1024, 2048);
  } else {
    // Source is < 1536px: bake 1024x1024 only, never upscale to fake 2048
    onProgress?.({ stage: 'Baking 1024×1024 HEAD.png...', percent: 60 });
    const headBake1024 = bakePartTexture(headMesh, segmentation.headMesh, sourceTexture, {
      size: 1024,
      edgePaddingPx: config.edgePaddingPx,
      supersample: config.supersample,
      sourceBVH,
      sourceMeshForBVH: meta.useBVH ? inputMesh : undefined,
    });

    onProgress?.({ stage: 'Baking 1024×1024 BODY.png...', percent: 80 });
    const bodyBake1024 = bakePartTexture(bodyMesh, segmentation.bodyMesh, sourceTexture, {
      size: 1024,
      edgePaddingPx: config.edgePaddingPx,
      supersample: config.supersample,
      sourceBVH,
      sourceMeshForBVH: meta.useBVH ? inputMesh : undefined,
    });

    onProgress?.({ stage: 'Harmonizing head-neck seam continuity...', percent: 92 });
    seamContinuity = harmonizeNeckSeam(
      headMesh,
      bodyMesh,
      headBake1024.texture,
      bodyBake1024.texture,
      segmentation.seamPairs,
      config.seamBlendStrength
    );

    head1024 = headBake1024.texture;
    body1024 = bodyBake1024.texture;
    headStats1024 = headBake1024.stats;
    bodyStats1024 = bodyBake1024.stats;

    texturesByResolution[1024] = {
      head: head1024,
      body: body1024,
    };
    supportedResolutions.push(1024);
  }

  const skinManifest: SkinManifest = {
    skinName: meta.skinName,
    uvVersion: 'makehuman-dual-uv-v1',
    supportedResolutions,
    masterSource: {
      name: meta.skinName,
      width: sourceTexture.width,
      height: sourceTexture.height,
      isTrueHDMaster,
    },
    textures: {},
  };

  for (const res of supportedResolutions) {
    skinManifest.textures[res] = {
      resolution: res,
      headFile: `${res}/HEAD.png`,
      bodyFile: `${res}/BODY.png`,
      width: res,
      height: res,
      format: 'PNG-RGBA8',
    };
  }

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
    headTexture: headStats1024,
    bodyTexture: bodyStats1024,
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
    headTexture: head1024,
    bodyTexture: body1024,
    texturesByResolution,
    skinManifest,
    report,
  };
}
