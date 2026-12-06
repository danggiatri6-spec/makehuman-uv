import React, { useEffect, useRef } from 'react';
import { ConversionReport, MeshData, TextureBuffer, UVLayoutResult } from '../../core/types';

export type InspectorTab = 'head_tex' | 'body_tex' | 'head_uv' | 'body_uv' | 'orig_uv' | 'report';

interface UVTexturePanelProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  originalMesh: MeshData | null;
  headMesh: MeshData | null;
  bodyMesh: MeshData | null;
  headUV: UVLayoutResult | null;
  bodyUV: UVLayoutResult | null;
  headTexture: TextureBuffer | null;
  bodyTexture: TextureBuffer | null;
  report: ConversionReport | null;
}

function drawCheckerboard(ctx: CanvasRenderingContext2D, size: number) {
  const cell = 16;
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const dark = ((x / cell + y / cell) & 1) === 0;
      ctx.fillStyle = dark ? '#111827' : '#1f2937';
      ctx.fillRect(x, y, cell, cell);
    }
  }
}

function drawUVWireframe(
  ctx: CanvasRenderingContext2D,
  mesh: MeshData,
  layout: UVLayoutResult | null,
  strokeColor: string,
  size: number
) {
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, size, size);

  // Subtle grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 8; i++) {
    const p = (i / 8) * size;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Island bounding boxes
  if (layout) {
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
    ctx.lineWidth = 1;
    for (const isl of layout.islands) {
      const x = isl.packedMinU * size;
      const y = (1 - isl.packedMaxV) * size;
      const w = (isl.packedMaxU - isl.packedMinU) * size;
      const h = (isl.packedMaxV - isl.packedMinV) * size;
      ctx.strokeRect(x, y, w, h);
    }
  }

  // UV triangles
  ctx.strokeStyle = strokeColor;
  ctx.fillStyle = strokeColor === '#38bdf8' ? 'rgba(56, 189, 248, 0.12)' : 'rgba(52, 211, 153, 0.12)';
  ctx.lineWidth = 0.65;

  const uvs = mesh.uvs;
  const triUvs = mesh.triUvs;
  for (let t = 0; t < mesh.triangleCount; t++) {
    const i0 = triUvs[t * 3];
    const i1 = triUvs[t * 3 + 1];
    const i2 = triUvs[t * 3 + 2];

    ctx.beginPath();
    ctx.moveTo(uvs[i0 * 2] * size, (1 - uvs[i0 * 2 + 1]) * size);
    ctx.lineTo(uvs[i1 * 2] * size, (1 - uvs[i1 * 2 + 1]) * size);
    ctx.lineTo(uvs[i2 * 2] * size, (1 - uvs[i2 * 2 + 1]) * size);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

export const UVTexturePanel: React.FC<UVTexturePanelProps> = ({
  activeTab,
  onTabChange,
  originalMesh,
  headMesh,
  bodyMesh,
  headUV,
  bodyUV,
  headTexture,
  bodyTexture,
  report,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || activeTab === 'report') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = 512;
    canvas.width = size;
    canvas.height = size;
    ctx.clearRect(0, 0, size, size);

    if (activeTab === 'head_tex' || activeTab === 'body_tex') {
      drawCheckerboard(ctx, size);
      const tex = activeTab === 'head_tex' ? headTexture : bodyTexture;
      if (tex) {
        const off = document.createElement('canvas');
        off.width = tex.width;
        off.height = tex.height;
        const octx = off.getContext('2d');
        if (octx) {
          const img = new ImageData(new Uint8ClampedArray(tex.data), tex.width, tex.height);
          octx.putImageData(img, 0, 0);
          ctx.drawImage(off, 0, 0, size, size);
        }
      }
    } else if (activeTab === 'head_uv' && headMesh) {
      drawUVWireframe(ctx, headMesh, headUV, '#38bdf8', size);
    } else if (activeTab === 'body_uv' && bodyMesh) {
      drawUVWireframe(ctx, bodyMesh, bodyUV, '#34d399', size);
    } else if (activeTab === 'orig_uv' && originalMesh) {
      drawUVWireframe(ctx, originalMesh, null, '#a78bfa', size);
    }
  }, [activeTab, originalMesh, headMesh, bodyMesh, headUV, bodyUV, headTexture, bodyTexture]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="tabs">
        {(
          [
            ['head_tex', 'HEAD.png'],
            ['body_tex', 'BODY.png'],
            ['head_uv', 'HEAD UV'],
            ['body_uv', 'BODY UV'],
            ['orig_uv', 'Original UV'],
            ['report', 'Report'],
          ] as Array<[InspectorTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            className={`btn btn-sm ${activeTab === id ? 'active' : ''}`}
            onClick={() => onTabChange(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab !== 'report' ? (
        <div className="preview-canvas-box">
          <canvas ref={canvasRef} />
        </div>
      ) : (
        <div className="card" style={{ maxHeight: 380, overflowY: 'auto', fontSize: 11 }}>
          {report ? (
            <pre style={{ margin: 0, whiteSpace: 'pre-wrap', color: '#cbd5e1' }}>
              {JSON.stringify(report, null, 2)}
            </pre>
          ) : (
            <div style={{ color: 'var(--muted)' }}>No conversion report yet.</div>
          )}
        </div>
      )}

      {report && (
        <div className="stats-grid">
          <div className="stat-box">
            <div className="stat-label">HEAD Triangles / Islands</div>
            <div className="stat-val">
              {report.segmentation.headTriangles.toLocaleString()} / {report.headUV.islandCount}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">BODY Triangles / Islands</div>
            <div className="stat-val">
              {report.segmentation.bodyTriangles.toLocaleString()} / {report.bodyUV.islandCount}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">HEAD UV Area / Box / Empty</div>
            <div className="stat-val">
              {(report.headUV.canvasCoverage * 100).toFixed(1)}% /{' '}
              {(report.headUV.packingEfficiency * 100).toFixed(1)}% /{' '}
              {(report.headUV.emptyRatio * 100).toFixed(1)}%
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">BODY UV Area / Box / Empty</div>
            <div className="stat-val">
              {(report.bodyUV.canvasCoverage * 100).toFixed(1)}% /{' '}
              {(report.bodyUV.packingEfficiency * 100).toFixed(1)}% /{' '}
              {(report.bodyUV.emptyRatio * 100).toFixed(1)}%
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Neck Seam Gap / Verts</div>
            <div className="stat-val">
              {report.segmentation.maxSeamGap.toFixed(5)} / {report.segmentation.seamVertexCount}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Seam Color Delta</div>
            <div className="stat-val">
              {report.seamContinuity.meanColorDeltaAfterBlend.toFixed(2)} (max{' '}
              {report.seamContinuity.maxColorDeltaAfterBlend.toFixed(1)})
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
