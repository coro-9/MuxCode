// Approved-V2 portrait: the SAME character rig as the scene stations
// (layout='portrait' hides only the identity caption). The avatar frame
// crops to the head region of the unchanged 520×440 artwork — same mascot,
// never a generic icon, never a redrawn head.

import * as React from 'react';
import type { MuxBotAssignment, MuxBotDetail } from '../../muxbot/contracts.js';
import { MuxBotCharacterV2 } from './approved-v2/MuxBotCharacterV2.js';
import { characterPropsFor } from './companion-adapter.js';

// Head crop inside the approved artwork: the face/head shell occupies
// roughly x 150–375, y 40–240 of the 520×440 viewBox. The inner stage is
// enlarged past the frame so the head fills the avatar square. Exported for
// the Personal surface, which reuses the SAME crop + rig (never a redraw).
export const HEAD_CX = 263 / 520;
export const HEAD_CY = 150 / 440;
export const STAGE_SCALE = 2.35;

export function BotAvatar({
  detail,
  deltas = {},
  bot,
  size = 26,
  selected,
  onSelect,
}: {
  readonly detail: MuxBotDetail;
  readonly deltas?: Readonly<Record<string, string>>;
  readonly bot: MuxBotAssignment;
  readonly size?: number;
  readonly selected?: boolean;
  readonly onSelect?: ((botId: string) => void) | undefined;
}): JSX.Element {
  const office = detail.offices.find((o) => o.id === bot.officeId);
  const props = characterPropsFor(detail, deltas, bot, office, { layout: 'portrait' });
  const stage = Math.round(size * STAGE_SCALE);
  return (
    <span
      className={`mb-bot-avatar${selected ? ' mb-selected' : ''}`}
      style={{ width: size, height: size }}
      onClick={onSelect ? () => onSelect(bot.id) : undefined}
      role={onSelect ? 'button' : undefined}
      title={bot.name}
    >
      <span
        className="mb-bot-avatar-stage"
        style={{
          width: stage,
          marginLeft: Math.round(size / 2 - stage * HEAD_CX),
          marginTop: Math.round(size / 2 - stage * HEAD_CY),
        }}
      >
        <MuxBotCharacterV2 {...props} />
      </span>
    </span>
  );
}
