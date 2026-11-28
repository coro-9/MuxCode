// Reusable accessible primitives (V3 §05/§07). One consistent 16px stroke
// icon family (currentColor); Button/IconButton/Menu/Dialog/Drawer/Search
// share the overlay controller rules: outside pointerdown closes transient
// overlays, Escape closes the topmost only, focus returns to the trigger.
// Nonmodal menus never trap focus or claim aria-modal; only Dialog does.

import {
  createElement,
  createContext,
  useContext,
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  closeSubtree,
  dismissTopmost,
  openOverlay,
  restoreFocus,
  type OverlayId,
  type OverlayStack,
} from './overlay.js';
import { placePopover, type AnchorRect } from './place-popover.js';

// ── Icons: one stroke family, 16px viewBox, currentColor ──

export type IconName =
  | 'm'
  | 'plus'
  | 'search'
  | 'kebab'
  | 'x'
  | 'check'
  | 'copy'
  | 'refresh'
  | 'thumbs-up'
  | 'thumbs-down'
  | 'stop'
  | 'chevron-down'
  | 'chevron-up'
  | 'chevron-back'
  | 'gear'
  | 'pin'
  | 'archive'
  | 'command'
  | 'send'
  | 'paperclip'
  | 'alert'
  | 'folder'
  | 'message'
  | 'user'
  | 'eye'
  | 'cpu'
  | 'shield'
  | 'card'
  | 'info'
  | 'code'
  | 'terminal'
  | 'globe'
  | 'cube'
  | 'layers'
  | 'book'
  | 'database'
  | 'spark'
  | 'flask'
  | 'puzzle'
  | 'gamepad'
  | 'camera'
  | 'wrench'
  | 'chart'
  | 'blocks'
  | 'activity'
  | 'focus'
  | 'minimize'
  | 'palette'
  | 'message-plus'
  | 'gauge'
  | 'logout'
  | 'server'
  | 'package'
  | 'mobile'
  | 'desktop'
  | 'bot'
  | 'brain'
  | 'file-text'
  | 'pen-tool'
  | 'rocket'
  | 'git-branch'
  | 'bell'
  | 'power'
  | 'login'
  | 'arrow-up'
  | 'bug'
  | 'bolt'
  | 'lock'
  | 'cloud'
  | 'star'
  // Pinned Lucide geometries (lucide-static, ISC license) — official 24×24
  // node markup verbatim; rendered from LUCIDE24 below, never PATHS.
  | 'cable'
  | 'search-check'
  | 'wallet-cards'
  | 'settings-2'
  | 'link-2'
  | 'circle-question-mark'
  | 'message-square-plus'
  | 'panel-left'
  | 'circle-check'
  | 'circle-alert'
  | 'circle-minus'
  | 'triangle-alert'
  // Pinned Tabler Outline geometries (tabler-icons v3.46.0, MIT) — official
  // 24×24 node markup verbatim; rendered from TABLER24 below, never PATHS.
  // beta.13.12: rail-toggle pair + the four project-identity glyphs.
  | 'sidebar-collapse'
  | 'sidebar-expand'
  | 'proj-git-branch'
  | 'proj-world'
  | 'proj-device-mobile'
  | 'proj-bug';

