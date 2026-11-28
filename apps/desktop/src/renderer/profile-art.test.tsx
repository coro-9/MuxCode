import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  AVATAR_PRESETS,
  BANNER_PRESETS,
  FRAME_STYLES,
  PROFILE_ACCENTS,
  defaultProfile,
  migrateProfile,
  patchProfile,
} from "@muse-code-desktop/domain/profile";
import { JsonStore } from "@muse-code-desktop/persistence";
import { AvatarArt, AVATAR_META } from "./avatars.js";
import { CharacterCanvas, CHARACTER_DRAWINGS } from "./avatar-drawings.js";
import { LEGACY_DRAWINGS } from "./legacy-avatar-drawings.js";
import { BANNER_DRAWINGS } from "./banner-drawings.js";
import { BannerArt } from "./banners.js";
import { ProfileFrame, frameName } from "./frames.js";
import { AvatarView } from "./profile.js";
import { en } from "./locales/en.js";
import { ar } from "./locales/ar.js";

describe("MUX-01 catalog and static art safety", () => {
  it("preserves the forty old subjects and adds exactly the specified forty", () => {
    assert.equal(Object.keys(LEGACY_DRAWINGS).length, 40);
    assert.equal(Object.keys(CHARACTER_DRAWINGS).length, 40);
    assert.deepEqual(
      new Set([
        ...Object.keys(LEGACY_DRAWINGS),
        ...Object.keys(CHARACTER_DRAWINGS),
      ]),
      new Set(AVATAR_PRESETS),
    );
    assert.equal(
      Object.values(AVATAR_META).filter((x) => x.category === "animals").length,
      20,
    );
    assert.equal(
      Object.values(AVATAR_META).filter((x) => x.category === "insects").length,
      6,
    );
    assert.equal(
      Object.values(AVATAR_META).filter((x) => x.category === "aliens").length,
      8,
    );
    assert.equal(
      AVATAR_PRESETS.filter(
        (x) =>
          Object.hasOwn(CHARACTER_DRAWINGS, x) &&
          AVATAR_META[x].category === "robots",
      ).length,
      6,
    );
    assert.deepEqual(
      new Set(Object.keys(BANNER_DRAWINGS)),
      new Set(BANNER_PRESETS),
    );
  });
  it("all art is local, bounded static vector markup; unknown IDs render a safe fallback", () => {
    const markup = renderToStaticMarkup(
      h(
        "div",
        {},
        ...AVATAR_PRESETS.map((id) => h(AvatarArt, { id })),
        ...BANNER_PRESETS.map((id) => h(BannerArt, { id })),
      ),
    );
    assert.doesNotMatch(
      markup,
      /<(script|foreignObject|image|animate|animateTransform)\b|(?:href|src)=["']https?:/i,
    );
    assert.doesNotMatch(markup, /(?:NaN|undefined|Infinity)/);
    assert.ok(
      markup.length < 350000,
      `static catalog unexpectedly large: ${markup.length}`,
    );
    assert.doesNotThrow(() =>
      renderToStaticMarkup(h(AvatarArt, { id: "missing" as never })),
    );
    assert.doesNotThrow(() =>
      renderToStaticMarkup(h(BannerArt, { id: "missing" as never })),
    );
  });
  it("simultaneous banner and frame copies never share SVG paint IDs", () => {
    const markup = renderToStaticMarkup(
      h(
        "div",
        {},
        ...[0, 1, 2].flatMap(() =>
          BANNER_PRESETS.map((id) => h(BannerArt, { id })),
        ),
        ...[0, 1, 2].flatMap(() =>
          FRAME_STYLES.map((frame) =>
            h(ProfileFrame, {
              frame,
              accent: "azure",
              size: 64,
              children: h(AvatarArt, { id: "cat" }),
            }),
          ),
        ),
      ),
    );
    const ids = [...markup.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    for (const m of markup.matchAll(/url\(#([^)]*)\)/g))
      assert.ok(ids.includes(m[1]), `paint reference ${m[1]} exists`);
  });
  it("each frame previews initials, bundled art and custom images at both sizes in EN/AR", () => {
    assert.equal(FRAME_STYLES.length, 12);
    for (const frame of FRAME_STYLES) {
      assert.ok(frameName(frame, en));
      assert.ok(frameName(frame, ar));
      for (const size of [24, 64])
        for (const accent of ["graphite", "silver", "azure", "rose"])
          for (const avatar of [
            { kind: "initials" as const },
            { kind: "preset" as const, presetId: "cat" },
            { kind: "asset" as const, assetId: "a".repeat(32) },
          ]) {
            const markup = renderToStaticMarkup(
              h(ProfileFrame, {
                frame,
                accent,
                size,
                children: h(AvatarView, {
                  avatar,
                  displayName: "نور",
                  assetUrl: "data:image/png;base64,fixture",
                  size,
                }),
              }),
            );
            assert.equal(markup.includes("frame-decoration"), frame !== "none");
            if (avatar.kind === "asset") assert.ok(markup.includes("<img"));
            if (avatar.kind === "initials")
              assert.ok(markup.includes("نور"[0]!));
          }
    }
  });
  it("all preset IDs round-trip through the existing atomic file store in an isolated directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mux01-profile-"));
    try {
      const path = join(dir, "profile.json");
      const store = new JsonStore(path, {
        version: 1,
        profile: defaultProfile(),
      });
      for (let i = 0; i < AVATAR_PRESETS.length; i++) {
        const value = patchProfile(defaultProfile(), {
          displayName: "نور الهدى",
          avatar: { kind: "preset", presetId: AVATAR_PRESETS[i] },
          accentId: PROFILE_ACCENTS[i % 16],
          frameStyle: FRAME_STYLES[i % 12],
          bannerPresetId: BANNER_PRESETS[i % 24],
        });
        await store.save({ version: 1, profile: value });
        const loaded = migrateProfile((await store.load()).data.profile);
        assert.deepEqual(loaded, value);
        assert.deepEqual(migrateProfile(loaded), loaded);
      }
      const disk = await readFile(path, "utf8");
      assert.ok(disk.includes("نور"));
    } finally {
      const target = resolve(dir);
      assert.equal(dirname(target), resolve(tmpdir()));
      assert.ok(basename(target).startsWith("mux01-profile-"));
      await rm(target, { recursive: true, force: true });
    }
  });
});
