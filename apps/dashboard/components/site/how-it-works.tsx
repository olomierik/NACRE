import { Scene } from '@/components/site/scene';

const d = (seconds: number) => ({ '--d': `${String(seconds)}s` }) as React.CSSProperties;

const CARD = { fill: '#101a1e', stroke: '#5fdcec', strokeOpacity: 0.35 } as const;

function Tick({ x, y, at }: { x: number; y: number; at: number }) {
  return (
    <g className="pop" style={d(at)}>
      <circle cx={x} cy={y} r="8" fill="#58e6b4" />
      <path
        d={`M${String(x - 3.5)} ${String(y)}l2.6 2.8 4.6-5.4`}
        stroke="#05090b"
        strokeWidth="1.8"
      />
    </g>
  );
}

/** A seller writes a skill and publishes it. */
function Publish() {
  return (
    <>
      <rect x="62" y="24" width="156" height="152" rx="12" {...CARD} />
      <rect x="80" y="44" width="28" height="28" rx="8" fill="#5fdcec" fillOpacity="0.18" />
      <path
        d="M94 51l2.6 5.4L102 59l-5.400 2.600L94 67l-2.600-5.400L86 59l5.400-2.600Z"
        fill="#5fdcec"
      />
      <rect
        x="118"
        y="48"
        width="74"
        height="7"
        rx="3.5"
        fill="#eef4f4"
        className="write"
        style={d(0.2)}
      />
      <rect
        x="118"
        y="62"
        width="46"
        height="5"
        rx="2.5"
        fill="#93a5aa"
        className="write"
        style={d(0.6)}
      />
      {[88, 101, 114, 127].map((y, i) => (
        <rect
          key={y}
          x="80"
          y={y}
          width={[120, 104, 114, 68][i]}
          height="5"
          rx="2.5"
          fill="#5fdcec"
          fillOpacity="0.45"
          className="write"
          style={d(1 + i * 0.4)}
        />
      ))}
      <g className="pop" style={d(3)}>
        <rect x="80" y="146" width="64" height="20" rx="10" fill="#f4f9f9" />
        <text x="112" y="159.500" textAnchor="middle" fontSize="10.500" fill="#05090b">
          Publish
        </text>
      </g>
    </>
  );
}

/** We run its tests, hidden ones too. */
function Check() {
  return (
    <>
      <rect x="46" y="24" width="188" height="152" rx="12" {...CARD} />
      {['Finds the total', 'Returns valid JSON', 'Hidden test', 'Hidden test'].map((t, i) => (
        <g key={i}>
          <rect x="60" y={38 + i * 32} width="160" height="26" rx="7" fill="#05090b" />
          <text x="72" y={55 + i * 32} fontSize="11" fill={i > 1 ? '#74878d' : '#eef4f4'}>
            {t}
          </text>
          <Tick x={206} y={51 + i * 32} at={0.9 + i * 0.95} />
        </g>
      ))}
      <g className="scan">
        <rect x="46" y="34" width="188" height="2" fill="#5fdcec" />
        <rect x="46" y="18" width="188" height="16" fill="url(#beam)" />
      </g>
      <defs>
        <linearGradient id="beam" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#5fdcec" stopOpacity="0" />
          <stop offset="1" stopColor="#5fdcec" stopOpacity="0.3" />
        </linearGradient>
      </defs>
    </>
  );
}

/** Claude finds the skill and uses it. */
function Use() {
  return (
    <>
      <g className="pop" style={d(0.2)}>
        <rect x="96" y="22" width="150" height="28" rx="14" fill="#f4f9f9" />
        <text x="171" y="40" textAnchor="middle" fontSize="11" fill="#05090b">
          Pull the totals from this bill
        </text>
      </g>
      <g className="pop" style={d(1.3)}>
        <rect x="34" y="62" width="168" height="28" rx="9" {...CARD} />
        <circle cx="50" cy="76" r="4" fill="#5fdcec" />
        <text x="62" y="80" fontSize="11" fill="#eef4f4" fontFamily="var(--font-mono)">
          invoice-to-json
        </text>
        <Tick x={188} y={76} at={2.6} />
      </g>
      <g className="pop" style={d(3)}>
        <rect x="34" y="102" width="196" height="76" rx="12" {...CARD} />
        {[
          ['vendor', '"Lumen Ltd"'],
          ['total', '"1,240.00"'],
          ['due', '"2027-01-15"'],
        ].map(([k, v], i) => (
          <text key={k} x="50" y={124 + i * 18} fontSize="11" fontFamily="var(--font-mono)">
            <tspan fill="#5fdcec">{k}: </tspan>
            <tspan fill="#eef4f4">{v}</tspan>
          </text>
        ))}
      </g>
    </>
  );
}

/** The price is split between seller and platform. */
function Split() {
  return (
    <>
      <g className="coin">
        <circle cx="140" cy="46" r="20" fill="#ffc27a" />
        <text x="140" y="50" textAnchor="middle" fontSize="12" fill="#05090b">
          $0.20
        </text>
      </g>
      <rect x="34" y="92" width="212" height="26" rx="8" fill="#101a1e" />
      <rect x="34" y="92" width="178" height="26" rx="8" fill="#5fdcec" className="fill-85" />
      <rect x="215" y="92" width="31" height="26" rx="8" fill="#ffc27a" className="fill-85" />
      <g className="pop" style={d(2)}>
        <text x="34" y="142" fontSize="12" fill="#eef4f4">
          Seller 85%
        </text>
        <text x="34" y="159" fontSize="11" fill="#93a5aa">
          $0.17
        </text>
        <text x="246" y="142" textAnchor="end" fontSize="12" fill="#eef4f4">
          Privex 15%
        </text>
        <text x="246" y="159" textAnchor="end" fontSize="11" fill="#93a5aa">
          $0.03
        </text>
      </g>
    </>
  );
}

const STEPS = [
  {
    art: Publish,
    title: 'A seller publishes a skill',
    text: 'Written steps for an AI, or the seller’s own server. They set the price.',
  },
  {
    art: Check,
    title: 'We test it ourselves',
    text: 'Every test runs on our side, with hidden ones the seller cannot tune for.',
  },
  {
    art: Use,
    title: 'Claude uses it for you',
    text: 'Ask in plain words. Claude finds the skill and stays inside your limits.',
  },
  {
    art: Split,
    title: 'The seller gets paid',
    text: '85% of each paid use goes to the seller. A failed run costs you nothing.',
  },
];

export function HowItWorks() {
  return (
    <Scene>
      <ol className="grid gap-x-5 gap-y-12 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map((s) => (
          <li key={s.title}>
            <div className="panel overflow-hidden bg-[linear-gradient(rgba(95,220,236,0.05)_1px,transparent_1px),linear-gradient(90deg,rgba(95,220,236,0.05)_1px,transparent_1px)] bg-[size:20px_20px]">
              <svg viewBox="0 0 280 200" fill="none" className="how w-full" aria-hidden>
                <s.art />
              </svg>
            </div>
            <h3 className="mt-5 text-lg font-medium">{s.title}</h3>
            <p className="mt-1.5 text-[15px] leading-relaxed text-[var(--l-dim)]">{s.text}</p>
          </li>
        ))}
      </ol>
    </Scene>
  );
}