const PATHS: Record<IconName, string> = {
  // Original M product mark (geometric, no brand scraping).
  m: 'M2.5 13.5v-11l5 8 5-8v11',
  plus: 'M8 3v10M3 8h10',
  search: 'M7 12.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5L14 14',
  kebab: 'M8 4.5h.01M8 8h.01M8 11.5h.01',
  x: 'M4 4l8 8M12 4l-8 8',
  check: 'M3 8.5l3.2 3.2L13 5',
  copy: 'M5.5 5.5h7v7h-7zM10.5 3.5h-7v5',
  refresh: 'M13 6a5 5 0 1 0 .2 4M13 2.5V6H9.5',
  'thumbs-up': 'M5.5 13.5h-3v-7h3M5.5 6.5l3-4c.8-1 2 .5 1.5 2l-.5 2h3c1 0 1.5.5 1.2 1.5l-1.2 4.5c-.2.7-.7 1-1.5 1h-5.5z',
  'thumbs-down': 'M5.5 2.5h-3v7h3M5.5 9.5l3 4c.8 1 2-.5 1.5-2l-.5-2h3c1 0 1.5-.5 1.2-1.5l-1.2-4.5c-.2-.7-.7-1-1.5-1h-5.5z',
  stop: 'M4.5 4.5h7v7h-7z',
  'chevron-down': 'M4 6l4 4 4-4',
  'chevron-up': 'M4 10l4-4 4 4',
  'panel-left': 'M2.5 3.5h11v9h-11zM6 3.5v9',
  'chevron-back': 'M10 4L6 8l4 4',
  gear: 'M8 10.2A2.2 2.2 0 1 0 8 5.8a2.2 2.2 0 0 0 0 4.4zM8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1',
  pin: 'M9.5 2.5l4 4-2 .5-1.5 4-2-2-2.5 3-.5-.5 3-2.5-2-2 4-1.5z',
  archive: 'M2.5 3.5h11v3h-11zM4 6.5V13.5h8V6.5M6.5 9h3',
  command: 'M6 6V4.5A1.5 1.5 0 0 0 4.5 3h-.5v2M10 10v1.5a1.5 1.5 0 0 0 1.5 1.5H12v-2M6 6H4.5A1.5 1.5 0 0 0 3 7.5V8h3M10 10h1.5A1.5 1.5 0 0 0 13 8.5V8h-3M6 6v4M10 10V6M6 10h4',
  send: 'M3 8l10-5-5 10-2-3.5zM8 9.5L13 3',
  paperclip: 'M11.5 7.5l-4.7 4.7a2.1 2.1 0 0 1-3-3L9.5 3.5a3.5 3.5 0 0 1 5 5L8 14.5',
  alert: 'M8 2.5L14.5 13.5h-13zM8 6.5v3.5M8 12h.01',
  folder: 'M2.5 4.5a1 1 0 0 1 1-1h3l1.5 2h4.5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z',
  message: 'M2.5 3.5h11v8h-7l-2.5 2v-2H2.5z',
  user: 'M8 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 13.5a5 5 0 0 1 10 0',
  eye: 'M2 8s2.5-4.2 6-4.2S14 8 14 8s-2.5 4.2-6 4.2S2 8 2 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  cpu: 'M5.5 5.5h5v5h-5zM6.5 2.5v3M9.5 2.5v3M6.5 11v2.5M9.5 11v2.5M2.5 6.5h3M2.5 9.5h3M10.5 6.5h3M10.5 9.5h3',
  shield: 'M8 2.5l4.5 1.8v3.9c0 2.9-1.9 4.8-4.5 5.3-2.6-.5-4.5-2.4-4.5-5.3V4.3zM6 8l1.5 1.5L10 7',
  card: 'M2.5 4.5h11v7h-11zM2.5 6.5h11M4.5 10h3',
  info: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM8 7.5v4M8 4.8h.01',
  code: 'M5.5 5L3 8l2.5 3M10.5 5L13 8l-2.5 3M9 3.5l-2 9',
  terminal: 'M2.5 4h11v8h-11zM5 6.8l2 2-2 2M8.5 10.5H11',
  globe: 'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM8 2.5c-1.8 0-3 2.5-3 5.5s1.2 5.5 3 5.5 3-2.5 3-5.5-1.2-5.5-3-5.5zM2.7 8h10.6',
  cube: 'M8 2.5l5 2.8v5.4L8 13.5l-5-2.8V5.3zM3 5.3l5 2.8 5-2.8M8 8.1v5.4',
  layers: 'M8 2.5l5.5 3L8 8.5 2.5 5.5zM3.5 8.5L8 11l4.5-2.5M3.5 11.5L8 14l4.5-2.5',
  book: 'M4 2.5h5.5A1.5 1.5 0 0 1 11 4v9.5H5.5A1.5 1.5 0 0 1 4 12zM4 12h7',
  database: 'M4.5 4.3a3.5 1.3 0 1 0 7 0 3.5 1.3 0 1 0-7 0M4.5 4.3v7.4a3.5 1.3 0 0 0 7 0V4.3M4.5 8a3.5 1.3 0 0 0 7 0',
  spark: 'M8 2.5l1.2 4.3 4.3 1.2-4.3 1.2L8 13.5 6.8 9.2 2.5 8l4.3-1.2z',
  flask: 'M6.5 2.5h3M7 2.5V6l-3.5 6a1 1 0 0 0 .9 1.5h7.2a1 1 0 0 0 .9-1.5L9 6V2.5M5.2 10h5.6',
  puzzle: 'M6.5 2.5h3v2.6h2.9v3h-2.4a1.2 1.2 0 0 0-1.2 1.2v2.4h-2.6V9.3a1.2 1.2 0 0 0-1.2-1.2H2.6v-3h2.7a1.2 1.2 0 0 0 1.2-1.2z',
  gamepad: 'M4.5 5.5h7a3 3 0 0 1 3 3v1.8a1.6 1.6 0 0 1-2.7 1.1L11 10.5H5l-.8.9a1.6 1.6 0 0 1-2.7-1.1V8.5a3 3 0 0 1 3-3zM5 8h2M6 7v2M10.6 7.8h.01M11.8 9.2h.01',
  camera: 'M2.5 5.5h2.8l1-1.5h3.4l1 1.5h2.8v7h-11zM8 11a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z',
  wrench: 'M10.5 3a3.2 3.2 0 0 0-4.2 4.2L3 10.5l2.5 2.5 3.3-3.3A3.2 3.2 0 0 0 13 5.5L11 7.5 8.5 5z',
  chart: 'M2.5 13.5h11M4.5 11V8M8 11V5M11.5 11V7',
  // UX3 action/project glyphs: original 16px stroke companions in the local
  // family (round caps, currentColor). Semantics follow the approved Lucide
  // mapping (SOURCE_MAP.md); paths are independently drawn, not copied.
  blocks: 'M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5V7H9zM2.5 9H7v4.5H2.5zM9 9h4.5v4.5H9z',
  activity: 'M2.5 8h2.8l1.5-3.8 2.9 7.6 1.5-3.8h2.3',
  focus: 'M2.5 6V4.5a2 2 0 0 1 2-2H6M10 2.5h1.5a2 2 0 0 1 2 2V6M13.5 10v1.5a2 2 0 0 1-2 2H10M6 13.5H4.5a2 2 0 0 1-2-2V10M8 8h.01',
  minimize: 'M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3M3 3l3.5 3.5M13 13l-3.5-3.5',
  palette: 'M8 13.5a5.5 5.5 0 1 1 .9-10.9 2.4 2.4 0 0 0 2.1 2.4v1.2a1 1 0 0 1-1 1H8.5a1.2 1.2 0 0 0-.5 2.3zM5.5 6.3h.01M8 5.3h.01M10.5 6.8h.01',
  'message-plus': 'M2.5 3.5h11v7h-6L5 12.5v-2H2.5zM11 5v3M9.5 6.5h3',
  gauge: 'M2.5 12a5.5 5.5 0 0 1 11 0M8 12l2.5-4M2 12h12',
  logout: 'M9.5 3.5H4v9h5.5M6.5 8H13M11 5.5L13.5 8 11 10.5',
  login: 'M6.5 3.5H12v9H6.5M3 8h9.5M6.5 5.5L9 8l-2.5 2.5',
  server: 'M2.5 3.5h11v4h-11zM2.5 8.5h11v4h-11zM5 5.5h.01M5 10.5h.01',
  package: 'M8 2.5l5 2.5v6L8 13.5 3 11V5zM3 5l5 2.5L13 5M8 7.5v6',
  mobile: 'M5.5 2.5h5v11h-5zM7 12.5h2',
  desktop: 'M2.5 3.5h11v7h-11zM6 13.5h4M8 10.5v3',
  bot: 'M4.5 6.5h7V12h-7zM6 6.5V4.5M10 6.5V4.5M6.5 9.3h.01M9.5 9.3h.01M2.5 8.5v2.5M13.5 8.5v2.5',
  brain: 'M8 3v10M8 5.3A2 2 0 0 0 5.9 3.9a2.2 2.2 0 0 0-2.4 2.3 2.2 2.2 0 0 0 .4 3.9 2 2 0 0 0 3 1.6 2 2 0 0 0 1.1 1.3M8 5.3a2 2 0 0 1 2.1-1.4 2.2 2.2 0 0 1 2.4 2.3 2.2 2.2 0 0 1-.4 3.9 2 2 0 0 1-3 1.6 2 2 0 0 1-1.1 1.3',
  'file-text': 'M4 2.5h4.5L11 5v8.5H4zM8.5 2.5V5H11M6 8h4M6 10.5h4',
  'pen-tool': 'M11 2.5l2.5 2.5-6.8 6.8-3.2.7.7-3.2zM9.5 4l2.5 2.5',
  rocket: 'M8 2.5c2 1.5 2.8 3.8 2.5 6.5L8 11.5 5.5 9C5.2 6.3 6 4 8 2.5zM5.5 9L3.5 11.5 5 12l1.5-1.5M10.5 9l2 2.5-1.5.5L9.5 10.5M7 13.5c.5-1 1-1.5 1-1.5s.5.5 1 1.5',
  'git-branch': 'M5 2.8h.01M11 5.2h.01M5 13.2h.01M5 2.8v10.4M11 5.2V8a2 2 0 0 1-2 2H5',
  bell: 'M4.5 10.5h7l-1-2V6.5a2.5 2.5 0 0 0-5 0V8.5zM7 12.5a1 1 0 0 0 2 0',
  power: 'M8 2.5V8M5 4.5a4.5 4.5 0 1 0 6 0',
  // MUX-04 execution + favorites glyphs: original 16px stroke companions.
  // arrow-up: the compact send affordance (Lucide ArrowUp equivalent).
  'arrow-up': 'M8 13.5v-11M4.5 6.5L8 3l3.5 3.5',
  // star: favorite toggle; filled via fill="currentColor" when active.
  star: 'M8 2.3l1.9 3.8 4.2.6-3 3 .7 4.2-3.8-2-3.8 2 .7-4.2-3-3 4.2-.6z',
  // Project-picker additions in the existing original 16px stroke family.
  bug: 'M5 6h6v4a3 3 0 0 1-6 0zM6 6V4h4v2M6 4L4.5 2.5M10 4l1.5-1.5M2.5 6.5L5 8M11 8l2.5-1.5M2 10h3M11 10h3M3 13l2.5-1M10.5 12l2.5 1M8 7v5',
  bolt: 'M9 2L3.5 9H7l-1 5 6.5-8H9z',
  lock: 'M4 7h8v6.5H4zM5.5 7V5a2.5 2.5 0 0 1 5 0v2M8 9.5v1.5',
  cloud: 'M4.5 12.5a3 3 0 0 1-.4-6A4 4 0 0 1 12 6a3.3 3.3 0 0 1-.5 6.5z',
  // Pinned Lucide names render from LUCIDE24 (Icon prefers it); PATHS still
  // requires an entry per IconName, so these are unreachable fallbacks.
  cable: '',
  'search-check': '',
  'wallet-cards': '',
  'settings-2': '',
  'link-2': '',
  'circle-question-mark': '',
  'message-square-plus': '',
  'circle-check': '',
  'circle-alert': '',
  'circle-minus': '',
  'triangle-alert': '',
  // Pinned Tabler names render from TABLER24 (Icon prefers it); PATHS still
  // requires an entry per IconName, so these are unreachable fallbacks.
  'sidebar-collapse': '',
  'sidebar-expand': '',
  'proj-git-branch': '',
  'proj-world': '',
  'proj-device-mobile': '',
  'proj-bug': '',
};

