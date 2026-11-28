// Original local profile art. All forty legacy subjects and stable IDs retained.
import type { AvatarPresetId } from "@muse-code-desktop/domain/profile";
import type { en } from "./locales/en.js";
import { CharacterCanvas, CHARACTER_DRAWINGS } from "./avatar-drawings.js";
import { LEGACY_DRAWINGS } from "./legacy-avatar-drawings.js";
export const AVATAR_CATEGORIES = [
  "all",
  "characters",
  "animals",
  "insects",
  "robots",
  "aliens",
  "science",
  "tools",
] as const;
export type AvatarCategory = (typeof AVATAR_CATEGORIES)[number];
export const AVATAR_META: Record<
  AvatarPresetId,
  { name: string; description: string; category: AvatarCategory }
> = {
  "bolt-bot": {
    name: "Bolt",
    description: "Square robot with a lightning bolt",
    category: "robots",
  },
  "disc-bot": {
    name: "Disc",
    description: "Round robot with one big eye",
    category: "robots",
  },
  astro: {
    name: "Astro",
    description: "Astronaut helmet with a star visor",
    category: "characters",
  },
  explorer: {
    name: "Explorer",
    description: "Traveler with a wide-brim hat",
    category: "characters",
  },
  navigator: {
    name: "Navigator",
    description: "Sailor with a striped collar",
    category: "characters",
  },
  "pixel-fox": {
    name: "Fenn",
    description: "Geometric fox with tall ears",
    category: "characters",
  },
  "round-friend": {
    name: "Orb",
    description: "Round smiling face",
    category: "characters",
  },
  "tri-guide": {
    name: "Tri",
    description: "Triangle guide with keen eyes",
    category: "characters",
  },
  "hex-helper": {
    name: "Hex",
    description: "Hexagon helper with a calm smile",
    category: "characters",
  },
  "orbit-pal": {
    name: "Orbit",
    description: "Small planet with a ring",
    category: "characters",
  },
  "wave-mate": {
    name: "Wavi",
    description: "Wave rider with a cheerful grin",
    category: "characters",
  },
  "star-scout": {
    name: "Stella",
    description: "Star scout with a red scarf",
    category: "characters",
  },
  "code-brackets": {
    name: "Brackets",
    description: "Code brackets with a slash",
    category: "tools",
  },
  "terminal-caret": {
    name: "Prompt",
    description: "Terminal screen with a caret",
    category: "tools",
  },
  "ai-node": {
    name: "Node",
    description: "Network node with satellites",
    category: "tools",
  },
  "circuit-chip": {
    name: "Chip",
    description: "Circuit chip with gold pins",
    category: "tools",
  },
  "cube-pal": {
    name: "Cube",
    description: "Isometric cube with one eye",
    category: "tools",
  },
  "layers-stack": {
    name: "Layers",
    description: "Three stacked layers",
    category: "tools",
  },
  "database-drum": {
    name: "Base",
    description: "Database drum with eyes",
    category: "tools",
  },
  "cloud-drift": {
    name: "Cloud",
    description: "Drift cloud with a bolt",
    category: "tools",
  },
  "rocket-dash": {
    name: "Rocket",
    description: "Red rocket lifting off",
    category: "tools",
  },
  "compass-rose": {
    name: "Compass",
    description: "Compass rose pointing north",
    category: "tools",
  },
  "shield-check": {
    name: "Shield",
    description: "Green shield with a check",
    category: "tools",
  },
  "flask-lab": {
    name: "Flask",
    description: "Lab flask with bubbles",
    category: "tools",
  },
  "book-open": {
    name: "Book",
    description: "Open book with lines",
    category: "tools",
  },
  "doc-scroll": {
    name: "Doc",
    description: "Document with a gold line",
    category: "tools",
  },
  "gamepad-arc": {
    name: "Pad",
    description: "Gamepad arc with buttons",
    category: "tools",
  },
  "geo-mask": {
    name: "Mask",
    description: "Hexagonal geometric mask",
    category: "tools",
  },
  "black-hole": {
    name: "Singular",
    description: "Black hole with a bright ring",
    category: "science",
  },
  "atom-orbit": {
    name: "Atom",
    description: "Nucleus with orbiting electrons",
    category: "science",
  },
  molecule: {
    name: "Molecule",
    description: "Bonded molecular cluster",
    category: "science",
  },
  "binary-bits": {
    name: "Bits",
    description: "Binary block pattern",
    category: "science",
  },
  "server-stack": {
    name: "Server",
    description: "Rack server with lit slots",
    category: "science",
  },
  satellite: {
    name: "Satellite",
    description: "Orbiter with a signal dish",
    category: "science",
  },
  crystal: {
    name: "Crystal",
    description: "Faceted geometric crystal",
    category: "science",
  },
  "energy-core": {
    name: "Reactor",
    description: "Contained energy core",
    category: "science",
  },
  hologram: {
    name: "Hologram",
    description: "Projected light pyramid",
    category: "science",
  },
  "quantum-loop": {
    name: "Quantum",
    description: "Interlocking quantum loops",
    category: "science",
  },
  "mono-m": {
    name: "Monogram",
    description: "Minimal M identity tile",
    category: "science",
  },
  meteor: {
    name: "Meteor",
    description: "Streaking meteor with a trail",
    category: "science",
  },
  cat: {
    name: "Cat",
    description: "Cat",
    category: "animals",
  },
  tiger: {
    name: "Tiger",
    description: "Tiger",
    category: "animals",
  },
  lion: {
    name: "Lion",
    description: "Lion",
    category: "animals",
  },
  duck: {
    name: "Duck",
    description: "Duck",
    category: "animals",
  },
  rabbit: {
    name: "Rabbit",
    description: "Rabbit",
    category: "animals",
  },
  elephant: {
    name: "Elephant",
    description: "Elephant",
    category: "animals",
  },
  mouse: {
    name: "Mouse",
    description: "Mouse",
    category: "animals",
  },
  dog: {
    name: "Dog",
    description: "Dog",
    category: "animals",
  },
  crocodile: {
    name: "Crocodile",
    description: "Crocodile",
    category: "animals",
  },
  hippopotamus: {
    name: "Hippopotamus",
    description: "Hippopotamus",
    category: "animals",
  },
  falcon: {
    name: "Falcon",
    description: "Falcon",
    category: "animals",
  },
  eagle: {
    name: "Eagle",
    description: "Eagle",
    category: "animals",
  },
  goose: {
    name: "Goose",
    description: "Goose",
    category: "animals",
  },
  dove: {
    name: "Dove",
    description: "Dove",
    category: "animals",
  },
  seagull: {
    name: "Seagull",
    description: "Seagull",
    category: "animals",
  },
  fish: {
    name: "Fish",
    description: "Fish",
    category: "animals",
  },
  whale: {
    name: "Whale",
    description: "Whale",
    category: "animals",
  },
  shark: {
    name: "Shark",
    description: "Shark",
    category: "animals",
  },
  crab: {
    name: "Crab",
    description: "Crab",
    category: "animals",
  },
  shrimp: {
    name: "Shrimp",
    description: "Shrimp",
    category: "animals",
  },
  butterfly: {
    name: "Butterfly",
    description: "Butterfly",
    category: "insects",
  },
  dragonfly: {
    name: "Dragonfly",
    description: "Dragonfly",
    category: "insects",
  },
  bee: {
    name: "Bee",
    description: "Bee",
    category: "insects",
  },
  ladybug: {
    name: "Ladybug",
    description: "Ladybug",
    category: "insects",
  },
  mantis: {
    name: "Praying mantis",
    description: "Praying mantis",
    category: "insects",
  },
  ant: {
    name: "Ant",
    description: "Ant",
    category: "insects",
  },
  "companion-bot": {
    name: "Round companion bot",
    description: "Round companion bot",
    category: "robots",
  },
  "workshop-bot": {
    name: "Workshop bot",
    description: "Workshop bot",
    category: "robots",
  },
  "rover-bot": {
    name: "Exploration rover",
    description: "Exploration rover",
    category: "robots",
  },
  "orbital-bot": {
    name: "Single-eye orbital bot",
    description: "Single-eye orbital bot",
    category: "robots",
  },
  "service-bot": {
    name: "Antenna service bot",
    description: "Antenna service bot",
    category: "robots",
  },
  "astronaut-bot": {
    name: "Astronaut robot",
    description: "Astronaut robot",
    category: "robots",
  },
  "alien-explorer": {
    name: "Round-headed explorer",
    description: "Round-headed explorer",
    category: "aliens",
  },
  "alien-three-eye": {
    name: "Three-eyed friend",
    description: "Three-eyed friend",
    category: "aliens",
  },
  "alien-long-ear": {
    name: "Long-eared visitor",
    description: "Long-eared visitor",
    category: "aliens",
  },
  "alien-navigator": {
    name: "Antenna navigator",
    description: "Antenna navigator",
    category: "aliens",
  },
  "alien-aquatic": {
    name: "Aquatic alien",
    description: "Aquatic alien",
    category: "aliens",
  },
  "alien-crystal": {
    name: "Crystal alien",
    description: "Crystal alien",
    category: "aliens",
  },
  "alien-scientist": {
    name: "Tentacled scientist",
    description: "Tentacled scientist",
    category: "aliens",
  },
  "alien-traveler": {
    name: "Helmeted traveler",
    description: "Helmeted traveler",
    category: "aliens",
  },
};
const LABELS: Record<AvatarPresetId, keyof typeof en> = {
  "bolt-bot": "avatarBoltBot",
  "disc-bot": "avatarDiscBot",
  astro: "avatarAstro",
  explorer: "avatarExplorer",
  navigator: "avatarNavigator",
  "pixel-fox": "avatarPixelFox",
  "round-friend": "avatarRoundFriend",
  "tri-guide": "avatarTriGuide",
  "hex-helper": "avatarHexHelper",
  "orbit-pal": "avatarOrbitPal",
  "wave-mate": "avatarWaveMate",
  "star-scout": "avatarStarScout",
  "code-brackets": "avatarCodeBrackets",
  "terminal-caret": "avatarTerminalCaret",
  "ai-node": "avatarAiNode",
  "circuit-chip": "avatarCircuitChip",
  "cube-pal": "avatarCubePal",
  "layers-stack": "avatarLayersStack",
  "database-drum": "avatarDatabaseDrum",
  "cloud-drift": "avatarCloudDrift",
  "rocket-dash": "avatarRocketDash",
  "compass-rose": "avatarCompassRose",
  "shield-check": "avatarShieldCheck",
  "flask-lab": "avatarFlaskLab",
  "book-open": "avatarBookOpen",
  "doc-scroll": "avatarDocScroll",
  "gamepad-arc": "avatarGamepadArc",
  "geo-mask": "avatarGeoMask",
  "black-hole": "avatarBlackHole",
  "atom-orbit": "avatarAtomOrbit",
  molecule: "avatarMolecule",
  "binary-bits": "avatarBinaryBits",
  "server-stack": "avatarServerStack",
  satellite: "avatarSatellite",
  crystal: "avatarCrystal",
  "energy-core": "avatarEnergyCore",
  hologram: "avatarHologram",
  "quantum-loop": "avatarQuantumLoop",
  "mono-m": "avatarMonoM",
  meteor: "avatarMeteor",
  cat: "avatarCat",
  tiger: "avatarTiger",
  lion: "avatarLion",
  duck: "avatarDuck",
  rabbit: "avatarRabbit",
  elephant: "avatarElephant",
  mouse: "avatarMouse",
  dog: "avatarDog",
  crocodile: "avatarCrocodile",
  hippopotamus: "avatarHippopotamus",
  falcon: "avatarFalcon",
  eagle: "avatarEagle",
  goose: "avatarGoose",
  dove: "avatarDove",
  seagull: "avatarSeagull",
  fish: "avatarFish",
  whale: "avatarWhale",
  shark: "avatarShark",
  crab: "avatarCrab",
  shrimp: "avatarShrimp",
  butterfly: "avatarButterfly",
  dragonfly: "avatarDragonfly",
  bee: "avatarBee",
  ladybug: "avatarLadybug",
  mantis: "avatarMantis",
  ant: "avatarAnt",
  "companion-bot": "avatarCompanionBot",
  "workshop-bot": "avatarWorkshopBot",
  "rover-bot": "avatarRoverBot",
  "orbital-bot": "avatarOrbitalBot",
  "service-bot": "avatarServiceBot",
  "astronaut-bot": "avatarAstronautBot",
  "alien-explorer": "avatarAlienExplorer",
  "alien-three-eye": "avatarAlienThreeEye",
  "alien-long-ear": "avatarAlienLongEar",
  "alien-navigator": "avatarAlienNavigator",
  "alien-aquatic": "avatarAlienAquatic",
  "alien-crystal": "avatarAlienCrystal",
  "alien-scientist": "avatarAlienScientist",
  "alien-traveler": "avatarAlienTraveler",
};
const DRAWINGS = { ...LEGACY_DRAWINGS, ...CHARACTER_DRAWINGS };
export function avatarName(id: AvatarPresetId, t: typeof en): string {
  return t[LABELS[id]] ?? t.avatarBoltBot;
}
export function AvatarArt({
  id,
  size = 40,
}: {
  id: AvatarPresetId;
  size?: number;
}): JSX.Element {
  const safeId = Object.hasOwn(AVATAR_META, id) ? id : "bolt-bot";
  const entry = DRAWINGS[safeId] ?? LEGACY_DRAWINGS["bolt-bot"]!;
  return (
    <CharacterCanvas
      size={size}
      tone={entry.tone}
      label={AVATAR_META[safeId].name + ": " + AVATAR_META[safeId].description}
    >
      {entry.art}
    </CharacterCanvas>
  );
}
