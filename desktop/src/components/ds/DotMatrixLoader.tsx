type Props = {
  size?: number;
  className?: string;
};

type DotSpec = {
  cx: number;
  cy: number;
  /** Order along the 3×3 serpentine scan path so a bright head + 2-dot tail flows across the grid. */
  step: number;
};

const MATRIX_DOTS: readonly DotSpec[] = [
  { cx: 3, cy: 3, step: 0 },
  { cx: 8, cy: 3, step: 1 },
  { cx: 13, cy: 3, step: 2 },
  { cx: 3, cy: 8, step: 5 },
  { cx: 8, cy: 8, step: 4 },
  { cx: 13, cy: 8, step: 3 },
  { cx: 3, cy: 13, step: 6 },
  { cx: 8, cy: 13, step: 7 },
  { cx: 13, cy: 13, step: 8 },
];

const STEP_DELAY_SEC = 0.15;

/**
 * Compact 3×3 dot-matrix loader with a traveling accent head and soft trailing glow.
 * Pure SVG + CSS keyframes with zero canvas overhead.
 */
export function DotMatrixLoader({ size = 14, className = "" }: Props) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      className={`shrink-0 ${className}`.trim()}
      data-part="dot-matrix-loader"
      aria-hidden
    >
      {MATRIX_DOTS.map((dot, idx) => (
        <circle
          key={idx}
          cx={dot.cx}
          cy={dot.cy}
          r={1.55}
          className="agx-matrix-dot"
          style={{ animationDelay: `${(dot.step * STEP_DELAY_SEC).toFixed(2)}s` }}
        />
      ))}
    </svg>
  );
}