// @license lucide-static - ISC (https://lucide.dev) — exact official 24×24
// node markup, pinned for Plugins (Cable), Inspect (SearchCheck),
// Usage & Billing (WalletCards), Settings (Settings2), Connections (Link2),
// Help (CircleQuestionMark). Stroke geometry is the Lucide default (2px).
const LUCIDE24: Partial<Record<IconName, readonly JSX.Element[]>> = {
  cable: [
    <path key="1" d="M17 19a1 1 0 0 1-1-1v-2a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2a1 1 0 0 1-1 1z" />,
    <path key="2" d="M17 21v-2" />,
    <path key="3" d="M19 14V6.5a1 1 0 0 0-7 0v11a1 1 0 0 1-7 0V10" />,
    <path key="4" d="M21 21v-2" />,
    <path key="5" d="M3 5V3" />,
    <path key="6" d="M4 10a2 2 0 0 1-2-2V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2a2 2 0 0 1-2 2z" />,
    <path key="7" d="M7 5V3" />,
  ],
  'search-check': [
    <path key="1" d="m8 11 2 2 4-4" />,
    <circle key="2" cx="11" cy="11" r="8" />,
    <path key="3" d="m21 21-4.3-4.3" />,
  ],
  'wallet-cards': [
    <path key="1" d="M3 11h3.75a2 2 0 0 1 1.6.8l.45.6a4 4 0 0 0 6.4 0l.45-.6a2 2 0 0 1 1.6-.8H21" />,
    <path key="2" d="M3 7h18" />,
    <rect key="3" x="3" y="3" width="18" height="18" rx="2" />,
  ],
  'settings-2': [
    <path key="1" d="M14 17H5" />,
    <path key="2" d="M19 7h-9" />,
    <circle key="3" cx="17" cy="17" r="3" />,
    <circle key="4" cx="7" cy="7" r="3" />,
  ],
  'link-2': [
    <path key="1" d="M9 17H7A5 5 0 0 1 7 7h2" />,
    <path key="2" d="M15 7h2a5 5 0 1 1 0 10h-2" />,
    <line key="3" x1="8" x2="16" y1="12" y2="12" />,
  ],
  'circle-question-mark': [
    <circle key="1" cx="12" cy="12" r="10" />,
    <path key="2" d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />,
    <path key="3" d="M12 17h.01" />,
  ],
  // beta.12.9: official Lucide MessageSquarePlus (lucide-static v1.46.0, ISC)
  // for the fixed New Chat action — exact node markup, unmodified.
  'message-square-plus': [
    <path key="1" d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />,
    <path key="2" d="M12 8v6" />,
    <path key="3" d="M9 11h6" />,
  ],
  // beta.12.9 plugin status glyphs (official Lucide, ISC): supplemental
  // color + shape on the status chip — the text badge stays authoritative.
  'circle-check': [
    <circle key="1" cx="12" cy="12" r="10" />,
    <path key="2" d="m16 9-5.5 5.5L8 12" />,
  ],
  'circle-alert': [
    <circle key="1" cx="12" cy="12" r="10" />,
    <line key="2" x1="12" x2="12" y1="8" y2="12" />,
    <line key="3" x1="12" x2="12.01" y1="16" y2="16" />,
  ],
  'circle-minus': [
    <circle key="1" cx="12" cy="12" r="10" />,
    <path key="2" d="M8 12h8" />,
  ],
  'triangle-alert': [
    <path key="1" d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />,
    <path key="2" d="M12 9v4" />,
    <path key="3" d="M12 17h.01" />,
  ],
};

