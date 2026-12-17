export function HandDrawnInkFilter() {
  return (
    <svg
      aria-hidden="true"
      width="1"
      height="1"
      className="pointer-events-none fixed top-0 left-0"
      style={{ opacity: 0.001 }}
    >
      <defs>
        <filter id="ys-handdrawn-ink" x="-20%" y="-20%" width="140%" height="140%">
          <feTurbulence type="fractalNoise" baseFrequency="0.075" numOctaves="2" seed="7" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.4" />
        </filter>
        <pattern id="ys-sketch-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(38)">
          <path d="M0 0 Q1.2 3 0 6" stroke="currentColor" strokeOpacity="0.26" strokeWidth="1.15" fill="none" />
        </pattern>
      </defs>
    </svg>
  );
}
