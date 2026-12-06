# MakeHuman UV Studio

Independent MakeHuman Dual-UV (HEAD & BODY 1024×1024) Mesh Segmentation and Texture Baking Desktop Application (Windows x64).

## Phase 1 Scope

- Imports MakeHuman `.obj` meshes and `.target` morphs (built-in CC0 Official Female, Official Male, and Base Neutral models included; no external MakeHuman or Blender installation required).
- Imports MakeHuman skin textures (`.png` / `.jpg`, with 6 built-in CC0 MakeHuman diffuse skins).
- Watertightly segments the human mesh into **HEAD** and **BODY** at an adjustable neck cut plane (`neckCutY`), clipping straddling triangles cleanly so shared boundary vertices have zero geometric gap (`0.00000`) and continuous normals.
- Generates two completely independent `[0, 1]²` UV systems (**HEAD UV** and **BODY UV**) with aspect-ratio-preserving uniform island scaling, optional 90° island rotation, configurable pixel margins, zero out-of-bounds UVs, and zero island overlaps.
- Performs 3D surface-to-texture baking (`1024×1024` RGBA PNG) with barycentric UV rasterization, bilinear texture sampling, 1×/2× supersampling, 8-neighbor UV edge dilation padding, and head-neck seam color harmonization.
- Real-time Three.js 3D preview (`HEAD + BODY`, `HEAD Only`, `BODY Only`, `Original`; `Textured`, `Wireframe`, `Normals`, `Seam Ring`; camera presets for `Front`, `Back`, `Left`, `Right`, `Face`, `Neck Seam`, `Hands`, `Feet`).
- Exports `HEAD.png` (1024×1024), `BODY.png` (1024×1024), `HEAD.obj`/`.mtl`, `BODY.obj`/`.mtl`, `REASSEMBLED.obj`/`.mtl`, `HEAD_uv.svg`/`.json`, `BODY_uv.svg`/`.json`, `config.json`, and `conversion_report.json`.

## Development & Build (Non-C: Drive)

All dependencies, caches, temp files, and build outputs are configured inside `K:\makehuman-uv`:

```powershell
npm install
npm test
npm run test:bake
npm run build
npm run pack:win
```

## Launch Windows x64 Portable Build

Run `release\win-unpacked\MakeHuman UV Studio.exe`.
