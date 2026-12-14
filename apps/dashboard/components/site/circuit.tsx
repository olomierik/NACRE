import { Scene } from '@/components/site/scene';

/** Circuit traces with light running along them, behind page headings. */
const TRACES = [
  'M0 70H210L262 122H470L520 172H760',
  'M80 0V52L150 122V236L196 282H420L470 232H760',
  'M760 60H610L560 110V210L500 270V360',
  'M0 200H90L150 260H300L360 320H610L650 280H760',
  'M330 0V60L390 120V180L440 230V360',
  'M760 120H690L640 170V250L590 300V360',
];
const PADS = [
  [262, 122],
  [470, 122],
  [196, 282],
  [420, 282],
  [560, 110],
  [500, 270],
  [300, 260],
  [610, 320],
  [390, 120],
  [640, 170],
] as const;

export function Circuit({ className = '' }: { className?: string }) {
  return (
    <Scene className={`pointer-events-none absolute ${className}`}>
      <svg
        viewBox="0 0 760 360"
        className="size-full [mask-image:radial-gradient(75%_85%_at_72%_35%,black,transparent)]"
        preserveAspectRatio="xMaxYMin slice"
        fill="none"
        aria-hidden
      >
        {TRACES.map((d) => (
          <path key={d} d={d} stroke="#5fdcec" strokeOpacity="0.2" />
        ))}
        {PADS.map(([x, y]) => (
          <circle
            key={`${String(x)}-${String(y)}`}
            cx={x}
            cy={y}
            r="3.5"
            fill="#05090b"
            stroke="#5fdcec"
            strokeOpacity="0.5"
          />
        ))}
        {TRACES.map((d, i) => (
          <g
            key={d}
            className="spark"
            style={
              {
                offsetPath: `path('${d}')`,
                '--t': `${String(6 + i)}s`,
                '--d': `${String(i * 1.3)}s`,
              } as React.CSSProperties
            }
          >
            <rect x="-26" y="-1" width="28" height="2" rx="1" fill="#5fdcec" fillOpacity="0.55" />
            <circle r="2.6" fill={i % 3 === 2 ? '#ffc27a' : '#d8fbff'} />
          </g>
        ))}
      </svg>
    </Scene>
  );
}
