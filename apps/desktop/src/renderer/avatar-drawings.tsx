// Original MUX-01 vector studies. Trusted bundled JSX only; no runtime asset I/O.
import type { ReactNode } from "react";

export function Face({
  x = 32,
  y = 33,
  gap = 8,
  smile = true,
}: {
  x?: number;
  y?: number;
  gap?: number;
  smile?: boolean;
}): JSX.Element {
  return (
    <g stroke="none">
      <ellipse cx={x - gap} cy={y} rx="2.5" ry="3.3" fill="#202d40" />
      <ellipse cx={x + gap} cy={y} rx="2.5" ry="3.3" fill="#202d40" />
      <circle cx={x - gap - 0.7} cy={y - 1.1} r=".8" fill="#fff" />
      <circle cx={x + gap - 0.7} cy={y - 1.1} r=".8" fill="#fff" />
      {smile && (
        <path
          d={`M${x - 4} ${y + 8}q4 4 8 0`}
          fill="none"
          stroke="#202d40"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
    </g>
  );
}
export function CharacterCanvas({
  children,
  size = 64,
  label = "",
  tone = "#dae6ec",
}: {
  children: ReactNode;
  size?: number;
  label?: string;
  tone?: string;
}): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={label}
      focusable="false"
    >
      <circle cx="32" cy="32" r="31" fill={tone} />
      <path
        d="M8 42a29 29 0 0 0 48 0q-22 14-48 0"
        fill="#243d53"
        opacity=".07"
      />
      <ellipse cx="33" cy="55" rx="18" ry="3" fill="#243d53" opacity=".13" />
      <g
        stroke="#28394b"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </g>
    </svg>
  );
}

export const CHARACTER_DRAWINGS: Record<
  string,
  { tone: string; art: ReactNode }
