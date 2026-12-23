// The app's logo is three drawings of one idea, a disc of banded onyx: the
// stone on its own, for small sizes and wherever the name stands with it in
// text; the name with the stone as its O; and the mark, the four letters in
// a square, where the logo stands alone. Each is the stone between its
// bands and the letters as one path, so it sits on any background.
// Decorative: the name in text beside it is the accessible one.

const ART = {
  stone: {
    box: '0 0 100 100',
    ratio: 1,
    d: 'M4.01 48.83A46 46 0 0 1 88.38 24.64ZM5.54 61.79L93.96 36.44A46 46 0 0 1 95.95 52.14L12.16 76.16A46 46 0 0 1 5.54 61.79ZM94.88 60.1A46 46 0 0 1 17.29 82.35Z',
  },
  name: {
    box: '0 0 86 21',
    ratio: 86 / 21,
    d: 'M1.88 8.17A9 9 0 0 1 16.7 3.91ZM1.65 9.27L17.48 4.73A9 9 0 0 1 19.01 7.38L1.76 12.33A9 9 0 0 1 1.65 9.27ZM2.26 13.95L19.45 9.03A9 9 0 0 1 19.46 11.93L3.79 16.42A9 9 0 0 1 2.26 13.95ZM19.2 13.04A9 9 0 0 1 4.59 17.23ZM26.07 19.5L26.07 1.5L28.37 1.5L38.53 15.57L38.53 1.5L40.83 1.5L40.83 19.5L38.53 19.5L28.37 5.43L28.37 19.5ZM47.33 1.5L50.1 1.5L55.25 9.17L60.4 1.5L63.17 1.5L56.4 11.58L56.4 19.5L54.1 19.5L54.1 11.58ZM69.67 1.5L72.43 1.5L77.05 8.43L81.67 1.5L84.43 1.5L78.43 10.5L84.43 19.5L81.67 19.5L77.05 12.57L72.43 19.5L69.67 19.5L75.67 10.5Z',
  },
  mark: {
    box: '0 0 80 80',
    ratio: 1,
    d: 'M4.28 11.94A15 15 0 0 1 27.27 6.21ZM3.72 13.42L28.46 7.25A15 15 0 0 1 30.96 10.44L3.01 17.41A15 15 0 0 1 3.72 13.42ZM3.12 19.86L32.01 12.65A15 15 0 0 1 32.97 17L4.32 24.14A15 15 0 0 1 3.12 19.86ZM5.07 25.6L32.99 18.64A15 15 0 0 1 32.09 23.14L7.97 29.16A15 15 0 0 1 5.07 25.6ZM31.51 24.53A15 15 0 0 1 9.14 30.1ZM47 33L47 3L54.5 3L69.5 21.21L69.5 3L77 3L77 33L69.5 33L54.5 14.79L54.5 33ZM3 47L12.03 47L18 55.92L23.97 47L33 47L21.75 63.8L21.75 77L14.25 77L14.25 63.8ZM47 47L56.14 47L62 55.43L67.86 47L77 47L66.57 62L77 77L67.86 77L62 68.57L56.14 77L47 77L57.43 62Z',
  },
} as const;

/** The size is the height in px. */
export function Logo({ kind, size, className }: { kind: keyof typeof ART; size: number; className?: string }) {
  const { box, ratio, d } = ART[kind];
  return (
    <svg
      className={className ? `vault-logo ${className}` : 'vault-logo'}
      width={Math.round(size * ratio * 100) / 100}
      height={size}
      viewBox={box}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path fill="currentColor" d={d} />
    </svg>
  );
}
