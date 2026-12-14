import { Scene } from '@/components/site/scene';

/**
 * The opening picture: our keyhole P in glass over a lit grid (rendered for this site).
 * The lines below are the same edges and grid lines seen by the picture's camera, in its
 * 1920×1080 pixels, so light can run along them.
 */
const P_EDGE =
  'M1188 113L1233 108L1304 100L1377 92L1428 88L1453 88L1479 91L1504 97L1528 106L1551 117L1573 130L1594 146L1613 164L1630 185L1644 207L1657 231L1666 256L1673 282L1677 310L1679 337L1677 365L1673 392L1666 419L1656 445L1644 470L1629 493L1612 515L1593 535L1572 553L1550 568L1527 581L1502 592L1478 599L1452 605L1427 608L1376 607L1303 606L1296 612L1296 773L1289 797L1275 815L1254 825L1231 827L1209 825L1186 823L1164 816L1146 801L1134 780L1130 757L1130 397L1131 180L1135 156L1147 135L1166 120Z';
const KEYHOLE =
  'M1443 413L1454 451L1465 489L1468 508L1458 523L1439 524L1344 524L1326 521L1320 504L1330 467L1341 414L1326 402L1314 388L1305 372L1299 354L1297 336L1298 317L1302 298L1310 280L1321 264L1334 250L1350 239L1367 231L1386 226L1405 225L1424 228L1441 234L1458 244L1471 257L1482 273L1490 291L1494 311L1494 331L1490 350L1483 369L1472 386L1459 401Z';
const SMALL_P =
  'M1615 462L1739 462L1757 466L1773 472L1789 480L1803 490L1816 503L1826 517L1834 532L1840 549L1843 566L1844 583L1841 600L1836 617L1829 633L1819 647L1807 660L1793 671L1778 680L1761 687L1744 691L1726 693L1673 692L1670 706L1668 775L1659 789L1643 795L1607 794L1592 786L1584 771L1584 497L1587 480L1598 467Z';
const FLOOR = [
  'M661 673L133 1080',
  'M596 1080L860 673',
  'M1060 673L1324 1080',
  'M1900 1010L1458 673',
  'M0 951L1920 951',
  'M1920 857L0 857',
  'M0 754L1130 754',
];

export function HeroScene() {
  return (
    <Scene className="absolute inset-0 overflow-hidden">
      <div className="cover-box [--cover-h:100svh] [--focus:0.76]">
        <div className="breathe">
          <picture>
            <source media="(max-width: 767px)" srcSet="/art/hero-small.webp" />
            <img
              src="/art/hero.webp"
              alt=""
              fetchPriority="high"
              className="absolute inset-0 size-full object-cover"
            />
          </picture>
          <svg
            viewBox="0 0 1920 1080"
            fill="none"
            className="absolute inset-0 size-full"
            aria-hidden
          >
            {[
              [P_EDGE, '11s', 3],
              [KEYHOLE, '6s', 2.5],
              [SMALL_P, '8s', 2],
            ].map(([d, t, w]) => (
              <path
                key={t}
                d={String(d)}
                pathLength={100}
                stroke="#d8fbff"
                strokeWidth={w}
                strokeLinecap="round"
                className="edge-light"
                style={{ '--t': t } as React.CSSProperties}
              />
            ))}
            {FLOOR.map((d, i) => (
              <g
                key={d}
                className="spark"
                style={
                  {
                    offsetPath: `path('${d}')`,
                    '--t': `${String(5 + (i % 4) * 1.5)}s`,
                    '--d': `${String(i * 0.9)}s`,
                  } as React.CSSProperties
                }
              >
                <rect
                  x="-90"
                  y="-1.5"
                  width="92"
                  height="3"
                  rx="1.5"
                  fill="#5fdcec"
                  fillOpacity="0.5"
                />
                <circle r="4" fill={i % 3 === 1 ? '#ffc27a' : '#e6fdff'} />
              </g>
            ))}
          </svg>
        </div>
        <div className="mist" />
      </div>
      <div className="absolute inset-0 bg-[linear-gradient(to_top,#05090b_2%,rgba(5,9,11,0.72)_34%,transparent_68%),linear-gradient(to_right,rgba(5,9,11,0.78),transparent_58%)]" />
    </Scene>
  );
}