// @license tabler-icons v3.46.0 - MIT (https://tabler.io/icons,
// github.com/tabler/tabler-icons, Copyright (c) 2020-2026 Paweł Kuna).
// Exact official Outline node markup, pinned for the beta.13.12 header
// rail-toggle pair and the four project-identity glyphs. Source SVGs and
// SHA-256 provenance: evidence/muxcode-beta13-12-ui-muxbot/BRAND_ASSET_PROVENANCE.md.
// Geometry unmodified; size and stroke-width are documented rendering
// attributes (toggle 22px/1.25, picker cells 20px/1.75).
const TABLER24: Partial<Record<IconName, readonly JSX.Element[]>> = {
  // layout-sidebar-left-collapse — shown while the rail is EXPANDED; the
  // button's action collapses it (inward arrow).
  'sidebar-collapse': [
    <path key="1" d="M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -12" />,
    <path key="2" d="M9 4v16" />,
    <path key="3" d="M15 10l-2 2l2 2" />,
  ],
  // layout-sidebar-left-expand — shown while the rail is COLLAPSED; the
  // button's action expands it (outward arrow).
  'sidebar-expand': [
    <path key="1" d="M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -12" />,
    <path key="2" d="M9 4v16" />,
    <path key="3" d="M14 10l2 2l-2 2" />,
  ],
  // git-branch — project identity id `git` (reference row 1 col 4).
  'proj-git-branch': [
    <path key="1" d="M5 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" />,
    <path key="2" d="M5 6a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" />,
    <path key="3" d="M15 6a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" />,
    <path key="4" d="M7 8l0 8" />,
    <path key="5" d="M9 18h6a2 2 0 0 0 2 -2v-5" />,
    <path key="6" d="M14 14l3 -3l3 3" />,
  ],
  // world — project identity id `web` + legacy id `globe` (row 2 col 2).
  'proj-world': [
    <path key="1" d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0" />,
    <path key="2" d="M3.6 9h16.8" />,
    <path key="3" d="M3.6 15h16.8" />,
    <path key="4" d="M11.5 3a17 17 0 0 0 0 18" />,
    <path key="5" d="M12.5 3a17 17 0 0 1 0 18" />,
  ],
  // device-mobile — project identity id `mobile` (row 2 col 4).
  'proj-device-mobile': [
    <path key="1" d="M6 5a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2v-14" />,
    <path key="2" d="M11 4h2" />,
    <path key="3" d="M12 17v.01" />,
  ],
  // bug — project identity id `bug` (row 3 col 1).
  'proj-bug': [
    <path key="1" d="M9 9v-1a3 3 0 0 1 6 0v1" />,
    <path key="2" d="M8 9h8a6 6 0 0 1 1 3v3a5 5 0 0 1 -10 0v-3a6 6 0 0 1 1 -3" />,
    <path key="3" d="M3 13l4 0" />,
    <path key="4" d="M17 13l4 0" />,
    <path key="5" d="M12 20l0 -6" />,
    <path key="6" d="M4 19l3.35 -2" />,
    <path key="7" d="M20 19l-3.35 -2" />,
    <path key="8" d="M4 7l3.75 2.4" />,
    <path key="9" d="M20 7l-3.75 2.4" />,
  ],
};

export function Icon({
  name,
  size = 16,
  label,
  flipRtl = false,
  filled = false,
  strokeWidth,
}: {
  name: IconName;
  size?: number;
  /** Accessible label; omit for purely decorative icons (aria-hidden). */
  label?: string;
  /** Mirror the glyph in RTL (directional chevrons). */
  flipRtl?: boolean;
  /** Fill the glyph (favorite-active star); stroke otherwise. */
  filled?: boolean;
  /** Documented rendering attribute only (Tabler allows adjusting stroke);
   * geometry is never altered. Defaults: Lucide 2, local family 1.75. */
  strokeWidth?: number;
}): JSX.Element {
  const lucide = LUCIDE24[name];
  const nodes = lucide ?? TABLER24[name];
  return (
    <span
      className={flipRtl ? 'icon icon-flip' : 'icon'}
      aria-hidden={label === undefined ? true : undefined}
      role={label === undefined ? undefined : 'img'}
      aria-label={label}
    >
      <svg
        width={size}
        height={size}
        viewBox={nodes ? '0 0 24 24' : '0 0 16 16'}
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={strokeWidth ?? (lucide ? 2 : 1.75)}
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        {nodes ?? <path d={PATHS[name]} />}
      </svg>
    </span>
  );
}

