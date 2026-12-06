import React, { useCallback, useEffect, useState } from 'react';
import { buildExportFiles } from '../core/exporter';
import { estimateDefaultNeckCutY } from '../core/meshSegmenter';
import { parseOBJ } from '../core/objParser';
import { createDefaultBakeConfig, PipelineOutput, runConversionPipeline } from '../core/pipeline';
import { applyMakeHumanTargets, parseMakeHumanTarget } from '../core/targetParser';
import { BakeConfig, MeshData, TextureBuffer } from '../core/types';
import { InspectorTab, UVTexturePanel } from './components/UVTexturePanel';
import { CameraPreset, DisplayMode, ViewMode, Viewport3D } from './components/Viewport3D';

interface LogEntry {
  time: string;
  level: 'info' | 'ok' | 'warn' | 'err';
  text: string;
}

async function decodeImageBase64ToTextureBuffer(
  base64: string,
  mime: string
): Promise<TextureBuffer> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Failed to get 2D context for image decode'));
        return;
      }
      ctx.drawImage(img, 0, 0);
      const imgData = ctx.getImageData(0, 0, img.width, img.height);
      resolve({
        width: img.width,
        height: img.height,
        data: new Uint8ClampedArray(imgData.data),
      });
    };
    img.onerror = () => reject(new Error('Failed to decode skin image'));
    img.src = `data:${mime};base64,${base64}`;
  });
}

async function encodeTextureBufferToPngBytes(tex: TextureBuffer): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = tex.width;
  canvas.height = tex.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to get 2D context for PNG encode');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(tex.data), tex.width, tex.height), 0, 0);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('Canvas toBlob PNG failed');
  return new Uint8Array(await blob.arrayBuffer());
}

