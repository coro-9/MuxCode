// Personal MuxBot character binding (UI-correction): the SAME canonical
// approved-V2 rig the Studio seats use — same artwork, same skins, same
// motion gates. This file only projects Personal bot truth onto the kit's
// CharacterProps (state, labels, accent) — no provider logic, no redrawn
// mascot, no second art path. The head-crop frame reuses the exact
// constants Studio's BotAvatar uses.

import * as React from 'react';
import {
  PERSONAL_BOT_COLOR_HEX,
  type PersonalBot,
  type PersonalBotColor,
  type PersonalBotRow,
  type PersonalBotState,
  type PersonalTurn,
} from '../../personal/contracts.js';
import type { CharacterFeedback, CharacterState } from '../muxbot/approved-v2/character-v2.mjs';
import { MuxBotCharacterV2 } from '../muxbot/approved-v2/MuxBotCharacterV2.js';
import { HEAD_CX, HEAD_CY, STAGE_SCALE } from '../muxbot/bot-avatar.js';
import type { FinishedOutcome } from '../muxbot/character-feedback.js';

/** Personal runtime state → kit state. 'scheduled' is a powered bot with no
 * turn in flight — honest standby, not fake work. */
export function personalCharacterState(state: PersonalBotState): CharacterState {
  switch (state) {
    case 'working':
      return 'working';
    case 'waiting-approval':
      return 'waiting';
    case 'paused':
      return 'paused';
    case 'disconnected':
      return 'stopped';
    case 'error':
      return 'error';
    case 'standby':
    case 'scheduled':
    default:
      return 'standby';
  }
}

/** One-line engine identity for rail/header labels. */
export function personalEngineLabel(
  bot: Pick<PersonalBot, 'engine'> | Pick<PersonalBotRow, 'engineKind' | 'providerLabel' | 'modelLabel'>,
): string {
  if ('engine' in bot) {
    return bot.engine.kind === 'local' ? 'MU-1 · Local · Free' : `${bot.engine.providerLabel} · ${bot.engine.modelLabel}`;
  }
  return bot.engineKind === 'local'
    ? 'MU-1 · Local · Free'
    : `${bot.providerLabel}${bot.modelLabel !== null ? ` · ${bot.modelLabel}` : ''}`;
}

/** Role chip on the identity row — provider name or local tag. */
export function personalRoleLabel(
  bot: Pick<PersonalBot, 'engine'> | Pick<PersonalBotRow, 'engineKind' | 'providerLabel'>,
): string {
  if ('engine' in bot) return bot.engine.kind === 'local' ? 'MU-1 LOCAL' : bot.engine.providerLabel.toUpperCase();
  return bot.engineKind === 'local' ? 'MU-1 LOCAL' : bot.providerLabel.toUpperCase();
}

/** Compact canonical sidebar thumbnail — the approved rig cropped to the
 * head, tinted by the bot's accent (--bot-accent feeds --face/--light).
 * State skin only (eyes open/closed); motion lives on the full presence,
 * so a long bot list costs no animation. */
export function PersonalBotAvatar({
  name,
  color,
  state,
  roleLabel = 'MUXBOT',
  size = 28,
}: {
  readonly name: string;
  readonly color: PersonalBotColor;
  readonly state: PersonalBotState;
  readonly roleLabel?: string;
  readonly size?: number;
}): JSX.Element {
  const stage = Math.round(size * STAGE_SCALE);
  return (
    <span
      className="pm-avatar"
      style={{ width: size, height: size, ['--bot-accent' as never]: PERSONAL_BOT_COLOR_HEX[color] }}
      aria-hidden="true"
    >
      <span
        className="pm-avatar-stage"
        style={{
          width: stage,
          marginLeft: Math.round(size / 2 - stage * HEAD_CX),
          marginTop: Math.round(size / 2 - stage * HEAD_CY),
        }}
      >
        <MuxBotCharacterV2
          name={name}
          roleLabel={roleLabel}
          state={personalCharacterState(state)}
          animate={false}
          layout="portrait"
        />
      </span>
    </span>
  );
}

/** Latest finished turn → outcome for the shared feedback adapter.
 * Cancelled turns are the user's own stop: no ✓, no ×. */
export function personalLastOutcome(turns: readonly PersonalTurn[]): FinishedOutcome | null {
  let last: PersonalTurn | null = null;
  for (const t of turns) {
    if (t.finishedAt !== null && (last === null || t.finishedAt >= (last.finishedAt ?? ''))) last = t;
  }
  if (last === null) return null;
  if (last.status === 'completed') return { key: last.id, ok: true };
  if (last.status === 'failed' || last.status === 'interrupted') return { key: last.id, ok: false };
  return null;
}

/** Full canonical station — the robot sitting at its desk. Used for the
 * conversation presence, the first-use hero and the create preview. Same
 * rig as Studio; only the accent channel and caller-truth face props. */
export function PersonalBotHero({
  name = 'MuxBot',
  color = 'azure',
  state = 'standby',
  feedback,
  className = 'pm-hero-char',
}: {
  readonly name?: string;
  readonly color?: PersonalBotColor;
  readonly state?: PersonalBotState;
  readonly feedback?: CharacterFeedback;
  readonly className?: string;
}): JSX.Element {
  return (
    <span
      className={className}
      style={{ ['--bot-accent' as never]: PERSONAL_BOT_COLOR_HEX[color] }}
      aria-hidden="true"
      data-pm-state={state}
    >
      <MuxBotCharacterV2
        name={name}
        roleLabel={personalRoleLabel({ engineKind: 'local', providerLabel: 'MU-1' })}
        state={personalCharacterState(state)}
        attention={state === 'waiting-approval'}
        feedback={feedback}
        layout="portrait"
      />
    </span>
  );
}
