/**
 * The Watcher: the Meterra critter, drawn large. Each eye is a gauge whose needle reads a value from 0 to 1
 * across a 270 degree sweep. The mint arc marks what is within the owner's limit. The eyes can blink and
 * look around; both are driven from outside so this stays a plain drawing.
 */

const BODY = "M0 0L78 49H196L274 0V238A30 30 0 0 1 244 268H30A30 30 0 0 1 0 238Z";
const EYES = [
  { cx: 75.5, cy: 146.5 },
  { cx: 198.5, cy: 146.5 },
] as const;
const R = 55.5;
const SWEEP = 270;

export const needleDeg = (frac: number) => -SWEEP / 2 + Math.max(0, Math.min(1, frac)) * SWEEP;

function polar(cx: number, cy: number, frac: number, r: number) {
  const a = (needleDeg(frac) * Math.PI) / 180;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)] as const;
}

function arc(cx: number, cy: number, from: number, to: number, r: number) {
  const [x1, y1] = polar(cx, cy, from, r);
  const [x2, y2] = polar(cx, cy, to, r);
  return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r} ${r} 0 ${(to - from) * SWEEP > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

export function Watcher({
  needles,
  limit,
  label,
  className,
  tilt = 0,
  blink = false,
  look = [0, 0],
}: {
  /** Needle positions for the left and right eye, each from 0 to 1. Angles in degrees can be passed instead. */
  needles: [number, number] | { degrees: [number, number] };
  /** Where the owner's limit sits on the scale, from 0 to 1. Leave out to hide the arc. */
  limit?: number;
  label: string;
  className?: string;
  tilt?: number;
  /** Closes both eyelids. */
  blink?: boolean;
  /** Moves both eyes inside their sockets, in drawing units (a few units is plenty). */
  look?: [number, number];
}) {
  const degrees = "degrees" in needles ? needles.degrees : [needleDeg(needles[0]), needleDeg(needles[1])];
  const ticks = Array.from({ length: 11 }, (_, i) => i / 10);
  return (
    <svg className={className} viewBox="-6 -6 286 280" role="img" aria-label={label}>
      <defs>
        {EYES.map((eye, i) => (
          <clipPath key={i} id={`watcher-socket-${i}`}>
            <circle cx={eye.cx} cy={eye.cy} r={R} />
          </clipPath>
        ))}
      </defs>
      <g transform={tilt ? `rotate(${tilt} 137 134)` : undefined}>
        <path d={BODY} fill="#3DEBB0" />
        {EYES.map((eye, i) => (
          <g key={i}>
            <circle cx={eye.cx} cy={eye.cy} r={R} fill="#FFFFFF" />
            <g clipPath={`url(#watcher-socket-${i})`}>
              <g className="watcher-gaze" style={{ transform: `translate(${look[0]}px, ${look[1]}px)` }}>
                {limit !== undefined && limit > 0 && (
                  <path d={arc(eye.cx, eye.cy, 0, Math.min(1, limit), R - 6)} fill="none" stroke="#3DEBB0" strokeWidth="5" />
                )}
                {ticks.map((t) => {
                  const major = t === 0 || t === 0.5 || t === 1;
                  const [x1, y1] = polar(eye.cx, eye.cy, t, R - 10);
                  const [x2, y2] = polar(eye.cx, eye.cy, t, major ? R - 19 : R - 15);
                  return (
                    <line
                      key={t}
                      x1={x1.toFixed(2)}
                      y1={y1.toFixed(2)}
                      x2={x2.toFixed(2)}
                      y2={y2.toFixed(2)}
                      stroke="#0B1512"
                      strokeWidth={major ? 2.6 : 1.6}
                      strokeLinecap="round"
                    />
                  );
                })}
                <g className="watcher-needle" style={{ transformOrigin: `${eye.cx}px ${eye.cy}px`, transform: `rotate(${degrees[i]}deg)` }}>
                  <path d={`M${eye.cx} ${eye.cy}V${eye.cy - 33}`} stroke="#0B1512" strokeWidth="13" strokeLinecap="round" />
                </g>
                <circle cx={eye.cx} cy={eye.cy} r="16" fill="#0B1512" />
              </g>
              <rect
                className="watcher-lid"
                x={eye.cx - R}
                y={eye.cy - R}
                width={R * 2}
                height={R * 2}
                fill="#3DEBB0"
                style={{ transformOrigin: `${eye.cx}px ${eye.cy - R}px`, transform: `scaleY(${blink ? 1 : 0})` }}
              />
            </g>
          </g>
        ))}
      </g>
    </svg>
  );
}
