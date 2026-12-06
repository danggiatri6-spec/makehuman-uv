import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MeshData, SeamVertexPair, TextureBuffer } from '../../core/types';

export type ViewMode = 'reassembled' | 'head' | 'body' | 'original';
export type DisplayMode = 'textured' | 'wireframe' | 'normals' | 'seam';
export type CameraPreset = 'front' | 'back' | 'left' | 'right' | 'face' | 'neck' | 'hands' | 'feet';

export interface WebGLCapability {
  maxTextureSize: number;
  gpuRenderer: string;
}

interface Viewport3DProps {
  originalMesh: MeshData | null;
  originalTexture: TextureBuffer | null;
  headMesh: MeshData | null;
  bodyMesh: MeshData | null;
  headTexture: TextureBuffer | null;
  bodyTexture: TextureBuffer | null;
  seamPairs: SeamVertexPair[];
  neckCutY: number;
  viewMode: ViewMode;
  displayMode: DisplayMode;
  cameraPresetTrigger: { preset: CameraPreset; seq: number } | null;
  onWebGLCapability?: (cap: WebGLCapability) => void;
}

function meshDataToGeometry(mesh: MeshData): THREE.BufferGeometry {
  const triCount = mesh.triangleCount;
  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const uvs = new Float32Array(triCount * 6);

  for (let t = 0; t < triCount; t++) {
    for (let c = 0; c < 3; c++) {
      const vi = mesh.triVerts[t * 3 + c];
      const uvi = mesh.triUvs[t * 3 + c];
      const dstV = (t * 3 + c) * 3;
      const dstUV = (t * 3 + c) * 2;

      positions[dstV] = mesh.positions[vi * 3];
      positions[dstV + 1] = mesh.positions[vi * 3 + 1];
      positions[dstV + 2] = mesh.positions[vi * 3 + 2];

      normals[dstV] = mesh.normals[vi * 3];
      normals[dstV + 1] = mesh.normals[vi * 3 + 1];
      normals[dstV + 2] = mesh.normals[vi * 3 + 2];

      uvs[dstUV] = mesh.uvs[uvi * 2];
      uvs[dstUV + 1] = mesh.uvs[uvi * 2 + 1];
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geom;
}

function textureBufferToThree(tex: TextureBuffer): THREE.DataTexture {
  const dataTex = new THREE.DataTexture(
    new Uint8Array(tex.data),
    tex.width,
    tex.height,
    THREE.RGBAFormat
  );
  dataTex.flipY = true;
  dataTex.colorSpace = THREE.SRGBColorSpace;
  dataTex.magFilter = THREE.LinearFilter;
  dataTex.minFilter = THREE.LinearMipmapLinearFilter;
  dataTex.generateMipmaps = true;
  dataTex.needsUpdate = true;
  return dataTex;
}

function swapMaterialTexture(
  meshObj: THREE.Mesh | null,
  tex: TextureBuffer | null
): void {
  if (!meshObj) return;
  const mat = meshObj.material;
  if (!(mat instanceof THREE.MeshStandardMaterial)) return;
  const oldMap = mat.map;
  const newMap = tex ? textureBufferToThree(tex) : null;
  mat.map = newMap;
  mat.color.setHex(newMap ? 0xffffff : 0xd4a58a);
  mat.needsUpdate = true;
  if (oldMap) {
    oldMap.dispose();
  }
}

export const Viewport3D: React.FC<Viewport3DProps> = ({
  originalMesh,
  originalTexture,
  headMesh,
  bodyMesh,
  headTexture,
  bodyTexture,
  seamPairs,
  neckCutY,
  viewMode,
  displayMode,
  cameraPresetTrigger,
  onWebGLCapability,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelGroupRef = useRef<THREE.Group | null>(null);

  const partRefs = useRef<{
    orig: THREE.Mesh | null;
    head: THREE.Mesh | null;
    body: THREE.Mesh | null;
  }>({ orig: null, head: null, body: null });

  const latestTexturesRef = useRef<{
    orig: TextureBuffer | null;
    head: TextureBuffer | null;
    body: TextureBuffer | null;
  }>({ orig: null, head: null, body: null });

  latestTexturesRef.current = {
    orig: originalTexture,
    head: headTexture,
    body: bodyTexture,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070b14);

    const camera = new THREE.PerspectiveCamera(
      40,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.05,
      500
    );
    camera.position.set(0, 1.0, 22);

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    // Probe WebGL capabilities for automatic 1024/2048 adaptation
    const gl = renderer.getContext();
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const gpuRenderer = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || 'WebGL GPU')
      : 'WebGL GPU';
    onWebGLCapability?.({ maxTextureSize, gpuRenderer });

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0, 0);

    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 1.15);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(8, 16, 14);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xcbd5e1, 0.6);
    fillLight.position.set(-12, 8, 8);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
    rimLight.position.set(0, 10, -14);
    scene.add(rimLight);

    const grid = new THREE.GridHelper(30, 30, 0x334155, 0x1e293b);
    grid.position.y = -8.5;
    scene.add(grid);

    const modelGroup = new THREE.Group();
    scene.add(modelGroup);

    sceneRef.current = scene;
    cameraRef.current = camera;
    controlsRef.current = controls;
    modelGroupRef.current = modelGroup;

    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Geometry & Material lifecycle (does NOT re-run when only texture resolution switches!)
  useEffect(() => {
    const group = modelGroupRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.Line) {
        child.geometry.dispose();
        const mat = child.material;
        if (Array.isArray(mat)) {
          mat.forEach((m) => {
            if (m instanceof THREE.MeshStandardMaterial && m.map) m.map.dispose();
            m.dispose();
          });
        } else if (mat) {
          if (mat instanceof THREE.MeshStandardMaterial && mat.map) mat.map.dispose();
          mat.dispose();
        }
      }
    }

    partRefs.current = { orig: null, head: null, body: null };

    const createMaterial = (tex: TextureBuffer | null, tint = 0xffffff): THREE.Material => {
      if (displayMode === 'normals') {
        return new THREE.MeshNormalMaterial();
      }
      if (displayMode === 'wireframe') {
        return new THREE.MeshBasicMaterial({ color: tint, wireframe: true });
      }
      const map = tex ? textureBufferToThree(tex) : null;
      return new THREE.MeshStandardMaterial({
        map,
        color: map ? 0xffffff : 0xd4a58a,
        roughness: 0.65,
        metalness: 0.02,
      });
    };

    const addPart = (
      mesh: MeshData | null,
      tex: TextureBuffer | null,
      tint: number
    ): THREE.Mesh | null => {
      if (!mesh) return null;
      const geom = meshDataToGeometry(mesh);
      const mat = createMaterial(tex, tint);
      const m = new THREE.Mesh(geom, mat);
      group.add(m);
      return m;
    };

    const tex = latestTexturesRef.current;
    if (viewMode === 'original') {
      partRefs.current.orig = addPart(originalMesh, tex.orig, 0x38bdf8);
    } else if (viewMode === 'head') {
      partRefs.current.head = addPart(headMesh, tex.head, 0x38bdf8);
    } else if (viewMode === 'body') {
      partRefs.current.body = addPart(bodyMesh, tex.body, 0x34d399);
    } else {
      partRefs.current.head = addPart(headMesh, tex.head, 0x38bdf8);
      partRefs.current.body = addPart(bodyMesh, tex.body, 0x34d399);
    }

    if (displayMode === 'seam' && seamPairs.length > 0) {
      const pts = new Float32Array(seamPairs.length * 3);
      for (let i = 0; i < seamPairs.length; i++) {
        pts[i * 3] = seamPairs[i].position.x;
        pts[i * 3 + 1] = seamPairs[i].position.y;
        pts[i * 3 + 2] = seamPairs[i].position.z;
      }
      const pGeom = new THREE.BufferGeometry();
      pGeom.setAttribute('position', new THREE.BufferAttribute(pts, 3));
      const pMat = new THREE.PointsMaterial({ color: 0x22d3ee, size: 0.14 });
      group.add(new THREE.Points(pGeom, pMat));
    }

    if (displayMode === 'seam') {
      const ringPts: number[] = [];
      const r = 2.0;
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        ringPts.push(Math.cos(a) * r, neckCutY, Math.sin(a) * r);
      }
      const rGeom = new THREE.BufferGeometry();
      rGeom.setAttribute('position', new THREE.Float32BufferAttribute(ringPts, 3));
      const rMat = new THREE.LineBasicMaterial({ color: 0xf59e0b });
      group.add(new THREE.Line(rGeom, rMat));
    }
  }, [originalMesh, headMesh, bodyMesh, seamPairs, neckCutY, viewMode, displayMode]);

  // Zero-flicker dynamic texture swap (only replaces DataTexture & disposes old VRAM texture)
  useEffect(() => {
    if (displayMode === 'normals' || displayMode === 'wireframe') return;
    swapMaterialTexture(partRefs.current.orig, originalTexture);
    swapMaterialTexture(partRefs.current.head, headTexture);
    swapMaterialTexture(partRefs.current.body, bodyTexture);
  }, [originalTexture, headTexture, bodyTexture, displayMode]);

  useEffect(() => {
    if (!cameraPresetTrigger || !cameraRef.current || !controlsRef.current) return;
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    const refMesh = originalMesh || headMesh || bodyMesh;
    if (!refMesh) return;

    const minY = refMesh.bounds.min.y;
    const maxY = refMesh.bounds.max.y;
    const h = Math.max(1, maxY - minY);
    const midY = (minY + maxY) * 0.5;

    switch (cameraPresetTrigger.preset) {
      case 'front':
        ctrl.target.set(0, midY, 0);
        cam.position.set(0, midY + h * 0.05, h * 1.45);
        break;
      case 'back':
        ctrl.target.set(0, midY, 0);
        cam.position.set(0, midY + h * 0.05, -h * 1.45);
        break;
      case 'left':
        ctrl.target.set(0, midY, 0);
        cam.position.set(h * 1.45, midY + h * 0.05, 0);
        break;
      case 'right':
        ctrl.target.set(0, midY, 0);
        cam.position.set(-h * 1.45, midY + h * 0.05, 0);
        break;
      case 'face': {
        const faceY = minY + h * 0.91;
        ctrl.target.set(0, faceY, 0.3);
        cam.position.set(0, faceY, h * 0.28);
        break;
      }
      case 'neck': {
        ctrl.target.set(0, neckCutY, 0.1);
        cam.position.set(h * 0.15, neckCutY + h * 0.02, h * 0.25);
        break;
      }
      case 'hands': {
        const handY = minY + h * 0.45;
        ctrl.target.set(h * 0.22, handY, 0);
        cam.position.set(h * 0.32, handY + h * 0.05, h * 0.32);
        break;
      }
      case 'feet': {
        const footY = minY + h * 0.05;
        ctrl.target.set(0, footY, 0.3);
        cam.position.set(h * 0.12, footY + h * 0.1, h * 0.35);
        break;
      }
    }
    ctrl.update();
  }, [cameraPresetTrigger, originalMesh, headMesh, bodyMesh, neckCutY]);

  return <div ref={containerRef} style={{ width: '100%', height: '100%' }} />;
};