export const App: React.FC = () => {
  const [models, setModels] = useState<Array<{ id: string; name: string; targetFile: string | null }>>([]);
  const [skins, setSkins] = useState<Array<{ id: string; name: string; fileName: string }>>([]);

  const [selectedModelId, setSelectedModelId] = useState<string>('female');
  const [selectedSkinId, setSelectedSkinId] = useState<string>('young_lightskinned_female_diffuse.png');

  const [modelName, setModelName] = useState<string>('MakeHuman Official Female');
  const [skinName, setSkinName] = useState<string>('young_lightskinned_female_diffuse.png');
  const [inputMesh, setInputMesh] = useState<MeshData | null>(null);
  const [sourceTexture, setSourceTexture] = useState<TextureBuffer | null>(null);

  const [config, setConfig] = useState<BakeConfig>(createDefaultBakeConfig());
  const [pipelineOut, setPipelineOut] = useState<PipelineOutput | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>('reassembled');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('textured');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('head_tex');
  const [camTrigger, setCamTrigger] = useState<{ preset: CameraPreset; seq: number } | null>(null);

  const [progress, setProgress] = useState<{ stage: string; percent: number }>({
    stage: 'Ready',
    percent: 0,
  });
  const [isBaking, setIsBaking] = useState<boolean>(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const addLog = useCallback((level: LogEntry['level'], text: string) => {
    const time = new Date().toLocaleTimeString('en-GB', { hour12: false });
    setLogs((prev) => [...prev.slice(-150), { time, level, text }]);
  }, []);

  const executeBake = useCallback(
    (mesh: MeshData, tex: TextureBuffer, cfg: BakeConfig, mName: string, sName: string) => {
      setIsBaking(true);
      setProgress({ stage: 'Starting conversion pipeline...', percent: 5 });
      addLog('info', `Baking ${mName} + ${sName} (neckCutY=${cfg.neckCutY.toFixed(3)})...`);

      setTimeout(() => {
        try {
          const out = runConversionPipeline(
            mesh,
            tex,
            cfg,
            { modelName: mName, skinName: sName },
            (p) => setProgress(p)
          );
          setPipelineOut(out);
          addLog(
            'ok',
            `Bake complete in ${out.report.durationMs}ms | HEAD: ${out.report.segmentation.headTriangles} tris, BODY: ${out.report.segmentation.bodyTriangles} tris | Seam gap=${out.report.segmentation.maxSeamGap.toFixed(5)}, color Δ=${out.report.seamContinuity.meanColorDeltaAfterBlend}`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          addLog('err', `Bake failed: ${msg}`);
          setProgress({ stage: `Error: ${msg}`, percent: 0 });
        } finally {
          setIsBaking(false);
        }
      }, 20);
    },
    [addLog]
  );

  const loadBuiltinModel = useCallback(
    async (modelId: string, autoSkinFile?: string) => {
      if (!window.mhApi) return;
      try {
        setSelectedModelId(modelId);
        addLog('info', `Loading built-in MakeHuman model: ${modelId}...`);
        const { baseObj, targetText } = await window.mhApi.loadBuiltinModel(modelId);
        let mesh = parseOBJ(baseObj, {
          name: `MakeHuman_${modelId}`,
          excludeMakeHumanHelpers: true,
        });
        if (targetText) {
          const deltas = parseMakeHumanTarget(targetText);
          mesh = applyMakeHumanTargets(mesh, [{ deltas }], `MakeHuman_${modelId}`);
        }
        const mLabel =
          modelId === 'female'
            ? 'MakeHuman Official Female'
            : modelId === 'male'
              ? 'MakeHuman Official Male'
              : 'MakeHuman Base Neutral';

        const defaultCut = Number(estimateDefaultNeckCutY(mesh).toFixed(4));
        const nextCfg = { ...config, neckCutY: defaultCut };
        setInputMesh(mesh);
        setModelName(mLabel);
        setConfig(nextCfg);
        addLog(
          'ok',
          `Loaded ${mLabel}: ${mesh.vertexCount} verts, ${mesh.triangleCount} tris, Y=[${mesh.bounds.min.y.toFixed(2)}, ${mesh.bounds.max.y.toFixed(2)}]`
        );

        let tex = sourceTexture;
        let sName = skinName;
        if (autoSkinFile) {
          const skinData = await window.mhApi.loadBuiltinSkin(autoSkinFile);
          tex = await decodeImageBase64ToTextureBuffer(skinData.base64, skinData.mime);
          sName = skinData.fileName;
          setSelectedSkinId(autoSkinFile);
          setSourceTexture(tex);
          setSkinName(sName);
          addLog('ok', `Loaded skin ${sName} (${tex.width}×${tex.height})`);
        }

        if (tex) {
          executeBake(mesh, tex, nextCfg, mLabel, sName);
        }
      } catch (err) {
        addLog('err', `Failed to load model: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [addLog, config, executeBake, skinName, sourceTexture]
  );

  const loadBuiltinSkin = useCallback(
    async (fileName: string) => {
      if (!window.mhApi) return;
      try {
        setSelectedSkinId(fileName);
        const skinData = await window.mhApi.loadBuiltinSkin(fileName);
        const tex = await decodeImageBase64ToTextureBuffer(skinData.base64, skinData.mime);
        setSourceTexture(tex);
        setSkinName(fileName);
        addLog('ok', `Loaded skin ${fileName} (${tex.width}×${tex.height})`);
        if (inputMesh) {
          executeBake(inputMesh, tex, config, modelName, fileName);
        }
      } catch (err) {
        addLog('err', `Failed to load skin: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [addLog, config, executeBake, inputMesh, modelName]
  );

  // Initial startup load
  useEffect(() => {
    if (!window.mhApi) {
      addLog('warn', 'Running outside Electron preload — use Electron window for full file I/O.');
      return;
    }
    window.mhApi.getBuiltinResources().then((res) => {
      setModels(res.models);
      setSkins(res.skins);
      const defaultSkin =
        res.skins.find((s) => s.fileName === 'young_lightskinned_female_diffuse.png')?.fileName ??
        res.skins[0]?.fileName;
      loadBuiltinModel('female', defaultSkin);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleImportObj = async () => {
    if (!window.mhApi) return;
    const res = await window.mhApi.openObjDialog();
    if (!res) return;
    const mesh = parseOBJ(res.content, { name: res.fileName, excludeMakeHumanHelpers: true });
    const nextCfg = { ...config, neckCutY: Number(estimateDefaultNeckCutY(mesh).toFixed(4)) };
    setSelectedModelId('custom');
    setInputMesh(mesh);
    setModelName(res.fileName);
    setConfig(nextCfg);
    addLog('ok', `Imported OBJ ${res.fileName}: ${mesh.vertexCount} verts, ${mesh.triangleCount} tris`);
    if (sourceTexture) {
      executeBake(mesh, sourceTexture, nextCfg, res.fileName, skinName);
    }
  };

  const handleImportTexture = async () => {
    if (!window.mhApi) return;
    const res = await window.mhApi.openTextureDialog();
    if (!res) return;
    const tex = await decodeImageBase64ToTextureBuffer(res.base64, res.mime);
    setSelectedSkinId('custom');
    setSourceTexture(tex);
    setSkinName(res.fileName);
    addLog('ok', `Imported texture ${res.fileName} (${tex.width}×${tex.height})`);
    if (inputMesh) {
      executeBake(inputMesh, tex, config, modelName, res.fileName);
    }
  };

  const handleExportAll = async () => {
    if (!window.mhApi || !pipelineOut) return;
    try {
      addLog('info', 'Preparing export bundle (HEAD.png, BODY.png, OBJs, UVs, Report)...');
      const headPng = await encodeTextureBufferToPngBytes(pipelineOut.headTexture);
      const bodyPng = await encodeTextureBufferToPngBytes(pipelineOut.bodyTexture);
      let firstPng = true;
      const bundle = buildExportFiles({
        headMesh: pipelineOut.headMesh,
        bodyMesh: pipelineOut.bodyMesh,
        headTexture: pipelineOut.headTexture,
        bodyTexture: pipelineOut.bodyTexture,
        headUV: pipelineOut.headUV,
        bodyUV: pipelineOut.bodyUV,
        report: pipelineOut.report,
        encodePng: () => {
          if (firstPng) {
            firstPng = false;
            return headPng;
          }
          return bodyPng;
        },
      });

      const payload = Object.entries(bundle).map(([name, val]) => ({
        name,
        data: typeof val === 'string' ? val : new Uint8Array(val),
        isBinary: typeof val !== 'string',
      }));

      const res = await window.mhApi.exportBundleDialog(payload);
      if (res) {
        addLog('ok', `Exported ${res.fileCount} files to ${res.outDir}`);
      }
    } catch (err) {
      addLog('err', `Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveProject = async () => {
    if (!window.mhApi) return;
    const proj = JSON.stringify(
      {
        version: 1,
        selectedModelId,
        selectedSkinId,
        modelName,
        skinName,
        config,
      },
      null,
      2
    );
    const saved = await window.mhApi.saveProjectDialog(proj);
    if (saved) addLog('ok', `Saved project to ${saved}`);
  };

  const handleLoadProject = async () => {
    if (!window.mhApi) return;
    const loaded = await window.mhApi.loadProjectDialog();
    if (!loaded) return;
    try {
      const parsed = JSON.parse(loaded.content);
      if (parsed.config) setConfig(parsed.config);
      if (parsed.selectedModelId && parsed.selectedModelId !== 'custom') {
        await loadBuiltinModel(parsed.selectedModelId, parsed.selectedSkinId);
      }
      addLog('ok', `Loaded project from ${loaded.filePath}`);
    } catch (err) {
      addLog('err', `Invalid project file: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const triggerCam = (preset: CameraPreset) => {
    setCamTrigger((prev) => ({ preset, seq: (prev?.seq ?? 0) + 1 }));
  };

  const minY = inputMesh ? inputMesh.bounds.min.y : -8;
  const maxY = inputMesh ? inputMesh.bounds.max.y : 8;
  const sliderMinY = Number((minY + (maxY - minY) * 0.72).toFixed(3));
  const sliderMaxY = Number((minY + (maxY - minY) * 0.92).toFixed(3));

  return (
    <div className="studio-shell">
      <header className="topbar">
        <div className="topbar-title">
          <span>MakeHuman UV Studio</span>
          <span className="badge">Dual-UV 1024×1024</span>
          <span className="badge green">HEAD + BODY</span>
        </div>
        <div className="topbar-actions">
          <button className="btn" onClick={handleLoadProject}>
            Load Project
          </button>
          <button className="btn" onClick={handleSaveProject}>
            Save Project
          </button>
          <button
            className="btn primary"
            disabled={!inputMesh || !sourceTexture || isBaking}
            onClick={() =>
              inputMesh && sourceTexture && executeBake(inputMesh, sourceTexture, config, modelName, skinName)
            }
          >
            {isBaking ? 'Baking...' : 'Re-Bake Textures'}
          </button>
          <button
            className="btn success"
            disabled={!pipelineOut || isBaking}
            onClick={handleExportAll}
          >
            Export All
          </button>
        </div>
      </header>

      <div className="workspace-grid">
        {/* Left: Resource Explorer */}
        <aside className="sidebar-left">
          <div>
            <div className="section-title">Built-in MakeHuman Models (CC0)</div>
            {models.map((m) => (
              <button
                key={m.id}
                className={`list-item ${selectedModelId === m.id ? 'selected' : ''}`}
                onClick={() => {
                  const pairedSkin =
                    m.id === 'male'
                      ? 'young_lightskinned_male_diffuse.png'
                      : m.id === 'female'
                        ? 'young_lightskinned_female_diffuse.png'
                        : undefined;
                  loadBuiltinModel(m.id, pairedSkin);
                }}
              >
                {m.name}
              </button>
            ))}
            <button className="btn" style={{ width: '100%', marginTop: 4 }} onClick={handleImportObj}>
              + Import Custom .OBJ
            </button>
          </div>

          <div>
            <div className="section-title">Built-in Skin Textures (CC0)</div>
            {skins.map((s) => (
              <button
                key={s.id}
                className={`list-item ${selectedSkinId === s.fileName ? 'selected' : ''}`}
                onClick={() => loadBuiltinSkin(s.fileName)}
              >
                {s.name}
              </button>
            ))}
            <button
              className="btn"
              style={{ width: '100%', marginTop: 4 }}
              onClick={handleImportTexture}
            >
              + Import Skin Texture
            </button>
          </div>

          <div className="card">
            <div className="section-title">Active Assets</div>
            <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.5 }}>
              <div>
                <strong>Model:</strong> {modelName}
              </div>
              <div>
                <strong>Skin:</strong> {skinName}
              </div>
              {inputMesh && (
                <div>
                  <strong>Mesh:</strong> {inputMesh.vertexCount.toLocaleString()}v /{' '}
                  {inputMesh.triangleCount.toLocaleString()}t
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* Center: 3D Preview */}
        <main className="viewport-center">
          <div className="viewport-toolbar">
            <span style={{ color: 'var(--muted)', fontSize: 11 }}>View:</span>
            {(
              [
                ['reassembled', 'HEAD + BODY'],
                ['head', 'HEAD Only'],
                ['body', 'BODY Only'],
                ['original', 'Original'],
              ] as Array<[ViewMode, string]>
            ).map(([m, label]) => (
              <button
                key={m}
                className={`btn btn-sm ${viewMode === m ? 'active' : ''}`}
                onClick={() => setViewMode(m)}
              >
                {label}
              </button>
            ))}

            <span style={{ color: 'var(--muted)', fontSize: 11, marginLeft: 8 }}>Shading:</span>
            {(
              [
                ['textured', 'Textured'],
                ['wireframe', 'Wireframe'],
                ['normals', 'Normals'],
                ['seam', 'Seam Ring'],
              ] as Array<[DisplayMode, string]>
            ).map(([d, label]) => (
              <button
                key={d}
                className={`btn btn-sm ${displayMode === d ? 'active' : ''}`}
                onClick={() => setDisplayMode(d)}
              >
                {label}
              </button>
            ))}

            <span style={{ color: 'var(--muted)', fontSize: 11, marginLeft: 8 }}>Cam:</span>
            {(
              [
                ['front', 'Front'],
                ['back', 'Back'],
                ['left', 'Left'],
                ['right', 'Right'],
                ['face', 'Face'],
                ['neck', 'Neck Seam'],
                ['hands', 'Hands'],
                ['feet', 'Feet'],
              ] as Array<[CameraPreset, string]>
            ).map(([p, label]) => (
              <button key={p} className="btn btn-sm" onClick={() => triggerCam(p)}>
                {label}
              </button>
            ))}
          </div>

          <div className="viewport-canvas-wrap">
            <Viewport3D
              originalMesh={inputMesh}
              originalTexture={sourceTexture}
              headMesh={pipelineOut?.headMesh ?? null}
              bodyMesh={pipelineOut?.bodyMesh ?? null}
              headTexture={pipelineOut?.headTexture ?? null}
              bodyTexture={pipelineOut?.bodyTexture ?? null}
              seamPairs={pipelineOut?.segmentation.seamPairs ?? []}
              neckCutY={config.neckCutY}
              viewMode={viewMode}
              displayMode={displayMode}
              cameraPresetTrigger={camTrigger}
            />
          </div>
        </main>

        {/* Right: UV & Texture Inspector + Controls */}
        <aside className="sidebar-right">
          <div className="card">
            <div className="section-title">Neck Split & Baking Parameters</div>
            <div className="control-row">
              <label>Neck Cut Y</label>
              <input
                type="range"
                min={sliderMinY}
                max={sliderMaxY}
                step={0.02}
                value={config.neckCutY}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, neckCutY: parseFloat(e.target.value) }))
                }
              />
              <input
                type="number"
                step={0.05}
                value={config.neckCutY}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, neckCutY: parseFloat(e.target.value) || 0 }))
                }
              />
            </div>

            <div className="control-row">
              <label>Island Margin (px)</label>
              <input
                type="number"
                min={2}
                max={32}
                value={config.islandMarginPx}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    islandMarginPx: Math.max(2, Math.min(32, parseInt(e.target.value, 10) || 8)),
                  }))
                }
              />
            </div>

            <div className="control-row">
              <label>Edge Padding (px)</label>
              <input
                type="number"
                min={0}
                max={48}
                value={config.edgePaddingPx}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    edgePaddingPx: Math.max(0, Math.min(48, parseInt(e.target.value, 10) || 16)),
                  }))
                }
              />
            </div>

            <div className="control-row">
              <label>Supersampling</label>
              <select
                value={config.supersample}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, supersample: Number(e.target.value) === 2 ? 2 : 1 }))
                }
              >
                <option value={1}>1× (Fast)</option>
                <option value={2}>2× (HQ)</option>
              </select>
            </div>

            <div className="control-row">
              <label>Seam Color Blend</label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={config.seamBlendStrength}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, seamBlendStrength: parseFloat(e.target.value) }))
                }
              />
              <span style={{ width: 38, textAlign: 'right' }}>
                {config.seamBlendStrength.toFixed(2)}
              </span>
            </div>

            <div className="control-row" style={{ marginBottom: 0 }}>
              <label>Allow 90° UV Rotation</label>
              <input
                type="checkbox"
                checked={config.allowIslandRotation}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, allowIslandRotation: e.target.checked }))
                }
              />
            </div>
          </div>

          <UVTexturePanel
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            originalMesh={inputMesh}
            headMesh={pipelineOut?.headMesh ?? null}
            bodyMesh={pipelineOut?.bodyMesh ?? null}
            headUV={pipelineOut?.headUV ?? null}
            bodyUV={pipelineOut?.bodyUV ?? null}
            headTexture={pipelineOut?.headTexture ?? null}
            bodyTexture={pipelineOut?.bodyTexture ?? null}
            report={pipelineOut?.report ?? null}
          />
        </aside>
      </div>

      <footer className="bottom-bar">
        <div className="progress-row">
          <span style={{ minWidth: 220, fontSize: 12 }}>{progress.stage}</span>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
          </div>
          <span style={{ minWidth: 38, textAlign: 'right', fontSize: 12 }}>{progress.percent}%</span>
        </div>
        <div className="log-list">
          {logs.map((l, idx) => (
            <div
              key={idx}
              style={{
                color:
                  l.level === 'err'
                    ? 'var(--danger)'
                    : l.level === 'ok'
                      ? 'var(--accent-2)'
                      : l.level === 'warn'
                        ? 'var(--warn)'
                        : '#94a3b8',
              }}
            >
              [{l.time}] {l.text}
            </div>
          ))}
        </div>
      </footer>
    </div>
  );
};
