export interface Vec2 {
  u: number;
  v: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface BoundingBox {
  min: Vec3;
  max: Vec3;
}

export interface MeshData {
  name: string;
  /** Flat array [x0, y0, z0, x1, y1, z1, ...] */
  positions: Float32Array;
  /** Flat array [u0, v0, u1, v1, ...] */
  uvs: Float32Array;
  /** Flat per-vertex smooth normals [nx0, ny0, nz0, ...] */
  normals: Float32Array;
  /** Flat array of vertex indices, 3 per triangle */
  triVerts: Uint32Array;
  /** Flat array of UV indices, 3 per triangle */
  triUvs: Uint32Array;
  /** Group index per triangle */
  triGroupIds: Uint16Array;
  /** Group names indexed by triGroupIds */
  groupNames: string[];
  vertexCount: number;
  uvCount: number;
  triangleCount: number;
  bounds: BoundingBox;
  /** Optional map from original OBJ vertex index -> compacted vertex index */
  origToCompactedVertex?: Int32Array;
}

export interface UVIsland {
  id: number;
  triIndices: number[];
  origMinU: number;
  origMinV: number;
  origMaxU: number;
  origMaxV: number;
  packedMinU: number;
  packedMinV: number;
  packedMaxU: number;
  packedMaxV: number;
  rotated90: boolean;
  rotationDeg: 0 | 90 | 180 | 270;
  uvArea: number;
}

export interface UVLayoutResult {
  /** Packed UVs [u0, v0, ...] */
  uvs: Float32Array;
  /** Triangle UV indices [uv0, uv1, uv2, ...] */
  triUvs: Uint32Array;
  uvCount: number;
  islands: UVIsland[];
  /** Fraction of [0,1]^2 canvas covered by UV triangles */
  canvasCoverage: number;
  /** Fraction of [0,1]^2 canvas covered by island bounding boxes */
  packingEfficiency: number;
  /** Fraction of [0,1]^2 canvas left empty (1 - canvasCoverage) */
  emptyRatio: number;
  outOfBoundsCount: number;
  overlapTrianglePairs: number;
}

export interface SeamVertexPair {
  headVertexIndex: number;
  bodyVertexIndex: number;
  position: Vec3;
}

export interface SegmentationResult {
  /** Clean full body mesh (without helper geometry) */
  fullMesh: MeshData;
  headMesh: MeshData;
  bodyMesh: MeshData;
  neckCutY: number;
  /** Pairs of vertices on the cut boundary that share identical 3D positions */
  seamPairs: SeamVertexPair[];
  /** Original triangle index in fullMesh -> { part: 'head' | 'body', targetTriIndex: number } */
  headSourceTris: Int32Array;
  bodySourceTris: Int32Array;
  stats: {
    originalTotalTriangles: number;
    cleanBodyTriangles: number;
    headTriangles: number;
    bodyTriangles: number;
    seamVertexCount: number;
    maxSeamGap: number;
  };
}

export interface TextureBuffer {
  width: number;
  height: number;
  /** RGBA 8-bit per channel */
  data: Uint8ClampedArray;
}

export type SkinResolution = 1024 | 2048;
export type ResolutionMode = 'auto' | 'performance' | 'quality';

export interface DeviceCapabilityProfile {
  /** Free system RAM in MB */
  freeSystemMemoryMB: number;
  /** Total system RAM in MB */
  totalSystemMemoryMB: number;
  /** Estimated GPU VRAM in MB (from Electron GPUInfo or WebGL heuristic) */
  estimatedVramMB: number;
  /** WebGL MAX_TEXTURE_SIZE */
  maxTextureSize: number;
  /** GPU renderer string (informational only; not sole decision factor) */
  gpuRenderer: string;
  /** Active 3D scene triangle count */
  sceneTriangleCount: number;
  /** Recommended resolution under 'auto' mode */
  recommendedResolution: SkinResolution;
  /** Human-readable rationale for the auto decision */
  rationale: string;
}

export interface SkinResolutionEntry {
  resolution: SkinResolution;
  headFile: string;
  bodyFile: string;
  width: number;
  height: number;
  format: 'PNG-RGBA8';
}

export interface SkinManifest {
  skinName: string;
  uvVersion: string;
  supportedResolutions: SkinResolution[];
  masterSource: {
    name: string;
    width: number;
    height: number;
    isTrueHDMaster: boolean;
  };
  textures: Partial<Record<SkinResolution, SkinResolutionEntry>>;
}

export interface BakeConfig {
  outputSize: number; // Canonical UV reference size (1024)
  /** Preferred resolution mode: auto, performance (1024), quality (2048) */
  resolutionMode: ResolutionMode;
  /** World-space Y coordinate for the head/body neck split */
  neckCutY: number;
  /** Margin between packed UV islands in canonical 1024px units */
  islandMarginPx: number;
  /** Edge dilation padding in canonical 1024px units */
  edgePaddingPx: number;
  /** Supersampling factor (1 or 2) */
  supersample: 1 | 2;
  /** Seam color blending strength (0..1) */
  seamBlendStrength: number;
  /** Allow 90-degree rotation of UV islands for better packing */
  allowIslandRotation: boolean;
}

export interface TextureStats {
  width: number;
  height: number;
  coveredPixels: number;
  coverageRatio: number;
  nonBlankPixels: number;
  uniqueColorSampleCount: number;
  meanRGB: [number, number, number];
  isBlank: boolean;
  isMonochrome: boolean;
}

export interface ConversionReport {
  timestamp: string;
  modelName: string;
  skinName: string;
  config: BakeConfig;
  segmentation: SegmentationResult['stats'];
  headUV: {
    islandCount: number;
    canvasCoverage: number;
    packingEfficiency: number;
    emptyRatio: number;
    outOfBoundsCount: number;
    overlapTrianglePairs: number;
  };
  bodyUV: {
    islandCount: number;
    canvasCoverage: number;
    packingEfficiency: number;
    emptyRatio: number;
    outOfBoundsCount: number;
    overlapTrianglePairs: number;
  };
  headTexture: TextureStats;
  bodyTexture: TextureStats;
  seamContinuity: {
    sampledBoundaryPoints: number;
    meanColorDeltaBeforeBlend: number;
    meanColorDeltaAfterBlend: number;
    maxColorDeltaAfterBlend: number;
  };
  durationMs: number;
}