/** Product M mark for Home. Never larger than 40px (§06). */
export function ProductMark({ size = 32 }: { size?: number }): JSX.Element {
  const capped = Math.min(40, Math.max(16, size));
  return <svg width={capped} height={capped} viewBox="0 0 96 96" role="img" aria-label="MuxCode"><path d="M14 72V24l20 22 20-22v32c0 9 5 16 14 16s14-7 14-16V24" fill="none" stroke="currentColor" strokeWidth="10" strokeLinejoin="round" strokeLinecap="square"/></svg>;
}

// ── Buttons ──

type ButtonVariant = 'primary' | 'default' | 'ghost' | 'danger';

export const Button = forwardRef<
  HTMLButtonElement,
  JSX.IntrinsicElements['button'] & { variant?: ButtonVariant; small?: boolean }
>(function Button({ variant = 'default', small = false, className = '', type = 'button', ...rest }, ref) {
  const cls = [
    'btn',
    variant === 'primary' ? 'btn-primary' : '',
    variant === 'ghost' ? 'btn-ghost' : '',
    variant === 'danger' ? 'btn-danger' : '',
    small ? 'btn-small' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return <button ref={ref} type={type} className={cls} {...rest} />;
});

/**
 * Canonical Skills glyph (Blocks-style): the ONE source of truth for the
 * Skills icon in the composer button, Settings navigation, and Skills
 * palette header. Same component, same path data; size varies by context.
 */
export function SkillsIcon({ size = 16 }: { size?: number }): JSX.Element {
  return <Icon name="blocks" size={size} />;
}

export const IconButton = forwardRef<
  HTMLButtonElement,
  JSX.IntrinsicElements['button'] & {
    icon: IconName;
    label: string;
    flipRtl?: boolean;
    /** Glyph size in px (default 16). */
    iconSize?: number;
    /** Documented stroke-width rendering attribute (Tabler family only). */
    iconStrokeWidth?: number;
  }
>(function IconButton({ icon, label, flipRtl = false, iconSize, iconStrokeWidth, className = '', type = 'button', ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      className={['icon-btn', className].filter(Boolean).join(' ')}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} size={iconSize} strokeWidth={iconStrokeWidth} flipRtl={flipRtl} />
    </button>
  );
});

// ── Single overlay portal ──

export const OVERLAY_LAYER_ID = 'overlay-layer';
const OverlayActive = createContext(true);
/** Preserve form state while a kept-mounted surface is inactive. */
export function OverlayScope({ active, children }: { active: boolean; children: React.ReactNode }): JSX.Element {
  return <OverlayActive.Provider value={active}>{children}</OverlayActive.Provider>;
}

/** Render into the single top-level overlay layer (outside clipped
 * ancestors). SSR-safe: renders inline when document is unavailable. */
export function OverlayLayer({ children }: { children: React.ReactNode }): JSX.Element {
  const active = useContext(OverlayActive);
  const content = <div data-overlay-scope hidden={!active} aria-hidden={!active || undefined} style={{ display: active ? 'contents' : 'none' }}>{children}</div>;
  if (typeof document === 'undefined') {
    return createElement('div', { id: OVERLAY_LAYER_ID }, content);
  }
  let host = document.getElementById(OVERLAY_LAYER_ID);
  if (host === null) {
    host = document.createElement('div');
    host.id = OVERLAY_LAYER_ID;
    document.body.appendChild(host);
  }
  return createPortal(content, host);
}

/** Measure after paint on the client; plain effect when server-rendered. */
const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