> = {
  "workshop-bot": {
    tone: "#e9e4d9",
    art: (
      <>
        <path
          d="M20 43v12m24-12v12m-28-21-7 8m39-8 7 8"
          stroke="#76838b"
          strokeWidth="5"
        />
        <rect x="15" y="11" width="34" height="31" rx="5" fill="#cea773" />
        <path d="M12 23h3m34 0h4" stroke="#68798a" strokeWidth="4" />
        <rect x="21" y="20" width="22" height="11" rx="3" fill="#354758" />
        <path d="M27 24v3m10-3v3" stroke="#f8d9a1" strokeWidth="3" />
        <path d="M25 36h14" stroke="#887455" fill="none" />
        <path d="M18 15h11" stroke="#f3d7a5" strokeWidth="3" />
        <path d="m28 43 9 0 3 10H25z" fill="#6f8991" />
        <path d="M17 56h9m13 0h9" stroke="#485765" strokeWidth="4" />
        <path d="m8 43-2 5 6 1 1-5" fill="none" />
      </>
    ),
  },
  "rover-bot": {
    tone: "#e2e5d8",
    art: (
      <>
        <rect x="8" y="42" width="48" height="14" rx="7" fill="#4c6270" />
        <g fill="#8fabb0">
          {[16, 27, 38, 49].map((x) => (
            <circle key={x} cx={x} cy="49" r="4" />
          ))}
        </g>
        <path d="M17 43 21 30h24l6 13z" fill="#c8ae78" />
        <path d="M33 31V19" stroke="#5b7886" strokeWidth="5" />
        <rect x="20" y="9" width="28" height="16" rx="6" fill="#a9c3c6" />
        <circle cx="28" cy="17" r="4" fill="#3a4f63" />
        <circle cx="40" cy="17" r="4" fill="#3a4f63" />
        <circle cx="27" cy="16" r="1.2" fill="#e8fbf6" />
        <circle cx="39" cy="16" r="1.2" fill="#e8fbf6" />
        <path d="M23 34h18m-19 4h21M46 12l6-6" stroke="#edf1da" fill="none" />
        <circle cx="53" cy="5" r="2" fill="#cc9670" />
      </>
    ),
  },
  "orbital-bot": {
    tone: "#e6e1ed",
    art: (
      <>
        <ellipse
          cx="32"
          cy="34"
          rx="28"
          ry="10"
          transform="rotate(-22 32 34)"
          fill="none"
          stroke="#b08b72"
          strokeWidth="2.5"
        />
        <circle cx="32" cy="31" r="19" fill="#b1a9ca" />
        <path
          d="M19 23q4-8 12-7"
          stroke="#eae0ee"
          strokeWidth="3"
          fill="none"
        />
        <circle cx="32" cy="31" r="12" fill="#394860" />
        <circle cx="32" cy="31" r="7" fill="#91bfc5" />
        <circle cx="32" cy="31" r="3" fill="#243346" />
        <circle cx="29" cy="28" r="2" fill="#f9ffff" stroke="none" />
        <path
          d="M17 47q9 10 25 4M10 30l-4 2m47 7 5-2"
          stroke="#d3ac7d"
          fill="none"
        />
        <circle cx="46" cy="47" r="3" fill="#b88b74" />
        <path d="M30 10V5m-4 0h8" stroke="#8292ad" />
      </>
    ),
  },
  "service-bot": {
    tone: "#ddebe6",
    art: (
      <>
        <path d="M25 21 17 10m22 11 8-11" stroke="#7b9997" strokeWidth="2.5" />
        <circle cx="16" cy="9" r="4" fill="#d4b272" />
        <circle cx="48" cy="9" r="4" fill="#d4b272" />
        <path d="M19 32h26l5 19q-18 8-36 0z" fill="#91bcb4" />
        <rect x="15" y="18" width="34" height="23" rx="10" fill="#bee0d2" />
        <Face y={28} gap={8} />
        <path d="M17 42 7 45m40-3 10 3" stroke="#789c9b" strokeWidth="4" />
        <circle cx="7" cy="46" r="3" fill="#c2dacf" />
        <circle cx="57" cy="46" r="3" fill="#c2dacf" />
        <path d="M22 53v5m20-5v5" stroke="#596f7c" strokeWidth="5" />
        <path d="M24 22h9" stroke="#f1f7e5" strokeWidth="3" />
        <rect x="28" y="44" width="8" height="5" rx="1" fill="#d9b777" />
      </>
    ),
  },
  "astronaut-bot": {
    tone: "#e2e6ef",
    art: (
      <>
        <rect x="13" y="27" width="8" height="22" rx="3" fill="#7c91a7" />
        <rect x="43" y="27" width="8" height="22" rx="3" fill="#7c91a7" />
        <path d="M21 38h22l3 16-9 3-5-8-5 8-9-3Z" fill="#e8e7dc" />
        <circle cx="32" cy="24" r="19" fill="#e1e5e8" />
        <rect x="18" y="17" width="28" height="19" rx="9" fill="#435b75" />
        <path d="M24 25h4m8 0h4" stroke="#b4e6db" strokeWidth="3" />
        <path d="M30 31h4" stroke="#b4e6db" />
        <path d="M23 13q5-3 11-2" stroke="#fff" strokeWidth="3" fill="none" />
        <path d="M24 44h16" stroke="#8c9cad" />
        <rect x="27" y="41" width="10" height="7" rx="2" fill="#c3a476" />
        <circle cx="30" cy="44" r="1" fill="#4b5d70" />
      </>
    ),
  },
  "alien-three-eye": {
    tone: "#e5ead9",
    art: (
      <>
        <path d="M19 43q13-8 26 0l3 13H16z" fill="#8c9ca7" />
        <path d="M12 27q0-20 20-20t20 20l-6 19-14 9-14-9Z" fill="#bfd196" />
        <g fill="#344959">
          {[
            [21, 30],
            [43, 30],
            [32, 20],
          ].map(([x, y], i) => (
            <g key={i}>
              <ellipse cx={x} cy={y} rx="4.5" ry="5.5" />
              <circle
                cx={x! - 1}
                cy={y! - 1.5}
                r="1.3"
                fill="#fff"
                stroke="none"
              />
            </g>
          ))}
        </g>
        <path d="M27 43q5 5 10 0" fill="none" />
        <path d="M17 19q3-6 7-6" stroke="#e2ebbb" strokeWidth="3" fill="none" />
        <circle cx="22" cy="41" r="2.5" fill="#d1b793" stroke="none" />
        <circle cx="42" cy="41" r="2.5" fill="#d1b793" stroke="none" />
      </>
    ),
  },
  "alien-long-ear": {
    tone: "#e8e0e7",
    art: (
      <>
        <path d="M20 26 4 8q-5 16 15 30m25-12L60 8q5 16-15 30" fill="#b494b0" />
        <path d="m11 18 8 12m34-12-8 12" stroke="#ddb8c8" strokeWidth="3" />
        <path d="M18 50h28l4 8H14Z" fill="#7b8c99" />
        <path
          d="M15 31q0-19 17-19t17 19q-2 21-17 23-15-2-17-23"
          fill="#c7abc2"
        />
        <ellipse cx="24" cy="32" rx="4" ry="6" fill="#384051" />
        <ellipse cx="40" cy="32" rx="4" ry="6" fill="#384051" />
        <circle cx="23" cy="30" r="1.3" fill="#fff" stroke="none" />
        <circle cx="39" cy="30" r="1.3" fill="#fff" stroke="none" />
        <path d="M28 44q4 3 8 0" fill="none" />
        <path d="M23 19q3-3 7-2" stroke="#ecd5df" strokeWidth="3" fill="none" />
      </>
    ),
  },
  "alien-navigator": {
    tone: "#dde9e9",
    art: (
      <>
        <path d="M23 18 17 7m24 11 6-11" stroke="#6e9994" strokeWidth="2.5" />
        <circle cx="16" cy="6" r="3" fill="#d8b278" />
        <circle cx="48" cy="6" r="3" fill="#d8b278" />
        <path d="M17 44q15-9 30 0l6 13H11Z" fill="#72929b" />
        <path d="m23 44 9 10 9-10" fill="#e4c790" />
        <path
          d="M14 29q0-15 18-15t18 15q0 19-18 22-18-3-18-22"
          fill="#9fc9ba"
        />
        <Face y={30} gap={9} />
        <path
          d="M18 26q14-4 28 0"
          stroke="#516b7e"
          strokeWidth="5"
          fill="none"
        />
        <path d="m28 26 5-1" stroke="#e8ffff" strokeWidth="2" />
        <circle cx="42" cy="52" r="3" fill="#eac897" />
        <path d="M22 19h7" stroke="#d5eacb" strokeWidth="3" />
      </>
    ),
  },
  "alien-aquatic": {
    tone: "#dce9ef",
    art: (
      <>
        <path
          d="M24 12q-4-6-9-5m25 5q4-6 9-5"
          stroke="#6faac1"
          strokeWidth="3"
          fill="none"
        />
        <circle cx="14" cy="7" r="2.4" fill="#8fd8cf" stroke="none" />
        <circle cx="50" cy="7" r="2.4" fill="#8fd8cf" stroke="none" />
        <path
          d="M20 46q-10 6-6 12l7-4 2 6 6-8m6-6q10 6 6 12l-7-4-2 6-6-8"
          fill="#89bbcd"
        />
        <path
          d="M12 34Q10 10 32 10t20 24q-2 18-20 19-18-1-20-19Z"
          fill="#a9d6de"
          fillOpacity=".75"
        />
        <path
          d="M18 36q14-14 28 0-2 12-14 13-12-1-14-13Z"
          fill="#d3efec"
          stroke="none"
        />
        <ellipse cx="25" cy="33" rx="3.8" ry="5" fill="#3f6e86" stroke="none" />
        <ellipse cx="39" cy="33" rx="3.8" ry="5" fill="#3f6e86" stroke="none" />
        <path d="M28 43q4 3 8 0" fill="none" />
        <path
          d="M19 22q1-7 9-9"
          stroke="#efffff"
          strokeWidth="3"
          fill="none"
        />
        <circle cx="33" cy="18" r="2.4" fill="#d2f3ed" stroke="none" />
        <circle cx="40" cy="20" r="1.4" fill="#efffff" stroke="none" />
      </>
    ),
  },
  "alien-crystal": {
    tone: "#e6e1ef",
    art: (
      <>
        <path d="m32 4 17 12 7 23-13 17H21L8 39l7-23Z" fill="#b1a0d0" />
        <path d="m32 4-8 25 8 27 8-27z" fill="#d8cbe9" />
        <path
          d="m15 16 9 13-16 10m41-23-9 13 16 10M21 56l3-27m19 27-3-27"
          fill="none"
          stroke="#8379aa"
        />
        <ellipse cx="23" cy="33" rx="3.5" ry="5" fill="#404060" />
        <ellipse cx="41" cy="33" rx="3.5" ry="5" fill="#404060" />
        <circle cx="22" cy="31" r="1" fill="#fff" stroke="none" />
        <circle cx="40" cy="31" r="1" fill="#fff" stroke="none" />
        <path d="M29 45q3 2 6 0" fill="none" />
        <path d="m31 9-4 13" stroke="#f3eafa" strokeWidth="2.5" />
      </>
    ),
  },
  "alien-scientist": {
    tone: "#e6e4df",
    art: (
      <>
        <path
          d="M21 38q-17 0-15 13 5 5 10-1m5-6q-7 15 1 16 6-1 7-10m14-12q17 0 15 13-5 5-10-1m-5-6q7 15-1 16-6-1-7-10"
          fill="#bba3b8"
        />
        <path
          d="M15 30q0-21 17-21t17 21q0 16-17 19-17-3-17-19"
          fill="#cab2c4"
        />
        <path d="M18 43 24 38l8 7 8-7 6 5-3 11H21z" fill="#eeeade" />
        <circle cx="24" cy="29" r="7" fill="#d8e9e7" />
        <circle cx="40" cy="29" r="7" fill="#d8e9e7" />
        <path d="M31 29h2" />
        <Face y={29} gap={8} smile={false} />
        <path d="M29 39h6" fill="none" />
        <path d="M24 16q5-4 9-2" stroke="#f0d8df" strokeWidth="3" fill="none" />
        <path d="M40 47v5" stroke="#789aa2" strokeWidth="3" />
      </>
    ),
  },
  "alien-traveler": {
    tone: "#e3e5ed",
    art: (
      <>
        <path d="M19 43h26l4 14H15z" fill="#a69887" />
        <circle cx="32" cy="27" r="23" fill="#ced8e2" />
        <circle cx="32" cy="27" r="18" fill="#526781" />
        <path d="M20 25q0-13 12-13t12 13q0 18-12 18T20 25" fill="#b8caa9" />
        <ellipse cx="26" cy="26" rx="3.3" ry="5" fill="#354b59" />
        <ellipse cx="38" cy="26" rx="3.3" ry="5" fill="#354b59" />
        <circle cx="25" cy="24" r="1" fill="#fff" />
        <circle cx="37" cy="24" r="1" fill="#fff" />
        <path d="M29 37q3 2 6 0" fill="none" />
        <path
          d="M15 24q0-12 12-15"
          stroke="#f4faff"
          strokeWidth="2.5"
          fill="none"
        />
        <rect x="20" y="47" width="24" height="6" rx="3" fill="#dde4e5" />
        <path d="M27 55h10" stroke="#708394" strokeWidth="2" />
      </>
    ),
  },
  tiger: {
    tone: "#f3dfc9",
    art: (
      <>
        <circle cx="16" cy="19" r="8" fill="#d58b47" />
        <circle cx="48" cy="19" r="8" fill="#d58b47" />
        <path d="M12 32q0-18 20-18t20 18v6q0 17-20 17T12 38Z" fill="#edaa50" />
        <path
          d="m27 16 5 12 5-12M13 27l10 5-11 2m40-7-10 5 11 2M14 42l8-1-5 7m33-6-8-1 5 7"
          fill="#574334"
          stroke="none"
        />
        <path
          d="M19 39q5-5 13 1 8-6 13-1v9q-13 12-26 0z"
          fill="#fff1d6"
          stroke="none"
        />
        <Face y={33} gap={9} smile={false} />
        <path d="m28 40 4 4 4-4z" fill="#63433d" />
        <path d="M32 44v3m0-1q-4 5-8 0m8 0q4 5 8 0" fill="none" />
        <path d="M20 24l4-2m16 0 4 2" stroke="#ffe4ad" strokeWidth="2.5" />
      </>
    ),
  },
  lion: {
    tone: "#eee0c9",
    art: (
      <>
        <path
          d="m32 4 8 4 9 1 4 9 6 7-2 10 1 9-9 5-5 8-12 1-9-3-10-4-4-10-3-9 5-9 3-10 11-3z"
          fill="#ae684b"
        />
        <path
          d="m17 18 5 5m24-5-5 5M11 34l8 1m34-1-8 1M18 48l6-5m22 5-6-5"
          stroke="#ce8a5a"
          strokeWidth="3"
        />
        <circle cx="20" cy="24" r="5" fill="#e0ad67" />
        <circle cx="44" cy="24" r="5" fill="#e0ad67" />
        <path
          d="M17 30q0-14 15-14t15 14v9q-1 14-15 15-14-1-15-15z"
          fill="#efc47c"
        />
        <Face y={32} gap={7} smile={false} />
        <ellipse cx="32" cy="43" rx="10" ry="7" fill="#ffe5b5" stroke="none" />
        <path d="m28 39 4 4 4-4z" fill="#7a4c40" />
        <path d="M32 43v4m0-1q-4 4-6 0m6 0q4 4 6 0" fill="none" />
        <path d="M26 20h9" stroke="#ffdda1" strokeWidth="3" />
      </>
    ),
  },
  duck: {
    tone: "#e1ece1",
    art: (
      <>
        <path
          d="M11 39 6 32q7-1 13 3l9-10q-6-17 8-18 15 0 13 16l-8 10q16 10 3 19-21 10-32-3z"
          fill="#f3cf63"
        />
        <path d="M18 38q10-5 19 2-6 10-19 6" fill="#dca846" />
        <path d="m45 21 14 4-3 6-14-2z" fill="#d78d4f" />
        <circle cx="40" cy="19" r="2.5" fill="#28394b" stroke="none" />
        <circle cx="39" cy="18" r=".8" fill="#fff" stroke="none" />
        <path d="M32 12q4-3 8-1" stroke="#fff0b1" strokeWidth="3" fill="none" />
        <path d="m25 55-4 3m17-3 4 3" stroke="#c58945" strokeWidth="3" />
      </>
    ),
  },
  rabbit: {
    tone: "#eae2ee",
    art: (
      <>
        <path
          d="M22 28Q9 4 19 3q9 0 11 24m5 0Q36 2 46 5q7 5-5 26"
          fill="#eee6dc"
        />
        <path d="M20 10q3 8 5 14m17-12-4 14" stroke="#cfa5af" strokeWidth="4" />
        <path d="M13 39q0-17 19-17t19 17q0 17-19 17T13 39" fill="#f7f0e8" />
        <Face y={36} gap={9} smile={false} />
        <ellipse cx="32" cy="44" rx="10" ry="7" fill="#fff9ee" stroke="none" />
        <path d="m29 41 3 3 3-3z" fill="#b87891" />
        <path
          d="M32 44v4m-3 0 3 2 3-2M16 42l-8-2m8 7-8 1m40-6 8-2m-8 7 8 1"
          fill="none"
        />
        <path d="M31 49v3m2-3v3" stroke="#ccbca8" />
      </>
    ),
  },
  elephant: {
    tone: "#e4e5ed",
    art: (
      <>
        <ellipse cx="14" cy="32" rx="11" ry="17" fill="#879dae" />
        <ellipse cx="50" cy="32" rx="11" ry="17" fill="#879dae" />
        <ellipse cx="14" cy="33" rx="6" ry="11" fill="#b6a9b6" stroke="none" />
        <ellipse cx="50" cy="33" rx="6" ry="11" fill="#b6a9b6" stroke="none" />
        <path
          d="M17 31q-1-21 15-21t15 21l-3 13-8 1v6q7 7 12 0l3 3q-5 12-16 6-8-3-8-15l-7-1z"
          fill="#a5b7c5"
        />
        <Face y={31} gap={9} smile={false} />
        <path d="M23 41l-5 8q7 1 9-5m14-3 5 7-7-2" fill="#fff1d9" />
        <path d="M29 43h6m-6 5h6m-4 5h5" fill="none" stroke="#758da5" />
        <path
          d="M24 19q5-4 11-3"
          stroke="#d6e1e7"
          strokeWidth="3"
          fill="none"
        />
      </>
    ),
  },
  mouse: {
    tone: "#ebe2e5",
    art: (
      <>
        <circle cx="15" cy="20" r="12" fill="#aba6ab" />
        <circle cx="49" cy="20" r="12" fill="#aba6ab" />
        <circle cx="15" cy="20" r="7" fill="#d8a7b3" stroke="none" />
        <circle cx="49" cy="20" r="7" fill="#d8a7b3" stroke="none" />
        <path
          d="M15 32q0-16 17-16t17 16q0 10-17 23-17-13-17-23"
          fill="#c8c0ba"
        />
        <path d="M24 45q8-6 16 0l-8 9z" fill="#f5dfd8" stroke="none" />
        <Face y={33} gap={8} smile={false} />
        <ellipse cx="32" cy="47" rx="4" ry="3" fill="#ac7188" />
        <path d="M23 43 9 39m14 7-15 1m33-4 14-4m-14 7 15 1" fill="none" />
        <path
          d="M24 23q4-4 10-3"
          stroke="#ede5dc"
          strokeWidth="3"
          fill="none"
        />
      </>
    ),
  },
  dog: {
    tone: "#e8e3d8",
    art: (
      <>
        <path
          d="M19 16q-10-1-13 15-1 13 11 11l7-12m21-14q10-1 13 15 1 13-11 11l-7-12"
          fill="#93664f"
        />
        <path d="M15 29q0-16 17-16t17 16v10q0 17-17 17T15 39Z" fill="#d3af83" />
        <path d="M19 21q8-7 11 2l-3 13H17z" fill="#947158" stroke="none" />
        <path d="M24 39q8-4 16 0v9q-8 9-16 0z" fill="#fff0d9" stroke="none" />
        <Face y={32} gap={8} smile={false} />
        <ellipse cx="32" cy="41" rx="5" ry="3.5" fill="#38404a" />
        <path d="M32 44v3m0-1q-4 5-8 0m8 0q4 5 8 0" fill="none" />
        <path d="M29 49q3 7 6 0" fill="#c77f88" />
        <path d="M36 18l5 3" stroke="#f5d9b4" strokeWidth="3" />
      </>
    ),
  },
  crocodile: {
    tone: "#dde8d7",
    art: (
      <>
        <path d="m11 34-3-10 8 4 2-9 8 8 7-8 4 10 10-4-1 10" fill="#73996c" />
        <path
          d="M9 35q0-12 13-12 12-3 16 7l14 4q9 2 8 9-2 13-23 13H20Q7 54 9 35"
          fill="#91b57b"
        />
        <path
          d="M16 44q23 8 41-4v8q-18 14-38 3z"
          fill="#d6dc9a"
          stroke="none"
        />
        <path d="M16 43q21 6 41-4" fill="none" />
        <path d="m27 46 3 5 3-4m11-2 3 5 3-7" fill="#fff5d5" />
        <circle cx="21" cy="31" r="3" fill="#28394b" stroke="none" />
        <circle cx="20" cy="30" r=".9" fill="white" stroke="none" />
        <circle cx="50" cy="36" r="1.7" fill="#526d52" stroke="none" />
        <path
          d="M16 28q5-3 10-1"
          stroke="#d0dd9f"
          strokeWidth="2.5"
          fill="none"
        />
      </>
    ),
  },
  hippopotamus: {
    tone: "#e7dfea",
    art: (
      <>
        <circle cx="17" cy="17" r="6" fill="#9d91ae" />
        <circle cx="47" cy="17" r="6" fill="#9d91ae" />
        <path
          d="M12 31q0-18 20-18t20 18v12q-1 14-20 14T12 43Z"
          fill="#b4a9bf"
        />
        <Face y={29} gap={11} smile={false} />
        <rect x="9" y="34" width="46" height="22" rx="11" fill="#c9b9ce" />
        <ellipse cx="22" cy="41" rx="3" ry="2" fill="#8c7b96" stroke="none" />
        <ellipse cx="42" cy="41" rx="3" ry="2" fill="#8c7b96" stroke="none" />
        <path d="M18 48q14 6 28 0" fill="none" />
        <path d="M23 50v4h4v-3m10 0v3h4v-4" fill="#fff1df" />
        <path
          d="M23 19q5-3 11-2"
          stroke="#e0d4e3"
          strokeWidth="3"
          fill="none"
        />
      </>
    ),
  },
  eagle: {
    tone: "#e5e7dc",
    art: (
      <>
        <path
          d="M28 29 7 12 4 18l7 6-6-1 3 9 13 13m14-16 21-17 4 6-7 6 6-1-3 9-13 13"
          fill="#785e50"
        />
        <path d="M26 27q6-6 13 0l8 23-15 8-15-8Z" fill="#9c7d62" />
        <path
          d="M25 16q3-12 15-9 12 4 8 14l-6 10-11-1-8 6 1-12"
          fill="#f4eee0"
        />
        <path d="m42 16 15 5-7 10-1-8-9-1" fill="#e4b359" />
        <path d="m31 17 9-2" strokeWidth="2.5" />
        <circle cx="37" cy="18" r="2" fill="#273848" stroke="none" />
        <path d="m24 38 8 5 8-5m-15 8 7 4 7-4" stroke="#c9a97b" fill="none" />
        <path d="M27 55v4m10-4v4" stroke="#c69b49" strokeWidth="3" />
      </>
    ),
  },
  goose: {
    tone: "#e3eadd",
    art: (
      <>
        <path
          d="M11 41 6 31l15 6 13-2V20q-4-13 7-14 12 0 11 12l-7 7v17q10 12-8 15H22q-14-1-11-16"
          fill="#f7f1e0"
        />
        <path d="m47 15 13 3-3 6-12-2" fill="#cc9255" />
        <circle cx="43" cy="14" r="2" fill="#28394b" stroke="none" />
        <path d="M18 43q10-8 19-2-2 10-19 8" fill="#d6d8d0" />
        <path d="M34 22q-2 15 0 17" stroke="#c2c8c0" fill="none" />
        <path d="m26 56-4 3m15-3 3 3" stroke="#c69253" strokeWidth="3" />
      </>
    ),
  },
  dove: {
    tone: "#e6e6ee",
    art: (
      <>
        <path
          d="M12 43 6 50l14 5q24 5 28-18l-3-9q13-1 11-11-3-13-15-9-9 3-8 14l-11 8Z"
          fill="#b0bfd1"
        />
        <path d="M17 43q4-18 17-15 12 11-3 21l-15 1" fill="#849ab4" />
        <path d="m22 43 10-8m-8 12 12-9" stroke="#c8d9e4" fill="none" />
        <path d="m50 18 11 5-11 2" fill="#c6957c" />
        <circle cx="46" cy="16" r="2.2" fill="#26384a" stroke="none" />
        <path
          d="M35 28q5 5 11 2"
          stroke="#96b7b1"
          strokeWidth="5"
          fill="none"
        />
        <path d="m31 53-2 5m9-8 2 5" stroke="#b78083" strokeWidth="2.4" />
      </>
    ),
  },
  seagull: {
    tone: "#e2edf0",
    art: (
      <>
        <path
          d="M29 30Q18 13 6 16l9 5-8 1 11 8m17-1q11-16 23-13l-9 5 8 1-13 9"
          fill="#c4ccd2"
        />
        <path
          d="m6 16 9 5-8 1 6 5m45-11-9 5 8 1-7 6"
          fill="#526578"
          stroke="none"
        />
        <path
          d="M24 30q-2-12 9-14 11-2 12 9l-6 8 1 12-12 9-5-11z"
          fill="#fff5e5"
        />
        <path d="m41 21 14 5-5 4-12-3" fill="#e0b45f" />
        <circle cx="37" cy="22" r="2.2" fill="#273747" stroke="none" />
        <circle cx="36.3" cy="21.2" r=".7" fill="#fff" stroke="none" />
        <path d="m25 46-5 9m13-11 2 11" stroke="#9fb2bb" strokeWidth="3" fill="none" />
        <path d="m28 56-1 3m9-8 3 3" stroke="#c8a064" strokeWidth="2.4" fill="none" />
      </>
    ),
  },
  fish: {
    tone: "#dfe9e8",
    art: (
      <>
        <path
          d="m27 22 5-13 14 15m-19 20 6 13 11-12M17 31 5 20v28l14-9"
          fill="#c87d5b"
        />
        <path
          d="M13 34Q23 14 42 21q14 4 17 13-6 16-21 16-18 0-25-16"
          fill="#eeab73"
        />
        <path
          d="M38 22q-10 12-1 27"
          stroke="#fff0cf"
          strokeWidth="4"
          fill="none"
        />
        <path d="m22 34 10-6v13z" fill="#ce7e57" />
        <circle cx="49" cy="31" r="3" fill="#293b4c" stroke="none" />
        <circle cx="48" cy="30" r="1" fill="#fff" stroke="none" />
        <path d="M53 39l4-1" fill="none" />
        <path d="M27 24q5-2 9-1" stroke="#ffe0af" strokeWidth="3" fill="none" />
        <circle cx="57" cy="15" r="3" fill="none" stroke="#9bb6c4" />
      </>
    ),
  },
  shark: {
    tone: "#dbe7ec",
    art: (
      <>
        <path
          d="m23 26 7-17 11 17m-1 14 2 13-12-6M47 28l13-10-3 14 4 9-14-4"
          fill="#698fa6"
        />
        <path
          d="M5 36q7-17 27-14 14 2 19 11-10 14-27 14Q9 46 5 36"
          fill="#8eb2c5"
        />
        <path d="M6 37q19 6 40-1-13 16-33 8z" fill="#e3eef0" stroke="none" />
        <path d="m11 38 18 2-6 4-9-2Z" fill="#3b5268" />
        <path
          d="m16 39 2 3 3-2 2 3"
          stroke="#fff"
          strokeWidth="1.5"
          fill="none"
        />
        <circle cx="16" cy="31" r="2.1" fill="#233e51" stroke="none" />
        <path d="m33 31-2 6m5-5-2 5m5-4-2 4" stroke="#537c92" fill="none" />
        <path d="M23 26h9" stroke="#c4dfe9" strokeWidth="2.5" />
      </>
    ),
  },
  crab: {
    tone: "#f0e0d9",
    art: (
      <>
        <path
          d="M17 38 8 33 4 38m14 6-10 1-4 5m18 0-10 4-2 5m37-21 9-5 4 5m-14 6 10 1 4 5m-18 0 10 4 2 5"
          fill="none"
          stroke="#ad6c60"
          strokeWidth="2.5"
        />
        <path d="M18 36 12 26m34 10 6-10" stroke="#cb7b67" strokeWidth="5" />
        <path
          d="M13 27Q1 25 5 13l7 6 6-8q8 12-5 16m38 0q12-2 8-14l-7 6-6-8q-8 12 5 16"
          fill="#db9279"
        />
        <ellipse cx="32" cy="42" rx="19" ry="13" fill="#e5a58b" />
        <path d="M24 31v-7m16 7v-7" strokeWidth="3" />
        <circle cx="24" cy="23" r="4" fill="#f6dbbb" />
        <circle cx="40" cy="23" r="4" fill="#f6dbbb" />
        <circle cx="24" cy="23" r="1.6" fill="#29384a" />
        <circle cx="40" cy="23" r="1.6" fill="#29384a" />
        <path d="M27 45q5 5 10 0M23 35q6-3 13-1" fill="none" />
        <path d="M24 35h9" stroke="#ffe0bb" strokeWidth="2.5" />
      </>
    ),
  },
  shrimp: {
    tone: "#f2e4df",
    art: (
      <>
        <path
          d="M41 20Q21 5 11 10m30 12Q25 14 8 22"
          stroke="#ae7970"
          fill="none"
        />
        <path
          d="M43 17q14 7 11 21-2 13-15 16-13 3-20-7l5-7q8 10 16 2 4-5-1-9l-13-7 8-4z"
          fill="#e6a18c"
        />
        <path d="m21 41-13-1 4 10 9-3-1 11 10-6" fill="#c98574" />
        <path
          d="m45 27 9-2m-9 9 10 2m-13 7 8 6m-17-3 1 9m-8-9-5 5"
          fill="none"
          stroke="#af746a"
        />
        <circle cx="41" cy="22" r="3" fill="#2e3a4a" stroke="none" />
        <circle cx="40" cy="21" r="1" fill="#fff" stroke="none" />
        <path d="m39 32-11 1m10 4-10 2m8 3-6 3" fill="none" />
        <path
          d="M46 20q5 3 6 8"
          stroke="#ffe0ce"
          strokeWidth="2.5"
          fill="none"
        />
      </>
    ),
  },
  butterfly: {
    tone: "#e9e1ed",
    art: (
      <>
        <path
          d="M29 29Q3 2 5 25q0 13 16 14Q5 45 14 54q11 6 18-15m3-10Q61 2 59 25q0 13-16 14 16 6 7 15-11 6-18-15"
          fill="#ad8cbe"
        />
        <path
          d="M24 30Q10 14 12 25q0 8 12 9m16-4q14-16 12-5 0 8-12 9"
          fill="#f0cf9e"
          stroke="none"
        />
        <path
          d="M23 41q-11 4-6 8 5 3 10-7m14-1q11 4 6 8-5 3-10-7"
          fill="#d1b8dc"
          stroke="none"
        />
        <path d="M29 18 24 9m11 9 5-9" fill="none" />
        <rect x="28" y="22" width="8" height="28" rx="4" fill="#546b83" />
        <circle cx="32" cy="21" r="7" fill="#768ea3" />
        <Face y={21} gap={3} smile={false} />
      </>
    ),
  },
  dragonfly: {
    tone: "#ddece7",
    art: (
      <>
        <path
          d="M29 29Q2 7 5 23q3 8 23 10M35 29Q62 7 59 23q-3 8-23 10M28 34Q4 30 8 43q8 4 20-6m8-3q24-4 20 9-8 4-20-6"
          fill="#e5f3ed"
          stroke="#729694"
        />
        <path d="m11 22 14 8m28-8-14 8m-23 8 10-2m22 2-10-2" stroke="#b0cfbe" />
        <path d="M31 28q-5 16 1 30 6-14 2-30z" fill="#65a498" />
        <path d="M29 37h6m-6 6h6m-5 6h4" stroke="#3c7b7b" />
        <circle cx="27" cy="21" r="6" fill="#81b69e" />
        <circle cx="37" cy="21" r="6" fill="#81b69e" />
        <Face y={21} gap={5} smile={false} />
        <path d="M30 28h4" fill="none" />
      </>
    ),
  },
  ladybug: {
    tone: "#e6e7d8",
    art: (
      <>
        <path
          d="M18 29 10 24m7 16-9 1m15 12-7 5m30-29 8-5m-7 16 9 1m-15 12 7 5"
          stroke="#3d4b4d"
          strokeWidth="2.5"
        />
        <ellipse cx="32" cy="38" rx="20" ry="20" fill="#d88279" />
        <path d="M32 20v37" stroke="#543f44" strokeWidth="2" />
        <circle cx="22" cy="32" r="4.5" fill="#3d4350" />
        <circle cx="42" cy="32" r="4.5" fill="#3d4350" />
        <circle cx="22" cy="47" r="4" fill="#3d4350" />
        <circle cx="42" cy="47" r="4" fill="#3d4350" />
        <path d="m26 15-4-8m16 8 4-8" fill="none" />
        <ellipse cx="32" cy="20" rx="12" ry="9" fill="#53636e" />
        <Face y={19} gap={6} />
        <path d="M17 36v6" stroke="#f5b3a4" strokeWidth="3" />
      </>
    ),
  },
  mantis: {
    tone: "#e2e9d7",
    art: (
      <>
        <path d="M31 30q-8 15 1 28 10-14 2-28" fill="#91af72" />
        <path
          d="M29 34 18 30 16 40 23 42l-3-5m15-3 11-4 2 10-7 2 3-5"
          stroke="#67825c"
          strokeWidth="3"
          fill="none"
        />
        <path
          d="m29 46-12 2-8 9m26-11 12 2 8 9M25 15 19 5m20 10 6-10"
          fill="none"
        />
        <path d="M17 17q15-10 30 0L33 32Z" fill="#b5cb8c" />
        <circle cx="19" cy="17" r="5" fill="#cddaa4" />
        <circle cx="45" cy="17" r="5" fill="#cddaa4" />
        <circle cx="20" cy="18" r="2" fill="#293e45" />
        <circle cx="44" cy="18" r="2" fill="#293e45" />
        <path d="M29 26q3 2 6 0" fill="none" />
      </>
    ),
  },
  ant: {
    tone: "#eee1d8",
    art: (
      <>
        <path
          d="m27 33-11-5-7 5m18 5-13 3-5 8m19-4-12 9 2 7m19-28 11-5 7 5m-18 5 13 3 5 8m-19-4 12 9-2 7"
          stroke="#946d5d"
          strokeWidth="2.5"
          fill="none"
        />
        <ellipse cx="32" cy="49" rx="10" ry="12" fill="#9e7969" />
        <ellipse cx="32" cy="35" rx="7" ry="8" fill="#b78a73" />
        <path d="m26 15-6-8-7 2m25 6 6-8 7 2" fill="none" />
        <ellipse cx="32" cy="22" rx="13" ry="11" fill="#c99a7c" />
        <Face y={21} gap={6} />
        <path
          d="M27 16q4-2 7-1m-6 31h7"
          stroke="#e9c4a0"
          strokeWidth="2.5"
          fill="none"
        />
      </>
    ),
  },
  cat: {
    tone: "#f3e2da",
    art: (
      <>
        <path
          d="M13 32 12 13q10 0 15 9h10q5-9 15-9l-1 20q3 20-19 21Q10 54 13 32"
          fill="#d29167"
        />
        <path d="m17 26-1-7 8 7m17 0 7-7-1 8" fill="#efb3a5" stroke="none" />
        <path
          d="M16 38q16 12 32 0v5q-3 11-16 11T16 43Z"
          fill="#fff2dd"
          stroke="none"
        />
        <Face y={33} gap={9} smile={false} />
        <path d="m29 40 3 3 3-3z" fill="#7c4350" />
        <path
          d="M32 43v3m0-1q-4 4-7 0m7 0q4 4 7 0M12 37l-6-2m6 7-6 1m46-6 6-2m-6 7 6 1"
          fill="none"
        />
        <path d="M21 28q4-5 9-4" stroke="#ffdcc0" strokeWidth="3" fill="none" />
      </>
    ),
  },
  falcon: {
    tone: "#dde8e4",
    art: (
      <>
        <path
          d="M20 32q-10-2-14-12 12-2 18 6Zm24 0q10-2 14-12-12-2-18 6Z"
          fill="#647987"
        />
        <path
          d="M32 10q13 0 14 14l-3 12q-3 12-11 12t-11-12l-3-12q1-14 14-14Z"
          fill="#97a9b0"
        />
        <path
          d="M32 10q13 0 14 12-7-4-14-4t-14 4q1-12 14-12Z"
          fill="#3d5060"
        />
        <path
          d="M18 24q6-4 10 0-2 8-8 10-3-5-2-10Zm28 0q-6-4-10 0 2 8 8 10 3-5 2-10Z"
          fill="#f5e9d4"
          stroke="none"
        />
        <circle cx="25" cy="22" r="2.6" fill="#1d2c3a" stroke="none" />
        <circle cx="39" cy="22" r="2.6" fill="#1d2c3a" stroke="none" />
        <circle cx="24.3" cy="21.2" r=".8" fill="#fff" stroke="none" />
        <circle cx="38.3" cy="21.2" r=".8" fill="#fff" stroke="none" />
        <path d="m32 26 5 3-5 5-5-5z" fill="#e5ad58" />
        <path
          d="M26 41h3m6 0h3m-9 6h3m3 0h3"
          stroke="#7d95a0"
          strokeWidth="2.4"
          fill="none"
        />
        <path d="m27 52-2 4m10-4 2 4" stroke="#c58839" strokeWidth="3" fill="none" />
      </>
    ),
  },
  whale: {
    tone: "#d9ecee",
    art: (
      <>
        <path
          d="M48 31q-1-10 5-15l4 5 4-1q0 13-9 17-1 18-26 17Q5 52 6 39q0-15 17-16 13-1 18 7l7 1"
          fill="#579cba"
        />
        <path
          d="M7 41q20 14 43-3-3 14-24 16Q8 52 7 41"
          fill="#c9e7e8"
          stroke="none"
        />
        <path d="M28 40q12 2 6 12l-9-8" fill="#397b9d" />
        <circle cx="17" cy="36" r="2.7" fill="#203c51" stroke="none" />
        <circle cx="16" cy="35" r=".8" fill="white" stroke="none" />
        <path d="M7 42q7 4 12 0" fill="none" />
        <path
          d="M25 20v-7q-7-8-9-1m9 3q5-11 10-6"
          stroke="#67b4d1"
          strokeWidth="2.5"
          fill="none"
        />
        <path
          d="M14 28q8-5 16-1"
          stroke="#a4d4e5"
          strokeWidth="3"
          fill="none"
        />
      </>
    ),
  },
  bee: {
    tone: "#f0ebd6",
    art: (
      <>
        <path
          d="M24 28Q5 27 11 14q10-5 18 14M36 28q20-1 17-14-9-8-20 14"
          fill="#f7ffff"
        />
        <path d="M32 51 29 58l8-6" fill="#334556" />
        <ellipse cx="32" cy="38" rx="14" ry="17" fill="#f1c350" />
        <path
          d="M20 35q12 4 24 0v6q-12 4-24 0m5 8q7 3 14 0"
          stroke="#3d4250"
          strokeWidth="5"
          fill="none"
        />
        <path d="m23 22-4-8m20 8 4-8" fill="none" />
        <circle cx="19" cy="13" r="2" fill="#3c4651" />
        <circle cx="43" cy="13" r="2" fill="#3c4651" />
        <ellipse cx="32" cy="26" rx="13" ry="11" fill="#f8d66a" />
        <Face y={25} gap={6} />
        <path
          d="M25 19q4-2 7-1"
          stroke="#fff0b1"
          strokeWidth="2.5"
          fill="none"
        />
      </>
    ),
  },
  "companion-bot": {
    tone: "#dfe8f3",
    art: (
      <>
        <path
          d="M22 45v9m20-9v9M15 35l-5 7m39-7 5 7"
          stroke="#6d89a5"
          strokeWidth="5"
        />
        <rect x="15" y="13" width="34" height="36" rx="17" fill="#a7c7dd" />
        <path
          d="M19 23q2-9 12-9"
          stroke="#eefaff"
          strokeWidth="3"
          fill="none"
        />
        <rect x="19" y="24" width="26" height="15" rx="7.5" fill="#2d4157" />
        <path d="M25 30v3m14-3v3" stroke="#a9f4ec" strokeWidth="3" />
        <path d="M29 36q3 2 6 0" stroke="#a9f4ec" fill="none" />
        <circle cx="32" cy="44" r="2" fill="#e9b467" stroke="none" />
        <path d="M32 13V8" fill="none" />
        <circle cx="32" cy="7" r="3" fill="#dfac67" />
        <path d="M19 55h7m12 0h7" stroke="#465d77" strokeWidth="4" />
      </>
    ),
  },
  "alien-explorer": {
    tone: "#e5e5f0",
    art: (
      <>
        <path d="M21 44q11-8 22 0l5 12H16z" fill="#8d84b7" />
        <path d="m24 43 8 9 8-9" fill="#f2d28b" />
        <path
          d="M14 26Q13 6 32 7t18 19q-1 20-18 23-17-3-18-23"
          fill="#a8ccb4"
        />
        <path
          d="M20 18q3-6 10-6"
          stroke="#e0f2d8"
          strokeWidth="3"
          fill="none"
        />
        <ellipse
          cx="24"
          cy="30"
          rx="5"
          ry="6.5"
          transform="rotate(-15 24 30)"
          fill="#2a4350"
        />
        <ellipse
          cx="41"
          cy="30"
          rx="5"
          ry="6.5"
          transform="rotate(15 41 30)"
          fill="#2a4350"
        />
        <circle cx="22.5" cy="28" r="1.5" fill="#fff" stroke="none" />
        <circle cx="39.5" cy="28" r="1.5" fill="#fff" stroke="none" />
        <path d="M29 41q3 2 6 0" fill="none" />
        <circle cx="23" cy="55" r="2" fill="#ebc578" stroke="none" />
      </>
    ),
  },
};
