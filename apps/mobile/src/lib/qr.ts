import encodeQR from 'qr';

/** A QR code as one SVG path of unit squares on a size × size grid, with a quiet zone. */
export function qrPath(value: string): { path: string; size: number } {
  const grid = encodeQR(value, 'raw', { ecc: 'medium', border: 2 });
  let path = '';
  grid.forEach((row, y) => {
    row.forEach((on, x) => {
      if (on) path += `M${String(x)} ${String(y)}h1v1h-1z`;
    });
  });
  return { path, size: grid.length };
}
