// The app's logo: an A for Abyss, open at the foot, with a light deep inside
// it where the crossbar would be. The symbol stands on its own, and beside
// the name in capitals. Each is one path in the text's colour, so it sits on
// any background. Decorative: the name in text beside it is the accessible one.

const SYMBOL = 'M50 8L50 48L30 88H6ZM50 8L94 88H70L50 48ZM50 72A8 8 0 1 1 50 88A8 8 0 1 1 50 72Z';

const ART = {
  stone: { box: '0 0 100 96', ratio: 100 / 96, d: SYMBOL },
  name: {
    box: '0 0 91.9 21',
    ratio: 91.9 / 21,
    d: 'M1.11 19.5H5.12L6.42 15.57H13.15L14.41 19.5H18.53L12.21 1.5H7.43ZM7.43 12.6 8.04 10.74C8.62 8.91 9.18 7.07 9.83 4.83C10.47 7.07 11.03 8.91 11.58 10.74L12.19 12.6ZM21.59 19.5H29.21C33.31 19.5 35.52 17.43 35.52 14.43C35.52 11.87 33.83 10.32 31.63 10.11V10.09C33.61 9.59 34.86 8.2 34.86 6.13C34.86 3.36 32.68 1.5 28.8 1.5H21.59ZM25.23 16.58V11.78H28.75C30.63 11.78 31.73 12.72 31.73 14.22C31.73 15.72 30.6 16.58 28.69 16.58ZM25.23 8.98V4.42H28.52C30.16 4.42 31.16 5.31 31.16 6.71C31.16 8.1 30.16 8.98 28.52 8.98ZM44.57 19.5H48.2V12.77L54.76 1.5H50.52L47.56 6.9C47.16 7.62 46.77 8.35 46.41 9.07C46.02 8.35 45.64 7.62 45.23 6.9L42.17 1.5H37.9L44.57 12.77ZM64.62 19.79C69.05 19.79 71.76 17.65 71.76 14.18C71.76 11.48 70.06 9.9 66.21 9.09L64.49 8.71C62.28 8.23 61.38 7.61 61.38 6.5C61.38 5.18 62.68 4.27 64.51 4.27C66.44 4.27 67.71 5.32 67.85 7.02H71.32C71.22 3.4 68.64 1.21 64.5 1.21C60.4 1.21 57.66 3.41 57.66 6.68C57.66 9.26 59.39 10.91 62.95 11.68L64.85 12.09C67.13 12.59 68.08 13.27 68.08 14.43C68.08 15.83 66.71 16.73 64.64 16.73C62.34 16.73 60.95 15.57 60.9 13.59H57.31C57.31 17.51 60.01 19.79 64.62 19.79ZM82.36 19.79C86.79 19.79 89.5 17.65 89.5 14.18C89.5 11.48 87.8 9.9 83.95 9.09L82.23 8.71C80.02 8.23 79.12 7.61 79.12 6.5C79.12 5.18 80.41 4.27 82.25 4.27C84.18 4.27 85.45 5.32 85.59 7.02H89.06C88.96 3.4 86.38 1.21 82.24 1.21C78.14 1.21 75.4 3.41 75.4 6.68C75.4 9.26 77.13 10.91 80.69 11.68L82.59 12.09C84.87 12.59 85.81 13.27 85.81 14.43C85.81 15.83 84.45 16.73 82.38 16.73C80.08 16.73 78.69 15.57 78.64 13.59H75.05C75.05 17.51 77.74 19.79 82.36 19.79Z',
  },
  // The same in the middle of a square, as the launch screens draw it (startScreen.test.ts).
  mark: {
    box: '0 0 100 100',
    ratio: 1,
    d: 'M50 10L50 50L30 90H6ZM50 10L94 90H70L50 50ZM50 74A8 8 0 1 1 50 90A8 8 0 1 1 50 74Z',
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