function anchorOf(el: HTMLElement | null): AnchorRect | null {
  if (el === null || typeof el.getBoundingClientRect !== 'function') {
    return null;
  }
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** Shared dismiss wiring: outside pointerdown closes, Escape closes the
 * topmost only, resize/scroll repositions. Reports stack decisions upward
 * so screens share one controller instead of per-menu handlers. */
export function useOverlayStack(): {
  stack: OverlayStack;
  open: (node: Parameters<typeof openOverlay>[1]) => void;
  dismiss: (opts?: { hasUnsavedEdits?: boolean }) => { action: 'cancel' | 'needs-save-decision' };
  close: (id: OverlayId) => void;
} {
  const [stack, setStack] = useState<OverlayStack>([]);
  const open = useCallback(
    (node: Parameters<typeof openOverlay>[1]) => setStack((s) => openOverlay(s, node)),
    [],
  );
  const dismiss = useCallback((opts?: { hasUnsavedEdits?: boolean }) => {
    let outcome: { action: 'cancel' | 'needs-save-decision' } = { action: 'cancel' };
    setStack((s) => {
      const r = dismissTopmost(s, { hasUnsavedEdits: opts?.hasUnsavedEdits === true });
      outcome = r.outcome;
      return r.stack;
    });
    return outcome;
  }, []);
  const close = useCallback((id: OverlayId) => setStack((s) => closeSubtree(s, id)), []);
  useEffect(() => {
    if (stack.length === 0) {
      return;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        dismiss();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [stack.length, dismiss]);
  return { stack, open, close, dismiss };
}

// ── Menu (nonmodal popover; never traps focus, never aria-modal) ──

export interface MenuItem {
  readonly key: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** A mutually exclusive menu choice, announced with its current state. */
  readonly checked?: boolean;
  /** Non-interactive group header row (9A grouped lists). Skipped by keyboard nav. */
  readonly header?: boolean;
  /** Render a horizontal separator line instead of a row (desktop menus). */
  readonly separator?: boolean;
  /** Keyboard hint shown trailing (e.g. Enter, Ctrl+K). Text only, never a binding. */
  readonly hint?: string;
  readonly onSelect?: () => void;
}

export function Menu({
  id,
  triggerKey,
  anchorEl,
  label,
  items,
  onClose,
  preferBelow = true,
  width,
  compact = false,
  autoFocus = false,
}: {
  id: OverlayId;
  triggerKey: string;
  anchorEl: HTMLElement | null;
  label: string;
  items: readonly MenuItem[];
  onClose: () => void;
  preferBelow?: boolean;
  width?: number;
  /** Compact account-menu geometry: preferred 240px, tight padding (1A). */
  compact?: boolean;
  /** Move keyboard focus into a menu opened from an application control. */
  autoFocus?: boolean;
}): JSX.Element {
  const popRef = useRef<HTMLDivElement>(null);
  const resolvedWidth = width ?? (compact ? 240 : 224);
  const selectable = items.map((item, i) => ({ item, i })).filter(({ item }) => !item.disabled && !item.header);
  const [active, setActive] = useState(selectable[0]?.i ?? 0);
  const [pos, setPos] = useState({ left: 0, top: 0, width: resolvedWidth, height: 0 });

  useEffect(() => {
    if (autoFocus) popRef.current?.querySelector<HTMLButtonElement>('.menu-item[tabindex="0"]')?.focus({ preventScroll: true });
  }, [autoFocus, active]);

  const measure = useCallback(() => {
    const anchor = anchorOf(anchorEl);
    if (anchor === null || typeof window === 'undefined') {
      return;
    }
    const el = popRef.current;
    const h = el?.offsetHeight ?? 0;
    const rtl = document.documentElement.dir === 'rtl';
    const placed = placePopover(
      { width: window.innerWidth, height: window.innerHeight },
      anchor,
      { width: resolvedWidth, height: Math.max(h, 40) },
      { preferBelow, rtl, width: resolvedWidth },
    );
    setPos({ left: placed.left, top: placed.top, width: placed.width, height: placed.height });
  }, [anchorEl, preferBelow, resolvedWidth]);

  useIsomorphicLayoutEffect(() => {
    measure();
  }, [measure]);
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [measure]);

  // Escape also works while the invoking control retains focus. Only the topmost open menu handles it.
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{if(event.key!=='Escape')return;
      const modals=Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).filter(e=>!e.closest('[hidden]'));if(modals.length)return;
      const menus=Array.from(document.querySelectorAll('[role="menu"]')).filter(e=>!e.closest('[hidden]'));if(menus.at(-1)!==popRef.current)return;
      event.preventDefault();event.stopPropagation();onClose();
    };window.addEventListener('keydown',key,true);return()=>window.removeEventListener('keydown',key,true);
  },[onClose]);

  // Outside pointerdown closes; clicks inside nested portals stay inside.
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const onDown = (e: PointerEvent): void => {
      const pop = popRef.current;
      const t = e.target as Node | null;
      if (pop !== null && t !== null && !pop.contains(t) && !anchorEl?.contains(t)) {
        onClose();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [anchorEl, onClose]);

  // Focus return on unmount: trigger when it still exists.
  useEffect(() => {
    const trigger = typeof document !== 'undefined'
      ? document.querySelector(`[data-trigger-key="${triggerKey}"]`)
      : null;
    return () => {
      const decision = restoreFocus(
        { id, triggerKey, parentId: null, dismissal: 'transient' },
        trigger instanceof HTMLElement && document.contains(trigger),
        'page-heading',
      );
      if (decision.target === 'trigger') {
        (trigger as HTMLElement).focus({ preventScroll: true });
      } else {
        document.getElementById(decision.fallbackKey)?.focus({ preventScroll: true });
      }
    };
  }, [id, triggerKey]);

  const enabled = selectable;
  const choose = (i: number): void => {
    const current = items[i];
    if (current !== undefined && !current.disabled && current.header !== true && current.onSelect !== undefined) {
      current.onSelect();
      onClose();
    }
  };
  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (enabled.length === 0) {
        return;
      }
      const at = enabled.findIndex(({ i }) => i === active);
      const next = e.key === 'ArrowDown'
        ? enabled[(at + 1) % enabled.length]
        : enabled[(at - 1 + enabled.length) % enabled.length];
      if (next !== undefined) {
        setActive(next.i);
      }
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (enabled.length > 0 && enabled[0] !== undefined) {
        setActive(enabled[0].i);
      }
    } else if (e.key === 'End') {
      e.preventDefault();
      if (enabled.length > 0 && enabled[enabled.length - 1] !== undefined) {
        setActive(enabled[enabled.length - 1].i);
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      const current = items[active];
      if (current !== undefined && !current.disabled && current.header !== true) {
        e.preventDefault();
        choose(active);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Tab') {
      // Nonmodal pattern: Tab leaves the menu and dismisses it.
      onClose();
    }
  };

  return (
    <OverlayLayer>
      <div
        ref={popRef}
        role="menu"
        aria-label={label}
        className={compact ? 'menu-pop menu-pop-compact' : 'menu-pop'}
        style={{ left: pos.left, top: pos.top, width: pos.width }}
        onKeyDown={onKey}
      >
        {items.map((item, i) => item.separator === true ? (
          <div key={item.key} className="menu-sep" role="separator" />
        ) : item.header === true ? (
          <div key={item.key} className="menu-label" role="presentation">
            {item.label}
          </div>
        ) : (
          <button
            key={item.key}
            role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked}
            className={['menu-item', item.danger === true ? 'menu-item-danger' : '']
              .filter(Boolean)
              .join(' ')}
            data-active={i === active}
            disabled={item.disabled}
            tabIndex={i === active ? 0 : -1}
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onClick={() => choose(i)}
          >
            {item.icon !== undefined ? <Icon name={item.icon} /> : null}
            <span className="menu-item-label">{item.label}</span>
            {item.hint !== undefined ? <kbd className="menu-hint">{item.hint}</kbd> : null}
          </button>
        ))}
      </div>
    </OverlayLayer>
  );
}

/** Menu trigger button: carries the stable trigger key used for focus return
 * and marks expanded state so only one popover reads as open at a time. */
