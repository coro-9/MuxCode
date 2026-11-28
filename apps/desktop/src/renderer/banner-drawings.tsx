import type { ReactNode } from "react";
// Static local compositions on an 800×200 artboard. Every paint reference is instance scoped.
export function SpaceField({
  uid,
  color = "#476aab",
  children,
}: {
  uid: string;
  color?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <>
      <defs>
        <radialGradient id={`${uid}-field`} cx="68%" cy="45%" r="70%">
          <stop stopColor={color} stopOpacity=".5" />
          <stop offset="1" stopColor="#070d19" />
        </radialGradient>
        <linearGradient id={`${uid}-light`}>
          <stop stopColor="#6ecbdc" />
          <stop offset=".48" stopColor="#effdff" />
          <stop offset="1" stopColor="#bb9cee" />
        </linearGradient>
        <radialGradient id={`${uid}-glow`}>
          <stop stopColor="#f4e7c4" stopOpacity=".8" />
          <stop offset=".22" stopColor="#d79563" stopOpacity=".5" />
          <stop offset="1" stopColor="#785890" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="800" height="200" fill="#070d19" />
      <rect width="800" height="200" fill={`url(#${uid}-field)`} />
      <g fill="#dae6f4" opacity=".65">
        {[
          [39, 32],
          [111, 71],
          [170, 19],
          [242, 56],
          [319, 30],
          [379, 157],
          [438, 20],
          [570, 31],
          [692, 64],
          [740, 28],
          [765, 149],
          [674, 174],
          [216, 133],
        ].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 1.6 : 0.9} />
        ))}
      </g>
      {children}
      <path d="M0 172q160-25 295 28H0Z" fill="#070d19" opacity=".7" />
    </>
  );
}
export const BANNER_DRAWINGS: Record<string, (uid: string) => ReactNode> = {
  "event-horizon": (uid) => (
    <SpaceField uid={uid} color="#334978">
      <ellipse cx="530" cy="100" rx="186" ry="110" fill={`url(#${uid}-glow)`} />
      <g transform="rotate(17 530 100)" fill="none">
        <path
          d="M235 108q165 0 204-24c3-116 186-94 172 18q55 21 189 1"
          stroke="#709bab"
          strokeWidth="12"
          opacity=".3"
        />
        <path
          d="M235 108q165 0 204-24c3-116 186-94 172 18q55 21 189 1"
          stroke={`url(#${uid}-light)`}
          strokeWidth="3"
        />
        <path d="M210 120q158 11 228-20" stroke="#658298" strokeWidth="1" />
      </g>
      <circle cx="525" cy="93" r="50" fill="#030812" />
      <path
        d="M335 85q173 48 370 7-127 57-279 21"
        fill="none"
        stroke="#bddce4"
        strokeWidth="3"
      />
      <path
        d="M365 101q158 21 285 8"
        fill="none"
        stroke="#6f91ad"
        strokeWidth="7"
        opacity=".5"
      />
    </SpaceField>
  ),
  "neutron-star": (uid) => (
    <SpaceField uid={uid} color="#27455d">
      <defs>
        <radialGradient id={`${uid}-star`}>
          <stop stopColor="#fff" />
          <stop offset=".15" stopColor="#c6f2ff" />
          <stop offset=".42" stopColor="#5ba9c9" stopOpacity=".65" />
          <stop offset="1" stopColor="#305f92" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g transform="rotate(-18 521 103)">
        <path
          d="M521 97 506-40h30zM521 108l-15 140h30z"
          fill="#8bd9e9"
          opacity=".3"
        />
        <path d="M521-20v240" stroke="#e4fbff" strokeWidth="2.5" />
        <ellipse
          cx="521"
          cy="103"
          rx="122"
          ry="29"
          stroke="#6699b9"
          strokeWidth="2"
          fill="none"
        />
        <ellipse
          cx="521"
          cy="103"
          rx="100"
          ry="15"
          stroke="#bbdef1"
          strokeWidth="1.5"
          fill="none"
        />
      </g>
      <circle cx="521" cy="103" r="89" fill={`url(#${uid}-star)`} />
      <circle cx="521" cy="103" r="13" fill="#f7ffff" />
      <path
        d="M378 85q-22 20-4 43m281-54q24 32-3 54"
        fill="none"
        stroke="#41637d"
      />
    </SpaceField>
  ),
  "deep-nebula": (uid) => (
    <SpaceField uid={uid} color="#493866">
      <defs>
        <linearGradient id={`${uid}-cloud`} x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#273c57" />
          <stop offset=".5" stopColor="#9b789b" />
          <stop offset="1" stopColor="#708dae" />
        </linearGradient>
      </defs>
      <path
        d="M129 153q61-82 178-58 3-75 130-50 20-64 138-20 79-29 225 8v113q-143-6-220 33-131-10-172-1-168-38-279-25"
        fill={`url(#${uid}-cloud)`}
        opacity=".4"
      />
      <path
        d="M193 164q70-54 154-42-2-56 105-45 17-61 125-30 74-25 169 5-140-10-194 18-91-9-91 28-89-4-104 43-108-12-164 23"
        fill="#b698ad"
        opacity=".35"
      />
      <path
        d="M292 200q37-94 123-91 78 23 66 91m64 0q-27-97 45-143 48-18 50 7-64 17-59 78l11 58"
        fill="#10182c"
        opacity=".72"
      />
      <g fill="#f3e8e4">
        <circle cx="506" cy="63" r="3" />
        <circle cx="685" cy="130" r="2" />
        <path d="M506 52v22m-11-11h22" opacity=".6" />
      </g>
    </SpaceField>
  ),
  orbital: (uid) => (
    <SpaceField uid={uid} color="#2f4d71">
      <defs>
        <radialGradient id={`${uid}-planet`} cx="25%" cy="25%">
          <stop stopColor="#c0d9df" />
          <stop offset=".4" stopColor="#699bbd" />
          <stop offset="1" stopColor="#182a44" />
        </radialGradient>
      </defs>
      <ellipse
        cx="520"
        cy="108"
        rx="205"
        ry="53"
        transform="rotate(-15 520 108)"
        stroke="#ad927f"
        strokeWidth="1.5"
        fill="none"
      />
      <ellipse
        cx="520"
        cy="108"
        rx="148"
        ry="37"
        transform="rotate(-15 520 108)"
        stroke="#76849b"
        fill="none"
      />
      <circle cx="520" cy="96" r="62" fill={`url(#${uid}-planet)`} />
      <path
        d="M314 140q163 34 392-84"
        stroke="#d5bea0"
        strokeWidth="3"
        fill="none"
      />
      <path
        d="M474 73q43 18 92 10m-92 7q40 18 91 10"
        stroke="#97bfd0"
        opacity=".2"
        fill="none"
      />
      <circle cx="689" cy="66" r="9" fill="#d8ddd7" />
      <circle cx="320" cy="148" r="4" fill="#bca282" />
    </SpaceField>
  ),
  "quantum-field": (uid) => (
    <SpaceField uid={uid} color="#304b63">
      <g fill="none" stroke="#5b8d98" opacity=".45">
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <path
            key={n}
            d={`M190 ${148 + n * 7}Q320 ${20 + n * 14} 450 ${113 + n * 5}T800 ${92 + n * 9}`}
          />
        ))}
        {[300, 400, 500, 600, 700].map((x, i) => (
          <path key={x} d={`M${x - 85} 200Q${x + 65} 135 ${x} ${33 + i * 8}`} />
        ))}
      </g>
      <path
        d="M256 114Q360 26 463 107t307-14"
        stroke={`url(#${uid}-light)`}
        strokeWidth="2.5"
        fill="none"
      />
      <g fill="#d8e4db" stroke="#82bcc3">
        {[
          [291, 91],
          [395, 71],
          [477, 119],
          [574, 142],
          [683, 110],
        ].map(([x, y], i) => (
          <g key={i}>
            <circle cx={x} cy={y} r="5" />
            <circle cx={x} cy={y} r="13" fill="none" opacity=".4" />
          </g>
        ))}
      </g>
      <path
        d="M463 25v139m-34-57h68"
        stroke="#a0b7bc"
        opacity=".4"
        strokeDasharray="3 5"
      />
    </SpaceField>
  ),
  "neural-lattice": (uid) => (
    <SpaceField uid={uid} color="#4b3e63">
      <g fill="none" stroke="#68758f">
        <path d="m210 61 114 27 72-62 125 43 95-34 97 68-99 60-119-10-97 28-74-93-89 74m89-74 171 65 26-84 93 94M210 61l25 101m89-74 190-19m-118-43 2 155m123-112 192 34m-218 50 121-118" />
        <path
          d="m324 88 119 11 78-30m-78 30 52 54m-52-54-45 82m45-82 173 64"
          stroke="#b8a6cf"
          strokeWidth="2"
        />
      </g>
      <g fill="#ab9ac6" stroke="#d8c8e3">
        {[
          [210, 61],
          [324, 88],
          [396, 26],
          [521, 69],
          [616, 35],
          [713, 103],
          [614, 163],
          [495, 153],
          [398, 181],
          [235, 162],
        ].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 6 : 3.5} />
        ))}
      </g>
      <circle cx="443" cy="99" r="24" fill="#4c405d" stroke="#dac3b1" />
      <circle cx="443" cy="99" r="11" fill="#ecd9bb" />
      <path
        d="M431 91q9-10 17-3"
        stroke="#fff7da"
        strokeWidth="2"
        fill="none"
      />
    </SpaceField>
  ),
  "circuit-core": (uid) => (
    <SpaceField uid={uid} color="#234b5c">
      <g stroke="#458496" fill="none" strokeWidth="2">
        {[0, 1, 2, 3, 4].map((n) => (
          <g key={n}>
            <path
              d={`M${175 + n * 30} 0v${28 + n * 17}h${100 - n * 8}l35 35H449`}
            />
            <path
              d={`M${775 - n * 23} 200v-${25 + n * 17}h-${98 - n * 6}l-35-35H554`}
            />
          </g>
        ))}
        <path d="M230 159h150l42-33h28m126-71h62l37-28h120" />
      </g>
      <path
        d="m455 57 59-14 57 27v76l-65 22-51-32Z"
        fill="#18394a"
        stroke="#92c5c5"
        strokeWidth="2"
      />
      <path d="m455 57 51 23 65-10m-65 10v88" fill="none" stroke="#5f9caf" />
      <path d="m470 62 43-10 35 17-43 12Z" fill="#bad8cf" />
      <path d="m479 63 30-7 23 10-28 8Z" fill="#45838e" />
      <g fill="#bfd8c8">
        {[270, 322, 375, 670, 718].map((x, i) => (
          <circle
            key={x}
            cx={x}
            cy={i < 3 ? 45 + i * 17 : 155 - (i - 3) * 20}
            r="3"
          />
        ))}
      </g>
    </SpaceField>
  ),
  "energy-reactor": (uid) => (
    <SpaceField uid={uid} color="#4c423e">
      <circle cx="514" cy="99" r="110" fill={`url(#${uid}-glow)`} />
      <path
        d="m399 38 62-30h107l67 30 0 123-67 31H461l-62-31Z"
        fill="#121e2c"
        stroke="#626c75"
      />
      <g fill="none">
        <circle
          cx="514"
          cy="99"
          r="72"
          stroke="#839499"
          strokeWidth="7"
          strokeDasharray="95 15 30 15"
        />
        <circle cx="514" cy="99" r="58" stroke="#d3ae77" strokeWidth="2" />
        <circle cx="514" cy="99" r="43" stroke="#7e715e" strokeWidth="9" />
        <path
          d="M514 11v28m0 121v28M426 99h29m120 0h29"
          stroke="#d4b281"
          strokeWidth="3"
        />
      </g>
      <circle cx="514" cy="99" r="35" fill={`url(#${uid}-glow)`} />
      <circle cx="514" cy="99" r="16" fill="#f3db9b" />
      <circle cx="510" cy="94" r="5" fill="#fff5cc" />
      <path d="M179 141h143l47-36h28m240-6h163" stroke="#615d52" fill="none" />
      <path d="M190 151h126" stroke="#b49d75" />
    </SpaceField>
  ),
  "photon-wave": (uid) => (
    <SpaceField uid={uid} color="#394367">
      <path
        d="M140 127C288-9 402 197 540 95S730 12 830 83"
        stroke="#867ca8"
        strokeWidth="28"
        opacity=".18"
        fill="none"
      />
      <path
        d="M90 146C275-19 401 199 539 94S729 12 835 86"
        stroke={`url(#${uid}-light)`}
        strokeWidth="5"
        fill="none"
      />
      <path
        d="M160 162C306 24 407 225 548 116S738 37 830 99"
        stroke="#6eaabd"
        strokeWidth="1.5"
        fill="none"
      />
      <path
        d="M167 106C330 3 393 181 527 76S739-10 808 47"
        stroke="#a292b4"
        strokeWidth="1"
        fill="none"
      />
      <circle cx="543" cy="92" r="10" fill="#e9f9ef" />
      <circle
        cx="543"
        cy="92"
        r="21"
        stroke="#d2e8e2"
        fill="none"
        opacity=".4"
      />
      <path d="M230 167h38m378-143h47" stroke="#53637b" />
    </SpaceField>
  ),
  "data-stream": (uid) => (
    <SpaceField uid={uid} color="#224c60">
      <path
        d="M232 26 672 9 788 142 336 192Z"
        fill="#173343"
        stroke="#446c80"
      />
      <g fill="none" strokeWidth="2">
        {[0, 1, 2, 3, 4].map((n) => (
          <g key={n}>
            <path
              d={`M${260 + n * 20} ${48 + n * 25}l420 -24`}
              stroke="#3d6177"
              strokeWidth="8"
            />
            <path
              d={`M${274 + n * 20} ${48 + n * 25}l${83 + n * 18} -${5 + n}`}
              stroke={n % 2 ? "#a3c8ac" : "#88c2d3"}
              strokeWidth="5"
            />
            <path
              d={`M${443 + n * 26} ${38 + n * 25}l65 -4`}
              stroke="#b8a688"
            />
            <circle cx={390 + n * 28} cy={40 + n * 25} r="3" fill="#eff5e5" />
          </g>
        ))}
      </g>
      <path
        d="M220 141h-36l-34 29h-82M725 34h75"
        stroke="#578598"
        fill="none"
      />
      <path
        d="m636 22 19 5-12 9"
        stroke="#bfdce0"
        strokeWidth="1.5"
        fill="none"
      />
    </SpaceField>
  ),
  "holographic-grid": (uid) => (
    <SpaceField uid={uid} color="#244955">
      <path d="M127 188 484 78 800 175" fill="#153041" />
      <g stroke="#396c80" fill="none">
        {[140, 240, 340, 440, 540, 640, 740].map((x) => (
          <path key={x} d={`M${x} 200 484 78`} />
        ))}
        {[96, 114, 140, 173].map((y) => (
          <path key={y} d={`M${484 - (y - 78) * 4} ${y}H800`} />
        ))}
      </g>
      <path
        d="m484 21-54 34v79l54 34 54-34V55Z"
        fill="#71aabd"
        fillOpacity=".12"
        stroke="#a1ced2"
      />
      <path
        d="m430 55 54 33 54-33m-54 33v80m0-147v67"
        stroke="#92bccc"
        strokeDasharray="4 5"
        fill="none"
      />
      <ellipse cx="484" cy="156" rx="73" ry="17" stroke="#8bb6bc" fill="none" />
      <path d="M414 182h142" stroke="#d0e3d9" strokeWidth="2" />
      <circle cx="484" cy="88" r="6" fill="#c5e6df" />
    </SpaceField>
  ),
  "stellar-map": (uid) => (
    <SpaceField uid={uid} color="#253754">
      <g stroke="#607181" fill="none" opacity=".5">
        <circle cx="510" cy="96" r="71" />
        <ellipse cx="510" cy="96" rx="121" ry="77" />
        <path d="M348 96h324M510 0v196" strokeDasharray="2 6" />
      </g>
      <path
        d="m284 79 69 53 92-95 61 64 103-44 83 75-117 37-69-68-73 65"
        stroke="#9faab7"
        strokeWidth="1.5"
        fill="none"
      />
      <g fill="#e2ddd0">
        {[
          [284, 79],
          [353, 132],
          [445, 37],
          [506, 101],
          [609, 57],
          [692, 132],
          [575, 169],
          [433, 166],
        ].map(([x, y], i) => (
          <g key={i}>
            <circle cx={x} cy={y} r={i === 3 ? 5 : 2.5} />
            <circle
              cx={x}
              cy={y}
              r="9"
              fill="none"
              stroke="#79879b"
              strokeWidth=".6"
            />
          </g>
        ))}
      </g>
      <path
        d="M210 23h80m-80 7h37m460 144h60m-16-10v22"
        stroke="#818b93"
        strokeWidth="1"
      />
    </SpaceField>
  ),
  "particle-tunnel": (uid) => (
    <SpaceField uid={uid} color="#3a385d">
      <g transform="translate(516 100)" fill="none">
        {[0, 1, 2, 3, 4].map((n) => (
          <ellipse
            key={n}
            rx={30 + n * n * 14}
            ry={17 + n * n * 8}
            stroke={n % 2 ? "#a18eac" : "#638aa6"}
            strokeWidth={1 + n * 0.4}
            opacity={1 - n * 0.12}
          />
        ))}
        {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((a) => (
          <path
            key={a}
            d="M30 0h380"
            transform={`rotate(${a})`}
            stroke="#6e7594"
            opacity=".4"
          />
        ))}
      </g>
      <ellipse
        cx="516"
        cy="100"
        rx="25"
        ry="14"
        fill="#172238"
        stroke="#c4b8d1"
      />
      <g fill="#e8d4cc">
        {[
          [270, 45],
          [316, 157],
          [595, 61],
          [625, 144],
          [688, 25],
          [708, 181],
        ].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={2 + i * 0.4} />
        ))}
      </g>
      <path
        d="m287 56 29 10m354 81 39 17m-145-132 20-9"
        stroke="#c7b1c5"
        strokeWidth="2"
      />
    </SpaceField>
  ),
  "cyber-geometry": (uid) => (
    <SpaceField uid={uid} color="#30354e">
      <path
        d="m381 23 103 17 65 97-104 49-97-96Z"
        fill="#4f667e"
        stroke="#8e9fae"
      />
      <path d="m381 23 64 163 39-146Z" fill="#76879b" />
      <path d="m484 40-39 146 104-49Z" fill="#33465e" />
      <path d="m549 137 73-111 97 62-46 99Z" fill="#5e566e" stroke="#a49aae" />
      <path d="m622 26 51 161 46-99Z" fill="#82768d" />
      <path d="m622 26-73 111 124 50Z" fill="#473e57" />
      <path d="m259 139 64-54 38 76-83 25Z" fill="#527c86" stroke="#97b6b5" />
      <path
        d="m275 38 44 0 0 42-44 0z"
        stroke="#66768c"
        fill="none"
        transform="rotate(30 297 59)"
      />
      <path d="M248 194h471" stroke="#b0a8a6" opacity=".4" />
    </SpaceField>
  ),
  "aurora-arc": (uid) => (
    <SpaceField uid={uid} color="#254944">
      <defs>
        <linearGradient id={`${uid}-aurora`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#91c9bd" stopOpacity="0" />
          <stop offset=".7" stopColor="#9ecdc0" stopOpacity=".6" />
          <stop offset="1" stopColor="#b5a3ce" stopOpacity=".15" />
        </linearGradient>
      </defs>
      <path
        d="M149 0h611v22Q614 123 499 60T149 149Z"
        fill={`url(#${uid}-aurora)`}
      />
      <path
        d="M159 144q196-160 330-83T765 20"
        stroke="#9bd4b8"
        strokeWidth="2"
        fill="none"
      />
      {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
        <path
          key={i}
          d={`M${265 + i * 43} ${91 - Math.sin(i * 0.5) * 35}q-4-51 25-95`}
          stroke="#91b4ad"
          opacity=".18"
          fill="none"
        />
      ))}
      <path
        d="m0 186 93-21 87 22 83-26 98 26 133-30 98 18 119-28 89 24v29H0Z"
        fill="#081321"
      />
    </SpaceField>
  ),
  "magnetic-flux": (uid) => (
    <SpaceField uid={uid} color="#384359">
      <g fill="none">
        {[0, 1, 2, 3, 4].map((i) => (
          <path
            key={i}
            d={`M421 106C${355 - i * 26} ${65 - i * 29} ${672 + i * 26} ${65 - i * 29} 607 106C${664 + i * 26} ${145 + i * 29} ${357 - i * 26} ${145 + i * 29} 421 106`}
            stroke={i % 2 ? "#af95a2" : "#73aab8"}
            opacity={1 - i * 0.15}
            strokeWidth="1.5"
          />
        ))}
      </g>
      <path d="M421 92h78v28h-78z" fill="#b58b8b" stroke="#d9b0ad" />
      <path d="M529 92h78v28h-78z" fill="#6d98b1" stroke="#b1ced8" />
      <path d="M431 98h57m50 0h57" stroke="#e3d7cd" />
      <path d="m376 61 6 9-11-1m281 73-6-9 11 1" stroke="#c0c1c2" fill="none" />
    </SpaceField>
  ),
  "supernova-shell": (uid) => (
    <SpaceField uid={uid} color="#4a3c53">
      <ellipse cx="534" cy="100" rx="143" ry="96" fill={`url(#${uid}-glow)`} />
      <g transform="translate(534 100)" fill="none">
        {[0, 1, 2, 3].map((i) => (
          <path
            key={i}
            d="M-93-13q-24-33 18-41-4-35 37-30 26-38 51-6 40-25 52 11 47-7 38 29 42 16 8 44 20 39-24 44-8 44-46 23-25 33-52-1-39 13-43-21-35-4-27-34Z"
            transform={`scale(${0.68 + i * 0.16}) rotate(${i * 17})`}
            stroke={i % 2 ? "#bd90a0" : "#dcad91"}
            opacity={0.8 - i * 0.12}
            strokeWidth="2"
          />
        ))}
      </g>
      <circle cx="534" cy="100" r="8" fill="#f8e9c9" />
      <path d="M534 77v46m-23-23h46" stroke="#e5d3b5" strokeWidth="1" />
      <path d="m340 62 54 17m299 82-43-20" stroke="#705c71" fill="none" />
    </SpaceField>
  ),
  "qubit-chamber": (uid) => (
    <SpaceField uid={uid} color="#2a4356">
      <path d="M364 177V35l151-24 151 24v142" fill="#142534" stroke="#607a8b" />
      <path
        d="m364 35 151 39 151-39m-151 39v116"
        fill="none"
        stroke="#31566b"
      />
      <g fill="none">
        {[0, 1, 2].map((i) => (
          <g key={i}>
            <ellipse
              cx="515"
              cy={43 + i * 40}
              rx={66 - i * 10}
              ry="15"
              stroke="#a0b4b2"
              strokeWidth="2"
            />
            <path
              d={`M${452 + i * 10} ${43 + i * 40}v32m${126 - i * 20} -32v32`}
              stroke="#b6a486"
              strokeWidth="3"
            />
          </g>
        ))}
      </g>
      <path d="M492 117v30l23 12 23-12v-30" fill="#59677a" stroke="#c9b88e" />
      <circle cx="515" cy="138" r="9" fill="#adcfcc" />
      <ellipse
        cx="515"
        cy="138"
        rx="17"
        ry="6"
        fill="none"
        stroke="#e2d4ad"
        transform="rotate(-30 515 138)"
      />
      <path d="M346 185h338" stroke="#7793a2" strokeWidth="3" />
    </SpaceField>
  ),
  "cosmic-equations": (uid) => (
    <SpaceField uid={uid} color="#313d54">
      <g stroke="#8097a7" fill="none" opacity=".6">
        <path d="M314 151H704M501 36v145" />
        <path d="M339 143q80 1 140-54t185-22" strokeWidth="2" />
        <circle cx="546" cy="91" r="31" />
        <path d="m546 60 44 41-61 16Z" />
      </g>
      <g fill="#c4c9c4" fontFamily="Georgia, serif" fontSize="19">
        <text x="297" y="51">
          E = ℏω
        </text>
        <text x="594" y="45">
          ψ(t)
        </text>
        <text x="351" y="108">
          ∂ψ / ∂t
        </text>
        <text x="608" y="143">
          ∫ |ψ|² dx = 1
        </text>
      </g>
      <circle cx="546" cy="91" r="4" fill="#efdbb9" />
      <path
        d="M241 174h100m349-110h58"
        stroke="#778091"
        strokeDasharray="3 5"
      />
    </SpaceField>
  ),
  "orbital-station": (uid) => (
    <SpaceField uid={uid} color="#314d66">
      <path d="M295 200q237-105 505-54v54" fill="#3a5b74" />
      <path
        d="M295 200q237-105 505-54"
        stroke="#a0c4ce"
        strokeWidth="3"
        fill="none"
      />
      <g transform="rotate(-12 508 95)">
        <ellipse
          cx="508"
          cy="95"
          rx="107"
          ry="51"
          fill="none"
          stroke="#90a1ad"
          strokeWidth="10"
        />
        <ellipse
          cx="508"
          cy="95"
          rx="103"
          ry="46"
          fill="none"
          stroke="#d5d6c8"
          strokeWidth="2"
        />
        <path d="M401 95h214m-107-51v102" stroke="#7b929f" strokeWidth="5" />
        <path
          d="M324 76h92v38h-92zm276 0h92v38h-92Z"
          fill="#44657e"
          stroke="#a4b5bf"
        />
        <path
          d="M345 77v36m22-36v36m23-36v36m232-36v36m23-36v36m23-36v36M324 95h91m185 0h91"
          stroke="#91afbd"
        />
        <rect
          x="485"
          y="81"
          width="46"
          height="28"
          rx="7"
          fill="#d0c7ae"
          stroke="#4f677e"
        />
        <circle cx="508" cy="95" r="8" fill="#65869b" />
        <path d="M502 90h6" stroke="#e7e7d1" />
      </g>
    </SpaceField>
  ),
  "quantum-garden": (uid) => (
    <SpaceField uid={uid} color="#294940">
      <path d="M177 179q250-54 551-13" stroke="#576f6a" fill="none" />
      <g stroke="#8fa99a" fill="none">
        {[
          [343, 151, 69],
          [431, 162, 105],
          [532, 146, 88],
          [624, 166, 96],
          [707, 150, 55],
        ].map(([x, y, h], i) => (
          <g key={i}>
            <path
              d={`M${x} ${y}q-8-${h! / 2} 0-${h}m0 ${h! / 2}q-22-29-32-18m31 30q30-20 33-41`}
            />
            <ellipse
              cx={x}
              cy={y! - h!}
              rx="18"
              ry="9"
              transform={`rotate(${i * 23} ${x} ${y! - h!})`}
              stroke="#b8b1c6"
            />
            <circle cx={x} cy={y! - h!} r="5" fill="#cbd7b0" />
            <path
              d={`M${x! - 30} ${y! - h! / 2 - 18}q2-15 15-10-1 14-15 10m${x! + 30} ${y! - h! / 2 - 10}q14-18 15-2-9 9-15 2`}
              fill="#567e71"
            />
          </g>
        ))}
      </g>
      <ellipse
        cx="527"
        cy="177"
        rx="170"
        ry="11"
        fill="#8bbaa1"
        opacity=".08"
      />
    </SpaceField>
  ),
  singularity: (uid) => (
    <SpaceField uid={uid} color="#544367">
      <ellipse cx="502" cy="103" rx="205" ry="116" fill={`url(#${uid}-glow)`} />
      <g transform="rotate(-9 502 100)" fill="none">
        <ellipse
          cx="502"
          cy="102"
          rx="173"
          ry="37"
          stroke="#91513f"
          strokeWidth="16"
          opacity=".6"
        />
        <ellipse
          cx="502"
          cy="102"
          rx="174"
          ry="32"
          stroke="#e3a978"
          strokeWidth="4"
        />
        <ellipse
          cx="502"
          cy="102"
          rx="167"
          ry="27"
          stroke="#fff2ca"
          strokeWidth="2"
        />
        <path
          d="M444 98c-20-97 126-97 116 0"
          stroke="#edc098"
          strokeWidth="7"
        />
        <path
          d="M447 96c-17-87 116-87 110 0"
          stroke="#fff3d7"
          strokeWidth="2"
        />
      </g>
      <circle cx="502" cy="98" r="45" fill="#03060d" />
      <path
        d="M335 126q162-9 331-50-77 54-164 51-91 18-167-1Z"
        fill="#e6ad7e"
      />
      <path
        d="M343 124q166 2 310-45"
        stroke="#fff4d5"
        strokeWidth="3"
        fill="none"
      />
      <path
        d="M431 115q69 47 144-3"
        stroke="#8c6362"
        strokeWidth="1.5"
        fill="none"
      />
    </SpaceField>
  ),
  "silicon-city": (uid) => (
    <SpaceField uid={uid} color="#254b67">
      <path d="M170 191 510 86 795 183" stroke="#396a80" fill="none" />
      <g fill="#122b40" stroke="#528da6" strokeWidth="1.4">
        {[
          [332, 85, 46, 71],
          [402, 53, 45, 86],
          [466, 80, 52, 90],
          [534, 24, 45, 119],
          [601, 69, 49, 81],
          [675, 100, 32, 66],
        ].map(([x, y, w, h], i) => (
          <g key={i}>
            <path d={`M${x} ${y + 12}l${w} -12 20 12v${h}l-${w} 16 -20-14z`} />
            <path
              d={`M${x + w} ${y}v${h + 16}m-${w} -${h + 4} 20 12 ${w}-12`}
              fill="none"
            />
            <path
              d={`M${x + 7} ${y + 28}l${w - 8}-8m-${w - 8} 22 ${w - 8}-8m-${w - 8} 22 ${w - 8}-8`}
              stroke={i === 3 ? "#f1cf91" : "#74c8d4"}
            />
          </g>
        ))}
      </g>
      <path
        d="M231 162h52l36 19h110l37-15h83l28 12h94m-502-42h64l29 18h50"
        stroke="#60b0bd"
        strokeWidth="2"
        fill="none"
      />
      <circle cx="558" cy="22" r="3" fill="#fff0c8" />
      <path d="M558 17v-10m-5 10h10" stroke="#fff0c8" />
    </SpaceField>
  ),
  "minimal-void": (uid) => (
    <SpaceField uid={uid} color="#192438">
      <path
        d="M275 160Q490 82 725 99"
        stroke="#42526a"
        strokeWidth=".8"
        fill="none"
      />
      <circle
        cx="566"
        cy="83"
        r="29"
        fill="#111c2d"
        stroke="#60748c"
        strokeWidth="1"
      />
      <path
        d="M558 55a29 29 0 0 1 36 29"
        stroke="#d3e3ee"
        strokeWidth="1.8"
        fill="none"
      />
      <circle cx="642" cy="72" r="2.5" fill="#e1eaf4" />
      <path d="M535 163h63" stroke="#567187" strokeWidth="1" />
    </SpaceField>
  ),
};
