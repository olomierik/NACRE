import { splitForComparison } from '@/lib/wallet/guards';
import { cn } from '@/lib/utils';

/**
 * A full address in monospace. With `compare`, the middle characters are highlighted so a
 * swapped or look-alike address stands out (mistake-proofing rule 4).
 */
export function AddressText({
  address,
  compare = false,
  className,
}: {
  address: string;
  compare?: boolean;
  className?: string;
}) {
  const [start, middle, end] = splitForComparison(address);
  return (
    <span translate="no" className={cn('font-mono text-sm break-all', className)}>
      {compare ? (
        <>
          <span className="text-muted-foreground">{start}</span>
          <mark className="rounded-sm bg-amber-400/15 px-0.5 text-amber-100">{middle}</mark>
          <span className="text-muted-foreground">{end}</span>
        </>
      ) : (
        address
      )}
    </span>
  );
}
