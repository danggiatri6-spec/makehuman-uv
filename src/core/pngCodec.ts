import { PNG } from 'pngjs';
import { TextureBuffer } from './types';

export function decodePNG(buffer: Buffer | Uint8Array): TextureBuffer {
  const png = PNG.sync.read(Buffer.from(buffer));
  return {
    width: png.width,
    height: png.height,
    data: new Uint8ClampedArray(png.data),
  };
}

export function encodePNG(texture: TextureBuffer): Buffer {
  const png = new PNG({
    width: texture.width,
    height: texture.height,
    colorType: 6, // RGBA
  });
  png.data = Buffer.from(texture.data);
  return PNG.sync.write(png);
}

/**
 * Bilinearly sample an RGBA TextureBuffer at normalized UV coordinates (u, v).
 * Note: OBJ/OpenGL UV has v=0 at bottom, v=1 at top; PNG has y=0 at top.
 */
export function sampleTextureBilinear(
  tex: TextureBuffer,
  u: number,
  v: number,
  wrapClamp = true
): [number, number, number, number] {
  let uu = u;
  let vv = v;
  if (wrapClamp) {
    uu = Math.max(0, Math.min(1, uu));
    vv = Math.max(0, Math.min(1, vv));
  } else {
    uu = uu - Math.floor(uu);
    vv = vv - Math.floor(vv);
  }

  const x = uu * (tex.width - 1);
  const y = (1 - vv) * (tex.height - 1);

  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(tex.width - 1, x0 + 1);
  const y1 = Math.min(tex.height - 1, y0 + 1);

  const fx = x - x0;
  const fy = y - y0;

  const idx00 = (y0 * tex.width + x0) * 4;
  const idx10 = (y0 * tex.width + x1) * 4;
  const idx01 = (y1 * tex.width + x0) * 4;
  const idx11 = (y1 * tex.width + x1) * 4;

  const d = tex.data;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  return [
    d[idx00] * w00 + d[idx10] * w10 + d[idx01] * w01 + d[idx11] * w11,
    d[idx00 + 1] * w00 + d[idx10 + 1] * w10 + d[idx01 + 1] * w01 + d[idx11 + 1] * w11,
    d[idx00 + 2] * w00 + d[idx10 + 2] * w10 + d[idx01 + 2] * w01 + d[idx11 + 2] * w11,
    d[idx00 + 3] * w00 + d[idx10 + 3] * w10 + d[idx01 + 3] * w01 + d[idx11 + 3] * w11,
  ];
}