export function MenuTrigger({
  triggerKey,
  expanded,
  onToggle,
  icon,
  label,
}: {
  triggerKey: string;
  expanded: boolean;
  onToggle: () => void;
  icon: IconName;
  label: string;
}): JSX.Element {
  return (
    <span data-trigger-key={triggerKey} style={{ display: 'inline-flex' }}>
      <IconButton
        icon={icon}
        label={label}
        aria-expanded={expanded}
        aria-haspopup="menu"
        onClick={onToggle}
      />
    </span>
  );
}

// ── Dialog (modal; background inert, focus trapped, Escape cancels) ──

/** Browser-visible candidates only; collapsed developer details must not receive focus. */
function dialogFocusables(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], summary, video[controls], audio[controls], [tabindex]:not([tabindex="-1"])',
  )).filter(item => {
    if ((item.tabIndex < 0&&!item.matches('video[controls],audio[controls]')) || item.closest('[hidden], [inert]') || item.getClientRects().length === 0) return false;
    const collapsed = item.closest('details:not([open])');
    if (collapsed && !collapsed.querySelector(':scope > summary')?.contains(item)) return false;
    return getComputedStyle(item).visibility !== 'hidden';
  });
}

export function Dialog({
  title,
  triggerKey,
  onCancel,
  hasUnsavedEdits = false,
  onSaveDiscard,
  children,
  wide = false,
  footer,
  nativeMediaEscape = false,
  className,
}: {
  title: string;
  triggerKey: string;
  onCancel: () => void;
  hasUnsavedEdits?: boolean;
  /** Rendered instead of closing when unsaved edits block dismissal. */
  onSaveDiscard?: (decision: 'save' | 'discard' | 'keep') => void;
  children: React.ReactNode;
  /** Profile-editor width (preferred 520px); default dialog stays 480px. */
  wide?: boolean;
  /** Keep decisions visible while long confirmation content scrolls. */
  footer?: React.ReactNode;
  /** Fallback for UA media controls that consume DOM key events. */
  nativeMediaEscape?: boolean;
  /** A scoped presentation variant; does not change overlay authority or focus. */
  className?: string;
}): JSX.Element {
  const active = useContext(OverlayActive);
  const dlgRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const openedAt = useRef(Date.now()), dismissing = useRef(false);

  // Initial focus: first focusable control, else the dialog itself.
  useEffect(() => {
    const dlg = dlgRef.current;
    if (!active || dlg === null || typeof document === 'undefined') {
      return;
    }
    const first = dialogFocusables(dlg)[0];
    (first ?? dlg).focus({ preventScroll: true });
  }, [active]);

  // Escape cancels (destructive dialogs cancel, never confirm); backdrop
  // pointerdown cancels too — but never activates a control behind it,
  // because the backdrop sits above the (inert) background.
  useEffect(() => {
    if (!active || typeof document === 'undefined') {
      return;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || dismissing.current) {
        return;
      }
      const dialogs=Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).filter(d=>!d.closest('[hidden]'));
      if(dialogs.length&&dialogs[dialogs.length-1]!==dlgRef.current)return;
      e.preventDefault();
      e.stopPropagation();
      if (hasUnsavedEdits && onSaveDiscard !== undefined) {
        onSaveDiscard('keep');
        return;
      }
      dismissing.current=true;
      onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, hasUnsavedEdits, onCancel, onSaveDiscard]);

  // This fallback is scoped to the topmost media modal. No key is consumed in main.
  useEffect(()=>{if(!active||!nativeMediaEscape)return;return window.museCode?.onMediaEscape?.(({at})=>{
    const dlg=dlgRef.current;if(!dlg||dismissing.current||at<openedAt.current||Date.now()-at>1000)return;
    const dialogs=Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).filter(d=>!d.closest('[hidden]'));
    const focused=document.activeElement;
    if(dialogs.at(-1)!==dlg||!(focused instanceof HTMLElement)||!dlg.contains(focused)||!focused.matches('video,audio'))return;
    if(hasUnsavedEdits){onSaveDiscard?.('keep');return;}dismissing.current=true;onCancel();
  });},[active,nativeMediaEscape,hasUnsavedEdits,onSaveDiscard,onCancel]);

  // Focus return on unmount.
  useEffect(() => {
    const trigger = typeof document !== 'undefined'
      ? document.querySelector(`[data-trigger-key="${triggerKey}"]`)
      : null;
    return () => {
      if (trigger instanceof HTMLElement && document.contains(trigger)) {
        (trigger.matches('button,input,[tabindex]')?trigger:trigger.querySelector<HTMLElement>('button,input,[tabindex]')??trigger).focus({ preventScroll: true });
      }
    };
  }, [triggerKey]);

  // Tab trap: keep focus inside while the modal is open.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Tab' || dlgRef.current === null) {
      return;
    }
    const items = dialogFocusables(dlgRef.current);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0] as HTMLElement;
    const last = items[items.length - 1] as HTMLElement;
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey && (active === first || !dlgRef.current.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <OverlayLayer>
      <div
        className="dialog-backdrop"
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) {
            if (hasUnsavedEdits && onSaveDiscard !== undefined) {
              onSaveDiscard('keep');
            } else {
              onCancel();
            }
          }
        }}
      >
        <div
          ref={dlgRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={['dialog', wide ? 'dialog-wide' : '', footer !== undefined ? 'dialog-contained' : '', className].filter(Boolean).join(' ')}
          tabIndex={-1}
          onKeyDown={onKeyDown}
        >
          <h2 id={titleId}>{title}</h2>
          {footer !== undefined ? (
            <>
              <div className="dialog-body">{children}</div>
              <div className="dialog-footer">{footer}</div>
            </>
          ) : children}
        </div>
      </div>
    </OverlayLayer>
  );
}

// ── Drawer (explicitly opened side panel; nonmodal, Escape closes) ──

