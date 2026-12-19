/** Light-theme mono accent: darken the cube, keep the baked-in eyes white. */
export function BrandMarkMonoFilter() {
  return (
    <svg width="0" height="0" aria-hidden className="pointer-events-none absolute">
      <filter
        id="agx-brand-mark-mono-light"
        colorInterpolationFilters="sRGB"
        x="0"
        y="0"
        width="100%"
        height="100%"
      >
        <feColorMatrix
          in="SourceGraphic"
          type="matrix"
          result="gray"
          values="0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0 0 0 1 0"
        />
        <feComponentTransfer in="gray" result="dark">
          <feFuncR type="linear" slope="0.28" />
          <feFuncG type="linear" slope="0.28" />
          <feFuncB type="linear" slope="0.28" />
        </feComponentTransfer>
        <feColorMatrix
          in="SourceGraphic"
          type="matrix"
          result="eyeWhite"
          values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 1 0 0"
        />
        <feComponentTransfer in="eyeWhite" result="eyes">
          <feFuncA type="linear" slope="17" intercept="-16" />
        </feComponentTransfer>
        <feComposite in="eyes" in2="SourceGraphic" operator="in" result="eyesClip" />
        <feMerge>
          <feMergeNode in="dark" />
          <feMergeNode in="eyesClip" />
        </feMerge>
      </filter>
    </svg>
  );
}
