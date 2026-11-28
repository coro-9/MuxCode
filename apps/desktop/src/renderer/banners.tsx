import { useId } from "react";
import type { BannerPresetId } from "@muse-code-desktop/domain/profile";
import type { en } from "./locales/en.js";
import { BANNER_DRAWINGS } from "./banner-drawings.js";
export const BANNER_META: Record<
  BannerPresetId,
  { name: string; description: string }
> = {
  singularity: {
    name: "Singularity",
    description: "Black hole with a luminous ring",
  },
  "event-horizon": {
    name: "Event Horizon",
    description: "Curved light distortion in dark space",
  },
  "neutron-star": {
    name: "Neutron Star",
    description: "Bright stellar core with energy beams",
  },
  "deep-nebula": {
    name: "Deep Nebula",
    description: "Gas-cloud abstraction with stars",
  },
  orbital: {
    name: "Orbital",
    description: "Abstract planet with orbital lines",
  },
  "quantum-field": {
    name: "Quantum Field",
    description: "Particles over a connected wave field",
  },
  "neural-lattice": {
    name: "Neural Lattice",
    description: "Connected neural node graph",
  },
  "circuit-core": {
    name: "Circuit Core",
    description: "Traces leading to a central core",
  },
  "energy-reactor": {
    name: "Energy Reactor",
    description: "Contained energy core with rings",
  },
  "photon-wave": {
    name: "Photon Wave",
    description: "Smooth luminous energy wave",
  },
  "data-stream": {
    name: "Data Stream",
    description: "Restrained digital data lanes",
  },
  "holographic-grid": {
    name: "Holographic Grid",
    description: "Perspective technical grid",
  },
  "stellar-map": {
    name: "Stellar Map",
    description: "Constellation coordinate chart",
  },
  "particle-tunnel": {
    name: "Particle Tunnel",
    description: "Particles converging into depth",
  },
  "cyber-geometry": {
    name: "Cyber Geometry",
    description: "Clean futuristic geometric planes",
  },
  "minimal-void": {
    name: "Minimal Void",
    description: "Dark field with one accent light",
  },
  "silicon-city": {
    name: "Silicon City",
    description: "Silicon City — original static science-fiction composition",
  },
  "aurora-arc": {
    name: "Aurora Arc",
    description: "Aurora Arc — original static science-fiction composition",
  },
  "magnetic-flux": {
    name: "Magnetic Flux",
    description: "Magnetic Flux — original static science-fiction composition",
  },
  "supernova-shell": {
    name: "Supernova Shell",
    description:
      "Supernova Shell — original static science-fiction composition",
  },
  "qubit-chamber": {
    name: "Qubit Chamber",
    description: "Qubit Chamber — original static science-fiction composition",
  },
  "cosmic-equations": {
    name: "Cosmic Equations",
    description:
      "Cosmic Equations — original static science-fiction composition",
  },
  "orbital-station": {
    name: "Orbital Station",
    description:
      "Orbital Station — original static science-fiction composition",
  },
  "quantum-garden": {
    name: "Quantum Garden",
    description: "Quantum Garden — original static science-fiction composition",
  },
};
const LABELS: Record<BannerPresetId, keyof typeof en> = {
  singularity: "bannerSingularity",
  "event-horizon": "bannerEventHorizon",
  "neutron-star": "bannerNeutronStar",
  "deep-nebula": "bannerDeepNebula",
  orbital: "bannerOrbital",
  "quantum-field": "bannerQuantumField",
  "neural-lattice": "bannerNeuralLattice",
  "circuit-core": "bannerCircuitCore",
  "energy-reactor": "bannerEnergyReactor",
  "photon-wave": "bannerPhotonWave",
  "data-stream": "bannerDataStream",
  "holographic-grid": "bannerHolographicGrid",
  "stellar-map": "bannerStellarMap",
  "particle-tunnel": "bannerParticleTunnel",
  "cyber-geometry": "bannerCyberGeometry",
  "minimal-void": "bannerMinimalVoid",
  "silicon-city": "bannerSiliconCity",
  "aurora-arc": "bannerAuroraArc",
  "magnetic-flux": "bannerMagneticFlux",
  "supernova-shell": "bannerSupernovaShell",
  "qubit-chamber": "bannerQubitChamber",
  "cosmic-equations": "bannerCosmicEquations",
  "orbital-station": "bannerOrbitalStation",
  "quantum-garden": "bannerQuantumGarden",
};
export function bannerName(id: BannerPresetId, t: typeof en): string {
  return t[LABELS[id]] ?? t.bannerMinimalVoid;
}
export function BannerArt({ id }: { id: BannerPresetId }): JSX.Element {
  const uid = "banner-" + useId().replace(/:/g, "");
  const safeId = Object.hasOwn(BANNER_META, id) ? id : "minimal-void";
  return (
    <svg
      viewBox="0 0 800 200"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label={
        BANNER_META[safeId].name + ": " + BANNER_META[safeId].description
      }
      focusable="false"
    >
      {BANNER_DRAWINGS[safeId]!(uid)}
    </svg>
  );
}
