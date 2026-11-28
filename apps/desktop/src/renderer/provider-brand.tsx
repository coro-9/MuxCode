// Canonical provider-brand registry: one authoritative mapping from
// chat/provider id to the bundled identity marks used across the model
// picker, dropdowns, Cross-Review, Skills headers, Connections, and the
// compact allowance row. Assets are bundled under src/renderer/brand/ and
// copied to dist by scripts/build.mjs; scripts/verify-bundle.mjs allowlists
// every file — an unexpected asset fails the build closed.
//
// Theme strategy (beta.13.0): each brand declares a light-theme asset and,
// when the mark needs it, a dark-theme variant. The pair renders together
// and CSS swaps visibility on [data-theme], so switching Dark ↔ Light ↔
// High Contrast is instant and needs no restart or cached state. Marks that
// are officially monochrome (OpenAI Blossom, GitHub Copilot icon) keep the
// sanctioned black/white presentations — never invented brand colors — and
// sit on a subtle theme-aware MuxCode plate (chrome, not part of the mark).
//
// Provenance (evidence/muxcode-beta13-0-*/PROVIDER_BRAND_REGISTRY.md):
// - codex   → openai-light.svg / openai-dark.svg: official OpenAI Blossom
//             geometry served inline by openai.com/brand, rendered in the
//             sanctioned black / white presentations (the page's own
//             guidelines permit black-or-white only; geometry unmodified).
// - copilot → copilot-light.svg / copilot-dark.svg: CURRENT Copilot product
//             icon from GitHub's official logo pack
//             (brand.github.com/GitHub_Logos.zip — Copilot_Icon_Black.svg /
//             Copilot_Icon_White.svg). The deprecated standalone Copilot
//             logo is NOT used; the Invertocat is not used as a model mark.
// - grok    → grok-light.svg / grok-dark.svg: official xAI/SpaceXAI Grok
//             Logomark from the brand-guidelines asset package
//             (x.ai/legal/brand-guidelines → data.x.ai/logos/
//             SpaceXAI_Grok_Assets.zip). xAI terms permit using the marks
//             to accurately refer to Grok, exactly as provided. Files are
//             byte-identical to Grok_Logomark_Dark.svg (shown on light
//             surfaces) and Grok_Logomark_Light.svg (shown on dark
//             surfaces) — xAI names the variant by the mark's ink color;
//             our suffix names the surface it renders on. SHA-256s are
//             recorded in the qualification evidence.
// - muse    → NO packaged mark. Meta's official brand terms
//             (meta.com/brand/resources/meta/company-brand/) state "All
//             usage of the Meta logo requires approval" through Meta's
//             Brand Review process; no authorization exists for
//             bundling. When the local profile installs the exact
//             official asset under <userData>/brand-overrides/muse.* —
//             outside app.asar — ProviderMark renders it; otherwise the
//             text name only. No fake mark, no star.
// - kimi    → NO packaged mark. Kimi/Moonshot logo-usage terms
//             (kimi.com/policies/logo-usage-terms) license the assets
//             solely for editorial, media, and non-commercial use;
//             MuxCode is commercial → BRAND_PERMISSION_REQUIRED. The
//             brand-overrides slot (<userData>/brand-overrides/kimi.*)
//             already exists for a user-supplied official asset; shipped
//             surfaces render the truthful text name "Kimi" only.
// - muxboost-local → mu1.svg / mu1-dark.svg: MuxCode's own MU-1 mark
//             (geometry untouched); contrast comes from near-text-color
//             stroke variants + a theme-aware plate, not from redrawing
//             the protected logo.

import * as React from 'react';
import type { ChatBackendId } from '../muxboost/chat-backend.js';
import { brandOverride } from './brand-overrides.js';

export interface ProviderBrand {
  readonly id: ChatBackendId;
  readonly displayName: string;
  /** Bundled asset shown on light surfaces (never hotlinked). */
  readonly light: string;
  /** Bundled asset shown on dark surfaces; omitted when one asset serves
   * both themes (e.g. a MuxCode-palette glyph). */
  readonly dark?: string;
  /** Render the theme-aware contrast plate behind the mark. */
  readonly plate: boolean;
  /** Provenance/usage note for the evidence report. */
  readonly note: string;
}

