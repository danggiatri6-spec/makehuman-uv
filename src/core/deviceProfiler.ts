import { DeviceCapabilityProfile, ResolutionMode, SkinResolution } from './types';

export interface HardwareProbeInput {
  freeSystemMemoryMB: number;
  totalSystemMemoryMB: number;
  estimatedVramMB: number;
  maxTextureSize: number;
  gpuRenderer: string;
  sceneTriangleCount: number;
}

/**
 * Evaluate device capability using VRAM, available system memory, WebGL texture limits,
 * and current 3D scene polygon load (never relying on GPU model name alone).
 */
export function evaluateDeviceCapability(input: HardwareProbeInput): DeviceCapabilityProfile {
  const {
    freeSystemMemoryMB,
    totalSystemMemoryMB,
    estimatedVramMB,
    maxTextureSize,
    gpuRenderer,
    sceneTriangleCount,
  } = input;

  const reasons: string[] = [];
  let can2048 = true;

  if (maxTextureSize < 2048) {
    can2048 = false;
    reasons.push(`WebGL MAX_TEXTURE_SIZE (${maxTextureSize}) < 2048`);
  }

  if (estimatedVramMB > 0 && estimatedVramMB < 1536) {
    can2048 = false;
    reasons.push(`GPU VRAM (${estimatedVramMB} MB) < 1536 MB threshold`);
  }

  if (freeSystemMemoryMB < 1536) {
    can2048 = false;
    reasons.push(`Free RAM (${freeSystemMemoryMB} MB) < 1536 MB threshold`);
  }

  // High scene load heuristic: if > 250k triangles and VRAM < 3072 MB, favor 1024
  if (sceneTriangleCount > 250_000 && estimatedVramMB < 3072) {
    can2048 = false;
    reasons.push(`High 3D scene load (${sceneTriangleCount.toLocaleString()} tris) with ${estimatedVramMB} MB VRAM`);
  }

  const recommendedResolution: SkinResolution = can2048 ? 2048 : 1024;
  const rationale = can2048
    ? `2048 recommended: ${freeSystemMemoryMB} MB free RAM, ~${estimatedVramMB} MB VRAM, MAX_TEXTURE_SIZE=${maxTextureSize}, scene=${sceneTriangleCount.toLocaleString()} tris`
    : `1024 recommended: ${reasons.join('; ')}`;

  return {
    freeSystemMemoryMB,
    totalSystemMemoryMB,
    estimatedVramMB,
    maxTextureSize,
    gpuRenderer,
    sceneTriangleCount,
    recommendedResolution,
    rationale,
  };
}

/**
 * Resolve final active texture resolution from user mode, hardware profile,
 * and what resolutions the current skin actually supports.
 */
export function resolveEffectiveResolution(
  mode: ResolutionMode,
  profile: DeviceCapabilityProfile,
  supportedResolutions: SkinResolution[]
): SkinResolution {
  const has2048 = supportedResolutions.includes(2048);
  if (!has2048) return 1024;

  if (mode === 'performance') return 1024;
  if (mode === 'quality') return 2048;
  return profile.recommendedResolution;
}
