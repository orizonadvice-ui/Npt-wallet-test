// The app's drawings: an abyss, from the blue of the surface to the dark of
// the deep, with a light at its foot (the light of the logo). One palette for
// all, the same in both themes (global.css, .vault-scene). Decorative: what a
// screen does is in its text.

import type { ReactNode } from 'react';

/** The light in the deep: rings go out from it while the wallet listens to the chain, a green one when a payment comes in. */
export function Lantern({ state = 'still' }: { state?: 'still' | 'listening' | 'arrived' }) {
  return (
    <span className={`vault-lantern is-${state}`} aria-hidden>
      <i />
      <i />
    </span>
  );
}

const glow = (x: number, y: number, r = 5) => (
  <g>
    <circle cx={x} cy={y} r={r * 3.4} fill="#3a8bf3" opacity="0.16" />
    <circle cx={x} cy={y} r={r * 2} fill="#7db4f5" opacity="0.28" />
    <circle cx={x} cy={y} r={r} fill="#f1f5fb" />
  </g>
);

const ART: Record<'cheque' | 'name' | 'shared' | 'heir', ReactNode> = {
  // A banknote sinking, its engraving round the light.
  cheque: (
    <g transform="rotate(-6 170 52)">
      <rect x="106" y="20" width="128" height="64" rx="8" fill="#dfe9f8" />
      <g fill="none" stroke="#3a8bf3" strokeWidth="1">
        <ellipse cx="170" cy="52" rx="26" ry="18" />
        <ellipse cx="170" cy="52" rx="38" ry="25" opacity="0.7" />
        <ellipse cx="170" cy="52" rx="52" ry="30" opacity="0.4" />
      </g>
      <circle cx="170" cy="52" r="8" fill="#1f5fc0" />
      <circle cx="170" cy="52" r="3.5" fill="#f1f5fb" />
    </g>
  ),
  // A boat on the surface, moored to the light.
  name: (
    <g>
      <path d="M170 26V84" stroke="#a6cdfb" strokeWidth="1.5" strokeDasharray="2 5" strokeLinecap="round" />
      <path d="M160 24L170 6L180 24Z" fill="#f1f5fb" />
      <path d="M154 24H186L181 33H159Z" fill="#a6cdfb" />
      {glow(170, 86, 4)}
    </g>
  ),
  // Three lights joined: no one of them opens it.
  shared: (
    <g>
      <path d="M118 66L170 30L222 66Z" fill="none" stroke="#a6cdfb" strokeWidth="1.5" strokeLinejoin="round" />
      {glow(118, 66)}
      {glow(170, 30)}
      {glow(222, 66)}
    </g>
  ),
  // One light handed down to the next, deeper.
  heir: (
    <g>
      <path d="M126 30C176 30 164 72 214 72" fill="none" stroke="#a6cdfb" strokeWidth="1.5" strokeDasharray="2 5" strokeLinecap="round" />
      {glow(126, 30, 6)}
      {glow(214, 72, 4)}
    </g>
  ),
};

/** The band at the head of a feature's card. */
export function Scene({ of }: { of: keyof typeof ART }) {
  return (
    <div className="vault-scene" aria-hidden>
      <svg viewBox="0 0 340 104" preserveAspectRatio="xMidYMid meet">
        {ART[of]}
      </svg>
    </div>
  );
}

/** A cheque as a banknote: its amount on the lines of a sea chart. */
export function Banknote({ amount }: { amount: string }) {
  return (
    <div className="vault-banknote">
      <svg viewBox="0 0 340 120" preserveAspectRatio="xMaxYMid slice" fill="none" stroke="#3a8bf3" aria-hidden>
        <path d="M168 -10C196 30 150 62 206 92S330 112 350 134" opacity="0.45" />
        <path d="M194 -10C220 26 184 54 230 80S330 98 350 112" opacity="0.55" />
        <path d="M220 -10C242 22 218 46 254 67S332 82 350 92" opacity="0.65" />
        <path d="M246 -10C264 18 252 37 276 53S334 65 350 72" opacity="0.75" />
        <path d="M272 -10C284 12 282 27 298 39S336 48 350 52" opacity="0.85" />
      </svg>
      <span>{amount} NPT</span>
    </div>
  );
}