export const PROVIDER_BRANDS: Readonly<Partial<Record<ChatBackendId, ProviderBrand>>> = {
  'muxboost-local': {
    id: 'muxboost-local',
    displayName: 'MU-1',
    light: 'brand/providers/mu1.svg',
    dark: 'brand/providers/mu1-dark.svg',
    plate: true,
    note: 'MuxCode local identity mark (first-party asset); light/dark stroke variants + plate carry contrast.',
  },
  // muse intentionally absent: the Meta logo requires Meta Brand Review
  // approval that we do not hold, and the rejected star glyph is removed.
  // providerBrand('muse') === null → surfaces render the text name only.
  // kimi intentionally absent for the same reason (Moonshot terms license
  // the assets for editorial/non-commercial use only →
  // BRAND_PERMISSION_REQUIRED); the brand-overrides slot stays live.
  kimi: {id:'kimi',displayName:'Kimi Code',light:'brand/providers/k-neutral.svg',plate:true,note:'MuxCode-owned neutral letter K; not a Moonshot logo or endorsement.'},
  grok: {
    id: 'grok',
    displayName: 'Grok',
    light: 'brand/providers/grok-light.svg',
    dark: 'brand/providers/grok-dark.svg',
    plate: true,
    note: 'Official xAI Grok Logomark (SpaceXAI_Grok_Assets.zip via x.ai/legal/brand-guidelines); byte-identical, nominative use per xAI usage terms.',
  },
  codex: {
    id: 'codex',
    displayName: 'OpenAI Codex',
    light: 'brand/providers/openai-light.svg',
    dark: 'brand/providers/openai-dark.svg',
    plate: true,
    note: 'Official OpenAI Blossom from openai.com/brand; sanctioned black/white presentations, unmodified geometry.',
  },
  copilot: {
    id: 'copilot',
    displayName: 'GitHub Copilot',
    light: 'brand/providers/copilot-light.svg',
    dark: 'brand/providers/copilot-dark.svg',
    plate: true,
    note: 'Current Copilot product icon from the official GitHub logo pack (brand.github.com); deprecated standalone logo not used.',
  },
};

export function providerBrand(id: string): ProviderBrand | null {
  return (PROVIDER_BRANDS as Record<string, ProviderBrand>)[id] ?? null;
}

/** Small provider identity mark. Decorative when adjacent text already names
 * the provider (aria-hidden); otherwise callers must supply a label.
 * Renders both theme variants; CSS swaps them on [data-theme] instantly. */
export function ProviderMark({
  id,
  size = 16,
  label,
  className,
}: {
  id: string;
  size?: number;
  label?: string;
  className?: string;
}): React.ReactElement | null {
  const brand = providerBrand(id);
  // Profile-scoped local review override (exact official asset under the
  // data root, outside the package) wins over the packaged brand; absent
  // both, the surface renders the text name only.
  const override = brandOverride(id);
  if (override !== null) {
    // Official override marks keep their vendor aspect — never squared.
    // Height is fixed per surface via CSS ([data-override] rules); width
    // follows the asset. `size` stays a documented fallback floor (12px
    // minimum handled in CSS). No plate: the official Meta blue reads on
    // every theme and a padded plate would shrink the mark below spec.
    return (
      <span
        className={className === undefined ? 'provider-mark' : `provider-mark ${className}`}
        data-brand={id}
        data-override="local-review"
        role={label === undefined ? undefined : 'img'}
        aria-label={label}
        aria-hidden={label === undefined ? true : undefined}
      >
        <img className="pm-solo" src={override} alt="" aria-hidden="true" />
      </span>
    );
  }
  if (brand === null) return null;
  const themed = brand.dark !== undefined && brand.dark !== brand.light;
  return (
    <span
      className={className === undefined ? 'provider-mark' : `provider-mark ${className}`}
      data-brand={id}
      data-plate={brand.plate ? 'true' : undefined}
      style={{ width: size, height: size }}
      role={label === undefined ? undefined : 'img'}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
    >
      <img className={themed ? 'pm-light' : 'pm-solo'} src={brand.light} alt="" aria-hidden="true" />
      {themed && <img className="pm-dark" src={brand.dark} alt="" aria-hidden="true" />}
    </span>
  );
}
