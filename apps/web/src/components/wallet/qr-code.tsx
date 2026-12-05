import encodeQR from '@paulmillr/qr';
import { useMemo } from 'react';

/** QR code drawn as SVG paths (no canvas, no inline HTML), dark on light for scanners. */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { path, size } = useMemo(() => {
    const grid = encodeQR(value, 'raw', { ecc: 'medium', border: 2 });
    let d = '';
    grid.forEach((row, y) => {
      row.forEach((on, x) => {
        if (on) d += `M${String(x)} ${String(y)}h1v1h-1z`;
      });
    });
    return { path: d, size: grid.length };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      shapeRendering="crispEdges"
      className="size-52 rounded-lg bg-white"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}
