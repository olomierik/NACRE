import Image from 'next/image';

/** A market or chain logo, served through the Next.js image proxy; monogram if none. */
export function AssetIcon({
  src,
  symbol,
  size = 28,
  className = '',
}: {
  src: string | null;
  symbol: string;
  size?: number;
  className?: string;
}) {
  if (!src) {
    return (
      <span
        aria-hidden
        style={{ width: size, height: size }}
        className={`inline-flex shrink-0 items-center justify-center rounded-full bg-white/10 font-mono text-[10px] ${className}`}
      >
        {symbol.slice(0, 3)}
      </span>
    );
  }
  return (
    <Image
      src={src}
      alt={`${symbol} logo`}
      width={size}
      height={size}
      className={`shrink-0 rounded-full bg-white object-contain ${className}`}
    />
  );
}