export function Drawer({
  title,
  triggerKey,
  onClose,
  side = 'end',
  children,
}: {
  title: string;
  triggerKey: string;
  onClose: () => void;
  /** 'end' (activity) or 'start' (navigation). Logical: mirrors in RTL. */
  side?: 'start' | 'end';
  children: React.ReactNode;
}): JSX.Element {
  const active = useContext(OverlayActive);
  const titleId = useId();

  useEffect(() => {
    if (!active || typeof document === 'undefined') {
      return;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [active, onClose]);

  // Focus return on unmount.
  useEffect(() => {
    const trigger = typeof document !== 'undefined'
      ? document.querySelector(`[data-trigger-key="${triggerKey}"]`)
      : null;
    return () => {
      if (trigger instanceof HTMLElement && document.contains(trigger)) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [triggerKey]);

  return (
    <OverlayLayer>
      <div
        className="drawer-backdrop"
        aria-hidden="true"
        onPointerDown={(e) => {
          // Backdrop never activates a control behind it: the drawer sits
          // above an inert background; one click dismisses, a second
          // deliberate click is required for any background action.
          if (e.target === e.currentTarget) {
            onClose();
          }
        }}
      />
      <div
        role="dialog"
        aria-label={title}
        className={side === 'start' ? 'drawer drawer-start' : 'drawer'}
      >
        <div className="drawer-head">
          <h2 id={titleId}>{title}</h2>
          <span style={{ flex: 1 }} />
          <IconButton icon="x" label={`Close ${title}`} onClick={onClose} />
        </div>
        <div className="drawer-body">{children}</div>
      </div>
    </OverlayLayer>
  );
}

// ── SearchInput (field primitive for settings/command search) ──

export function SearchInput({
  value,
  onChange,
  label,
  placeholder,
  id,
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
  placeholder?: string;
  id?: string;
}): JSX.Element {
  const inputId = useId();
  const resolvedId = id ?? inputId;
  return (
    <div className="search-field" role="search">
      <Icon name="search" />
      <input
        id={resolvedId}
        type="search"
        role="searchbox"
        aria-label={label}
        className="search-input"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          // Escape clears an active query; a second Escape leaves the field.
          if (e.key === 'Escape' && value !== '') {
            e.stopPropagation();
            onChange('');
          }
        }}
      />
      {value !== '' ? (
        <span className="search-clear">
          <IconButton icon="x" label={`Clear ${label}`} onClick={() => onChange('')} />
        </span>
      ) : null}
    </div>
  );
}

// ── Meter: coss-style thin horizontal quota bar (2A) ──

/**
 * One thin labeled allowance bar. role=meter is rendered ONLY for valid
 * bounded numeric data; unknown/stale/error states render a short status
 * label with no fabricated bar (UX3 §§07/19/20).
 */
export function Meter({
  label,
  leading,
  trailing,
  value,
  statusNote,
}: {
  /** Leading label, e.g. 'Current window' (duration only when proven). */
  label: string;
  /** Optional decorative leading mark (e.g. a provider identity asset). */
  leading?: React.ReactNode;
  /** Trailing remainder, e.g. '99% left', or a short unknown/stale label. */
  trailing: string;
  /** Normalized remainingPercent, or null when unavailable. */
  value: number | null;
  /** One short honest status for unknown/stale/error (menu keeps it short). */
  statusNote?: string;
}): JSX.Element {
  if (value === null || !Number.isFinite(value)) {
    return (
      <div className="meter" data-state="unknown">
        <div className="meter-head">
          <span className="meter-label">{leading}{label}</span>
          <span className="meter-trailing">{trailing}</span>
        </div>
        {statusNote !== undefined ? <p className="meter-note">{statusNote}</p> : null}
      </div>
    );
  }
  const pct = Math.min(100, Math.max(0, value));
  return (
    <div className="meter" data-state="known">
      <div className="meter-head">
        <span className="meter-label">{leading}{label}</span>
        <span className="meter-trailing">{trailing}</span>
      </div>
      <div
        className="meter-track"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={trailing}
      >
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// ── Tabs: compact tabbed-dialog header (3C) ──

export interface TabItem {
  readonly key: string;
  readonly label: string;
}

/**
 * Controlled tab header with roving tabindex (arrows/Home/End, manual
 * activation on Enter/Space). The parent renders the active tabpanel;
 * tab changes never discard sibling-tab draft state (P04).
 */
export function Tabs({
  items,
  active,
  onSelect,
  label,
}: {
  items: readonly TabItem[];
  active: string;
  onSelect: (key: string) => void;
  label: string;
}): JSX.Element {
  const activeIndex = Math.max(0, items.findIndex((t) => t.key === active));
  const onKey = (e: React.KeyboardEvent): void => {
    if (items.length === 0) {
      return;
    }
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      next = (activeIndex + 1) % items.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      next = (activeIndex - 1 + items.length) % items.length;
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = items.length - 1;
    }
    if (next !== null) {
      e.preventDefault();
      const target = items[next];
      if (target !== undefined) {
        onSelect(target.key);
      }
    }
  };
  return (
    <div role="tablist" aria-label={label} className="tabs" onKeyDown={onKey}>
      {items.map((t, i) => (
        <button
          key={t.key}
          role="tab"
          aria-selected={i === activeIndex}
          tabIndex={i === activeIndex ? 0 : -1}
          className={i === activeIndex ? 'tab tab-active' : 'tab'}
          onClick={() => onSelect(t.key)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

// ── Field: aligned settings row (12A) ──

/**
 * One General-settings row: label + helper on the inline-start side,
 * control aligned on the inline-end side. Stacks below ~560px content
 * width via CSS. The control element itself is parent-owned so one
 * canonical value lives in exactly one place (UX3 §23).
 */
export function Field({
  label,
  helper,
  controlId,
  children,
}: {
  label: string;
  helper?: string;
  controlId: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <div className="field-row">
      <div className="field-text">
        <label htmlFor={controlId}>{label}</label>
        {helper !== undefined ? <p className="field-helper">{helper}</p> : null}
      </div>
      <div className="field-control">{children}</div>
    </div>
  );
}
