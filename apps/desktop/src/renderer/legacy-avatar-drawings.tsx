// The forty established subjects, redrawn in place. IDs and meanings are unchanged.
import type { ReactNode } from "react";
import { Face } from "./avatar-drawings.js";
const glint = (
  <path d="M20 20q5-5 11-4" stroke="#f5f7ed" strokeWidth="2.8" fill="none" />
);
export const LEGACY_DRAWINGS: Record<string, { tone: string; art: ReactNode }> =
  {
    "bolt-bot": {
      tone: "#e0e8f0",
      art: (
        <>
          <path d="M32 13V7m-16 24H9m39 0h7" stroke="#738da8" strokeWidth="4" />
          <circle cx="32" cy="7" r="3" fill="#dfb761" />
          <rect x="13" y="15" width="38" height="37" rx="11" fill="#8aafd1" />
          <rect x="19" y="24" width="26" height="13" rx="6" fill="#e9f2eb" />
          <Face y={30} gap={7} smile={false} />
          <path d="m34 38-9 10h7l-2 10 10-14h-7z" fill="#eec96e" />
          <path
            d="M19 21q5-4 12-3"
            stroke="#dceaf4"
            strokeWidth="3"
            fill="none"
          />
        </>
      ),
    },
    "disc-bot": {
      tone: "#e6e7ee",
      art: (
        <>
          <path d="M12 27H7v12h5m40-12h5v12h-5" fill="#8796ad" />
          <circle cx="32" cy="32" r="22" fill="#a6b8d1" />
          <circle cx="32" cy="32" r="14" fill="#f0f0e8" />
          <circle cx="32" cy="32" r="8" fill="#405b77" />
          <circle cx="32" cy="32" r="4" fill="#243b54" />
          <circle cx="29" cy="29" r="2.2" fill="#fff" stroke="none" />
          {glint}
          <path d="M24 48q8 4 16 0" stroke="#748da8" fill="none" />
        </>
      ),
    },
    astro: {
      tone: "#e0e7ec",
      art: (
        <>
          <rect x="17" y="45" width="30" height="12" rx="5" fill="#8d9ead" />
          <circle cx="32" cy="29" r="24" fill="#e0e6e6" />
          <rect x="15" y="20" width="34" height="25" rx="12" fill="#405773" />
          <path
            d="m31 24 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"
            fill="#efce75"
          />
          <path d="M15 19q6-9 15-9" stroke="#fff" strokeWidth="3" fill="none" />
          <path d="M24 53h16" stroke="#c3d0d4" strokeWidth="3" />
        </>
      ),
    },
    explorer: {
      tone: "#ece4d7",
      art: (
        <>
          <path d="M16 55q1-13 16-13t16 13" fill="#8b9e86" />
          <path d="m25 45 7 10 7-10" fill="#ddad72" />
          <ellipse cx="32" cy="25" rx="25" ry="7" fill="#ac8157" />
          <path d="M17 23q0-16 15-16t15 16" fill="#cba372" />
          <path d="M18 20h28" stroke="#726449" strokeWidth="4" />
          <path d="M17 28h30v9q-1 16-15 16T17 37Z" fill="#e5b998" />
          <Face y={34} gap={7} />
          <path
            d="M22 13q5-4 10-3"
            stroke="#ead0a1"
            strokeWidth="3"
            fill="none"
          />
        </>
      ),
    },
    navigator: {
      tone: "#e1e8e8",
      art: (
        <>
          <path d="M15 55q3-13 17-13t17 13" fill="#465b78" />
          <path
            d="m22 49 10 7 10-7"
            stroke="#d9e5e4"
            strokeWidth="3"
            fill="none"
          />
          <path d="M17 25h30v12q-1 15-15 16-14-1-15-16Z" fill="#dcb391" />
          <Face y={34} gap={7} />
          <path d="m11 24 6-13q15-7 30 0l6 13z" fill="#eef0e9" />
          <path d="M14 24h36" stroke="#465e7c" strokeWidth="4" />
          <path d="M32 12v7m-4-3h8" stroke="#be9d63" strokeWidth="2" />
        </>
      ),
    },
    "pixel-fox": {
      tone: "#eee0d6",
      art: (
        <>
          <path d="M12 35V8l17 16h6L52 8v27L42 50l-10 8-10-8Z" fill="#cf8b5a" />
          <path d="m17 18 9 12h-9m30-12-9 12h9" fill="#856458" stroke="none" />
          <path
            d="m14 35 18 8 18-8-9 15-9 6-9-6z"
            fill="#fff0d7"
            stroke="none"
          />
          <path d="M21 32h6v5h-6m16-5h6v5h-6" fill="#344250" stroke="none" />
          <path d="m28 43 4 5 4-5z" fill="#344250" />
          <path d="M22 27h5m10 0h5" stroke="#f0b776" strokeWidth="2.5" />
        </>
      ),
    },
    "round-friend": {
      tone: "#ece4cd",
      art: (
        <>
          <circle cx="32" cy="31" r="24" fill="#eac566" />
          <path d="M16 48q16 14 32 0" fill="#d1a64f" stroke="none" />
          <Face y={29} gap={9} />
          <ellipse
            cx="19"
            cy="38"
            rx="4"
            ry="2.5"
            fill="#d89a70"
            stroke="none"
          />
          <ellipse
            cx="45"
            cy="38"
            rx="4"
            ry="2.5"
            fill="#d89a70"
            stroke="none"
          />
          <path
            d="M16 22q5-10 15-10"
            stroke="#fff0b6"
            strokeWidth="3"
            fill="none"
          />
        </>
      ),
    },
    "tri-guide": {
      tone: "#dfe9db",
      art: (
        <>
          <path d="M32 6 58 53H6z" fill="#8db49a" />
          <path d="m32 6 1 47h25z" fill="#729a87" stroke="none" />
          <Face y={37} gap={8} />
          <path d="m22 30 8-14" stroke="#c9ddaf" strokeWidth="3" />
          <path d="M15 52h34" stroke="#5e8274" strokeWidth="2" />
        </>
      ),
    },
    "hex-helper": {
      tone: "#e6e0ec",
      art: (
        <>
          <path d="m32 7 23 13v26L32 59 9 46V20Z" fill="#b59fcf" />
          <path d="m32 7 23 13-23 6L9 20z" fill="#d7c5e9" stroke="none" />
          <path
            d="M45 26v18l-12 8"
            stroke="#8f83ad"
            strokeWidth="4"
            fill="none"
          />
          <Face y={34} gap={8} />
        </>
      ),
    },
    "orbit-pal": {
      tone: "#e1e6ed",
      art: (
        <>
          <ellipse
            cx="32"
            cy="34"
            rx="29"
            ry="12"
            transform="rotate(-20 32 34)"
            fill="none"
            stroke="#bb916c"
            strokeWidth="3"
          />
          <circle cx="32" cy="29" r="20" fill="#8fb5da" />
          <Face y={29} gap={7} />
          <path
            d="M20 19q4-5 10-5"
            stroke="#e6eef2"
            strokeWidth="3"
            fill="none"
          />
          <path
            d="M8 41q21 11 49-15"
            fill="none"
            stroke="#d6b284"
            strokeWidth="3"
          />
          <circle cx="54" cy="22" r="3" fill="#e7c493" />
        </>
      ),
    },
    "wave-mate": {
      tone: "#deebea",
      art: (
        <>
          <path
            d="M5 47q11-11 21-5t22-7"
            fill="none"
            stroke="#9ed2da"
            strokeWidth="5"
          />
          <path
            d="M10 38q2-14 18-16 16-2 24 8l8-3q0 13-10 17-16 8-30 2-9-5-10-8Z"
            fill="#79b8c9"
          />
          <path
            d="M16 40q12 10 30 2 8-4 8-9-2 13-16 16-13 2-22-9Z"
            fill="#cfe9e8"
            stroke="none"
          />
          <path d="M52 27q8-6 9 1-4 3-9 1Z" fill="#5d9eb1" />
          <Face x={30} y={33} gap={7} />
          <path
            d="M19 15q-2-4 2-6m11 3q0-4 4-5"
            stroke="#9ed2da"
            strokeWidth="3"
            fill="none"
          />
        </>
      ),
    },
    "star-scout": {
      tone: "#eee4cf",
      art: (
        <>
          <path d="m25 44-5 14 12-4 10 4-3-14" fill="#bd7867" />
          <path
            d="m32 5 8 16 18 3-13 13 3 19-16-9-16 9 3-19L6 24l18-3z"
            fill="#edd280"
          />
          <Face y={31} gap={8} />
          <path
            d="m29 19 3-6 4 9"
            stroke="#fff0bb"
            strokeWidth="3"
            fill="none"
          />
        </>
      ),
    },
    "code-brackets": {
      tone: "#e2e7ef",
      art: (
        <>
          <rect x="6" y="13" width="52" height="39" rx="12" fill="#374d69" />
          <path
            d="m23 24-10 9 10 9m18-18 10 9-10 9"
            fill="none"
            stroke="#a4c8e9"
            strokeWidth="5"
          />
          <path d="m36 21-8 24" stroke="#e4ba79" strokeWidth="4" />
          <path d="M17 17h12" stroke="#7996b0" strokeWidth="2" />
          <circle cx="50" cy="17" r="1.5" fill="#d3dfdf" stroke="none" />
        </>
      ),
    },
    "terminal-caret": {
      tone: "#e1e9e4",
      art: (
        <>
          <path d="M26 49v6m12-6v6m-18 2h24" stroke="#6c8396" strokeWidth="3" />
          <rect x="6" y="10" width="52" height="39" rx="8" fill="#3a4d60" />
          <path d="M7 19h50" stroke="#687c8a" />
          <circle cx="13" cy="15" r="1.3" fill="#dbb885" stroke="none" />
          <circle cx="18" cy="15" r="1.3" fill="#87bda2" stroke="none" />
          <path
            d="m17 26 9 7-9 7"
            stroke="#b2d9b1"
            strokeWidth="4"
            fill="none"
          />
          <path d="M34 40h12" stroke="#e7c284" strokeWidth="4" />
        </>
      ),
    },
    "ai-node": {
      tone: "#e8e1ef",
      art: (
        <>
          <path
            d="m32 30-19-16m19 16 19-16M32 34v19"
            stroke="#9f8fb9"
            strokeWidth="4"
          />
          <circle cx="13" cy="14" r="8" fill="#cad8e9" />
          <circle cx="51" cy="14" r="8" fill="#cad8e9" />
          <circle cx="32" cy="53" r="7" fill="#cad8e9" />
          <circle cx="32" cy="31" r="13" fill="#ab92c7" />
          <Face y={29} gap={5} />
          <circle cx="11" cy="12" r="2" fill="#fff" stroke="none" />
          <circle cx="49" cy="12" r="2" fill="#fff" stroke="none" />
        </>
      ),
    },
    "circuit-chip": {
      tone: "#e4e8df",
      art: (
        <>
          <path
            d="M22 5v10m10-10v10M42 5v10M22 49v10m10-10v10m10-10v10M5 22h10M5 32h10M5 42h10m34-20h10M49 32h10M49 42h10"
            stroke="#c0a572"
            strokeWidth="3"
          />
          <rect x="14" y="14" width="36" height="36" rx="7" fill="#93adc3" />
          <rect x="22" y="22" width="20" height="20" rx="5" fill="#dfebe2" />
          <Face y={30} gap={4} />
          <path d="M18 19h9" stroke="#d2e3e6" strokeWidth="2" />
        </>
      ),
    },
    "cube-pal": {
      tone: "#e1e7ee",
      art: (
        <>
          <path d="m32 6 25 14v27L32 61 7 47V20Z" fill="#7da4cc" />
          <path d="m7 20 25 14 25-14L32 6Z" fill="#b3d0e5" />
          <path d="M32 34v27L7 47V20Z" fill="#5d87b4" />
          <ellipse cx="20" cy="36" rx="3" ry="4" fill="#e9f5f2" />
          <circle cx="21" cy="37" r="1.7" fill="#293b52" />
          <path
            d="M15 44q5 6 10 3"
            fill="none"
            stroke="#e3edf0"
            strokeWidth="2"
          />
          <path d="m15 20 17-9" stroke="#e0ebf1" strokeWidth="2" />
        </>
      ),
    },
    "layers-stack": {
      tone: "#e4e7e0",
      art: (
        <>
          <path d="m7 42 25 13 25-13-25-12z" fill="#81b39b" />
          <path d="m7 32 25 13 25-13-25-12z" fill="#dfbd75" />
          <path d="m7 22 25 13 25-13L32 9Z" fill="#95b5d5" />
          <path
            d="m17 21 15-7 15 7"
            stroke="#d7e7ed"
            strokeWidth="2"
            fill="none"
          />
          <path d="M32 36v5m0 6v5" stroke="#f2ecd2" strokeWidth="2" />
        </>
      ),
    },
    "database-drum": {
      tone: "#e1e8ee",
      art: (
        <>
          <path d="M12 16h40v33q-20 15-40 0z" fill="#8eafce" />
          <path
            d="M12 31q20 13 40 0m-40 15q20 13 40 0"
            stroke="#cee0e6"
            fill="none"
            strokeWidth="2"
          />
          <ellipse cx="32" cy="16" rx="20" ry="9" fill="#d5e6e9" />
          <ellipse
            cx="32"
            cy="15"
            rx="13"
            ry="4"
            fill="#9ebbd1"
            stroke="none"
          />
          <Face y={34} gap={8} />
        </>
      ),
    },
    "cloud-drift": {
      tone: "#e1e9ec",
      art: (
        <>
          <path
            d="M16 45Q2 43 6 30q2-9 12-7 3-17 18-15 12 1 14 14 12 0 11 12-1 12-13 12Z"
            fill="#bbd6e1"
          />
          <path
            d="M14 29q4-3 8-1 0-12 10-14"
            stroke="#eff7ee"
            strokeWidth="3"
            fill="none"
          />
          <path d="m34 32-13 17h10l-3 11 17-21H34l5-7z" fill="#e1b976" />
          <path d="M11 48h8m28 3h7" stroke="#8bafc3" strokeWidth="2" />
        </>
      ),
    },
    "rocket-dash": {
      tone: "#e4e7ec",
      art: (
        <>
          <path d="M23 39 11 53l11-1 7-9m12-4 12 14-11-1-7-9" fill="#89a4c6" />
          <path d="M25 44q-2 11 7 17 9-6 7-17" fill="#eac17b" />
          <path d="M27 44q-1 9 5 12 6-3 5-12" fill="#fff0bc" stroke="none" />
          <path d="M32 4Q11 23 23 45h18Q53 23 32 4" fill="#cd8a81" />
          <path d="M22 36h20" stroke="#a76366" strokeWidth="3" />
          <circle cx="32" cy="24" r="8" fill="#cbe4e7" />
          <circle cx="30" cy="22" r="3" fill="#f7faf1" stroke="none" />
          <path d="M27 15l4-5" stroke="#ecc4ae" strokeWidth="2" />
        </>
      ),
    },
    "compass-rose": {
      tone: "#e4e7e1",
      art: (
        <>
          <circle cx="32" cy="32" r="25" fill="#819aaf" />
          <circle cx="32" cy="32" r="21" fill="#e3ece9" />
          <path
            d="M32 10v5m0 34v5M10 32h5m34 0h5m-34-17 3 4m-3 26 3-4m26-26-3 4m3 26-3-4"
            stroke="#a7b6b7"
          />
          <path d="m32 12 8 20-8 20-8-20z" fill="#c27f75" />
          <path d="m32 32 8 0-8 20z" fill="#7d99ae" />
          <circle cx="32" cy="32" r="4" fill="#3c526a" />
        </>
      ),
    },
    "shield-check": {
      tone: "#e1e9dc",
      art: (
        <>
          <path d="M32 6 54 15v17q-1 19-22 28Q11 51 10 32V15Z" fill="#8bb59a" />
          <path d="m32 10 17 8v14q-2 15-17 23Z" fill="#6d9b88" stroke="none" />
          <path
            d="m21 33 8 8 15-19"
            stroke="#ecf3de"
            strokeWidth="5"
            fill="none"
          />
          <path d="M15 20v10" stroke="#cbe1ba" strokeWidth="3" />
        </>
      ),
    },
    "flask-lab": {
      tone: "#e1e9ed",
      art: (
        <>
          <path
            d="M23 7h18m-15 0v18L9 52q-2 7 7 7h32q9 0 7-7L38 25V7"
            fill="#c3dbe3"
          />
          <path
            d="M19 37h26l9 17q1 3-6 3H16q-7 0-6-3z"
            fill="#76b5cd"
            stroke="none"
          />
          <path
            d="m20 37 12 4 12-4"
            stroke="#dcece5"
            strokeWidth="2"
            fill="none"
          />
          <circle cx="29" cy="29" r="3" fill="#f6f7e9" stroke="none" />
          <circle cx="37" cy="44" r="3.5" fill="#c8e9df" stroke="none" />
          <circle cx="25" cy="49" r="2" fill="#c8e9df" stroke="none" />
          <path d="M29 12v10" stroke="#f5fcf4" strokeWidth="2" />
        </>
      ),
    },
    "book-open": {
      tone: "#e5e7e9",
      art: (
        <>
          <path
            d="M6 13q14-5 26 2 12-7 26-2v40q-15-5-26 4-11-9-26-4z"
            fill="#88a9c8"
          />
          <path
            d="M10 15q12-2 22 4v33q-11-6-22-3zm44 0q-12-2-22 4v33q11-6 22-3z"
            fill="#f1f0e4"
          />
          <path
            d="M32 19v34M15 23l10 2m-10 7 10 2m14-9 10-2m-10 11 10-2"
            fill="none"
            stroke="#90a7b8"
          />
          <path d="M42 16v16l4-3 4 1V14" fill="#d8b378" stroke="none" />
        </>
      ),
    },
    "doc-scroll": {
      tone: "#e7e5df",
      art: (
        <>
          <path
            d="M14 6h25l13 13v35q0 5-5 5H17q-5 0-5-5V11q0-5 2-5z"
            fill="#ecefE8"
          />
          <path d="M39 6v13h13" fill="#b6ccda" />
          <path
            d="M20 28h23m-23 8h23m-23 8h15"
            stroke="#91aabd"
            strokeWidth="2.5"
          />
          <path d="M20 51h12" stroke="#c5a467" strokeWidth="3" />
          <path d="M17 11v7" stroke="#fff" strokeWidth="2.5" />
        </>
      ),
    },
    "gamepad-arc": {
      tone: "#e3e6ee",
      art: (
        <>
          <path
            d="M20 19h24q11 1 15 22 3 15-9 13L39 43H25L14 54Q2 56 5 41q4-21 15-22"
            fill="#899db8"
          />
          <path d="M24 16h16" stroke="#c5ad89" strokeWidth="3" />
          <path d="M19 27v12m-6-6h12" stroke="#e5ece8" strokeWidth="4" />
          <circle cx="45" cy="28" r="3.5" fill="#e3c27e" />
          <circle cx="51" cy="35" r="3.5" fill="#c9857f" />
          <circle cx="28" cy="41" r="3" fill="#48607c" />
          <circle cx="37" cy="41" r="3" fill="#48607c" />
          <path
            d="M12 24q4-4 8-3"
            stroke="#c5d3dd"
            strokeWidth="2"
            fill="none"
          />
        </>
      ),
    },
    "geo-mask": {
      tone: "#e5e0ed",
      art: (
        <>
          <path d="m32 6 23 14-4 28-19 12-19-12-4-28Z" fill="#b8a4d0" />
          <path d="m32 6 0 54 19-12 4-28Z" fill="#978cbb" stroke="none" />
          <path
            d="m15 26 14 4-5 6-9-2m34-8-14 4 5 6 9-2"
            fill="#3f4263"
            stroke="none"
          />
          <path d="m32 30-5 12h10z" fill="#dbceE8" stroke="none" />
          <path d="m26 47 6 3 6-3" fill="none" />
          <path d="m17 21 10-8" stroke="#e0d2ed" strokeWidth="2" />
        </>
      ),
    },
    "black-hole": {
      tone: "#dce1e9",
      art: (
        <>
          <circle cx="32" cy="32" r="22" fill="#1d2f45" />
          <ellipse
            cx="32"
            cy="32"
            rx="28"
            ry="10"
            transform="rotate(-22 32 32)"
            fill="none"
            stroke="#c8a578"
            strokeWidth="6"
          />
          <ellipse
            cx="32"
            cy="32"
            rx="28"
            ry="10"
            transform="rotate(-22 32 32)"
            fill="none"
            stroke="#eed9ae"
            strokeWidth="2.5"
          />
          <path
            d="M19 29q-1-23 15-20 14 2 11 17"
            stroke="#e4c89a"
            strokeWidth="3"
            fill="none"
          />
          <circle cx="32" cy="31" r="13" fill="#0b1523" />
          <circle cx="12" cy="18" r="1.6" fill="#e8d9b0" stroke="none" />
          <circle cx="53" cy="47" r="1.6" fill="#e8d9b0" stroke="none" />
          <circle cx="51" cy="13" r="1.2" fill="#c9d6e4" stroke="none" />
          <path
            d="M7 42q20 3 50-22"
            stroke="#f4dfb2"
            strokeWidth="3"
            fill="none"
          />
          <path
            d="M21 48q15 2 24-9"
            stroke="#917d73"
            strokeWidth="1.5"
            fill="none"
          />
        </>
      ),
    },
    "atom-orbit": {
      tone: "#e3e5ee",
      art: (
        <>
          <g fill="none" stroke="#7b9fbe" strokeWidth="2">
            <ellipse cx="32" cy="32" rx="28" ry="10" />
            <ellipse
              cx="32"
              cy="32"
              rx="28"
              ry="10"
              transform="rotate(60 32 32)"
            />
            <ellipse
              cx="32"
              cy="32"
              rx="28"
              ry="10"
              transform="rotate(-60 32 32)"
            />
          </g>
          <circle cx="32" cy="32" r="8" fill="#b3a0d1" />
          <circle cx="29" cy="29" r="2" fill="#eee0ee" stroke="none" />
          <circle cx="57" cy="28" r="4" fill="#e2ba75" />
          <circle cx="20" cy="54" r="3.5" fill="#e2ba75" />
          <circle cx="18" cy="13" r="3" fill="#adc4dc" />
        </>
      ),
    },
    molecule: {
      tone: "#e3e9e0",
      art: (
        <>
          <path
            d="M32 33 14 15m18 18 18-15M32 33l-7 22"
            stroke="#748a93"
            strokeWidth="5"
          />
          <circle cx="14" cy="15" r="10" fill="#8daecc" />
          <circle cx="50" cy="18" r="9" fill="#91b69a" />
          <circle cx="25" cy="55" r="7" fill="#deba79" />
          <circle cx="32" cy="33" r="12" fill="#546c84" />
          <circle cx="28" cy="29" r="3" fill="#d4e1e7" stroke="none" />
          <path
            d="M9 12q2-3 5-2m31 5 4-2"
            stroke="#dce6d4"
            strokeWidth="2.5"
            fill="none"
          />
        </>
      ),
    },
    "binary-bits": {
      tone: "#e4e7e9",
      art: (
        <>
          <rect x="7" y="7" width="50" height="50" rx="12" fill="#3a4d63" />
          <rect x="14" y="14" width="14" height="14" rx="3" fill="#9ac4a9" />
          <rect x="36" y="14" width="14" height="14" rx="3" fill="#657f9c" />
          <rect x="14" y="36" width="14" height="14" rx="3" fill="#6e93b9" />
          <rect x="36" y="36" width="14" height="14" rx="3" fill="#dab979" />
          <path
            d="M21 18v6m20-6h4v6h-4zm-22 22h4v6h-4zm24 0v6"
            stroke="#eef2e4"
            strokeWidth="1.6"
            fill="none"
          />
        </>
      ),
    },
    "server-stack": {
      tone: "#e2e7e9",
      art: (
        <>
          <rect x="11" y="6" width="42" height="52" rx="7" fill="#43576b" />
          {[12, 27, 42].map((y) => (
            <g key={y}>
              <rect x="16" y={y} width="32" height="11" rx="3" fill="#8099ad" />
              <circle cx="22" cy={y + 5.5} r="2" fill="#b9d6a7" />
              <path d={`M29 ${y + 5}h13`} stroke="#354c62" strokeWidth="2" />
            </g>
          ))}
          <path d="M16 9h11" stroke="#9bb2c2" strokeWidth="1.5" />
        </>
      ),
    },
    satellite: {
      tone: "#e1e5ed",
      art: (
        <>
          <g transform="rotate(-25 32 32)">
            <path d="M9 24h13v22H9zm33 0h13v22H42Z" fill="#7699b8" />
            <path
              d="M15 24v22m-6-11h13m26-11v22m-6-11h13"
              stroke="#c6d9df"
              fill="none"
            />
            <rect x="23" y="26" width="18" height="20" rx="4" fill="#c2c6bc" />
            <path d="M32 26V15" strokeWidth="3" />
            <path d="M20 10q12 22 24 0z" fill="#e4e8df" />
            <path d="M32 15V6" stroke="#8b9dad" />
            <circle cx="32" cy="6" r="2" fill="#d1ad6f" />
            <circle cx="32" cy="35" r="3" fill="#536b86" />
          </g>
          <path
            d="M47 7q9 0 11 9M46 12q5 0 7 5"
            stroke="#c9aa73"
            strokeWidth="2"
            fill="none"
          />
        </>
      ),
    },
    crystal: {
      tone: "#e2e6ef",
      art: (
        <>
          <path d="m32 4 17 15-4 33-13 9-13-9-4-33Z" fill="#98bbd8" />
          <path d="m32 4-6 23 6 34 6-34z" fill="#d5e9ed" />
          <path
            d="m15 19 11 8-7 25m30-33-11 8 7 25"
            fill="none"
            stroke="#668cB2"
          />
          <path
            d="m26 11-6 8 5 4"
            stroke="#eff9f2"
            strokeWidth="2"
            fill="none"
          />
          <path d="m10 41 3 5m38-5-2 5" stroke="#b0ccdd" strokeWidth="2" />
        </>
      ),
    },
    "energy-core": {
      tone: "#e7e4dc",
      art: (
        <>
          <circle cx="32" cy="32" r="24" fill="#3e5269" />
          <circle
            cx="32"
            cy="32"
            r="18"
            fill="#53647c"
            stroke="#b6c7d2"
            strokeWidth="2"
          />
          <circle cx="32" cy="32" r="11" fill="#dcaf65" />
          <circle cx="32" cy="32" r="6" fill="#f6e5ac" stroke="none" />
          <circle cx="29" cy="29" r="2" fill="#fff6d7" stroke="none" />
          <path
            d="M32 3v10m0 38v10M3 32h10m38 0h10"
            stroke="#8c9aaa"
            strokeWidth="3"
          />
          <path d="m16 15 3 3m26 26 3 3" stroke="#e0bd79" strokeWidth="2" />
        </>
      ),
    },
    hologram: {
      tone: "#dce9ec",
      art: (
        <>
          <path d="M10 52h44l4 7H6Z" fill="#506d84" />
          <path d="m32 7-21 41h42Z" fill="#8bc4d3" fillOpacity=".7" />
          <path d="M32 7v41h21Z" fill="#b9e4e3" stroke="none" />
          <path
            d="M17 36h30m-24-12h18M17 49l-2 5m17-5v5m15-5 2 5"
            stroke="#dbf5ec"
            strokeWidth="1.5"
          />
          <path d="m26 20 5-8" stroke="#f2ffff" strokeWidth="2" />
        </>
      ),
    },
    "quantum-loop": {
      tone: "#e6e1ed",
      art: (
        <>
          <ellipse
            cx="24"
            cy="32"
            rx="15"
            ry="22"
            transform="rotate(20 24 32)"
            fill="none"
            stroke="#a697cc"
            strokeWidth="5"
          />
          <ellipse
            cx="40"
            cy="32"
            rx="15"
            ry="22"
            transform="rotate(-20 40 32)"
            fill="none"
            stroke="#7aadc6"
            strokeWidth="5"
          />
          <circle cx="32" cy="32" r="6" fill="#e1be7e" />
          <circle cx="32" cy="32" r="2.4" fill="#8a6a34" stroke="none" />
          <circle cx="32" cy="12" r="2.5" fill="#7aadc6" />
          <circle cx="32" cy="52" r="2.5" fill="#a697cc" />
          <circle cx="13" cy="32" r="2" fill="#bfa8dd" stroke="none" />
          <circle cx="51" cy="32" r="2" fill="#8fc0d6" stroke="none" />
        </>
      ),
    },
    "mono-m": {
      tone: "#e1e6ed",
      art: (
        <>
          <rect x="7" y="7" width="50" height="50" rx="14" fill="#415b78" />
          <path
            d="M19 44V21l13 12 13-12v23"
            fill="none"
            stroke="#e8eef0"
            strokeWidth="6"
          />
          <path d="M16 12h12" stroke="#839fbb" strokeWidth="2.5" />
          <path d="M49 43v5" stroke="#718eaa" strokeWidth="2" />
        </>
      ),
    },
    meteor: {
      tone: "#e7e3dc",
      art: (
        <>
          <path d="m40 23-33 34 23-9-2 12 25-32" fill="#d2a368" />
          <path
            d="M40 29 17 50l20-9"
            stroke="#f2d18c"
            strokeWidth="3"
            fill="none"
          />
          <path d="m47 9 9 6 4 11-5 13-13 4-12-8-2-12 6-10Z" fill="#96a6b8" />
          <circle cx="41" cy="21" r="5" fill="#6d8097" />
          <circle cx="51" cy="30" r="4" fill="#71859b" />
          <circle cx="39" cy="33" r="2.5" fill="#71859b" />
          <path
            d="m39 13 6-1 6 4"
            stroke="#d2dde3"
            strokeWidth="2.5"
            fill="none"
          />
        </>
      ),
    },
  };
