// MuxActivityAvatar — lightweight Mux head/visor identity for dense rows.
// The full interactive MuxBotCharacterV2 rig stays on hero surfaces (Office
// scene, Details drawer, Tasks step avatars); activity rows need only a
// static ~24px identity mark — plain inline SVG, no observers, no motion.

import * as React from 'react';

export function MuxActivityAvatar({
  name,
  size = 24,
  onSelect,
  botId,
}: {
  readonly name: string;
  readonly size?: number;
  readonly onSelect?: ((botId: string) => void) | undefined;
  readonly botId?: string;
}): JSX.Element {
  const body = (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      className="mb-activity-avatar-svg"
    >
      {/* pearl head shell */}
      <rect x="4" y="6" width="16" height="13" rx="5.5" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.2" />
      {/* visor */}
      <rect x="6.4" y="10" width="11.2" height="5" rx="2.5" fill="var(--canvas)" stroke="var(--border)" strokeWidth="0.8" />
      {/* crescent eyes */}
      <path d="M9 13.2a1.7 1.7 0 0 0 2.2 0" fill="none" stroke="var(--accent)" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M12.8 13.2a1.7 1.7 0 0 0 2.2 0" fill="none" stroke="var(--accent)" strokeWidth="1.1" strokeLinecap="round" />
      {/* antenna + tip lamp */}
      <line x1="12" y1="6" x2="12" y2="3.4" stroke="var(--border)" strokeWidth="1" strokeLinecap="round" />
      <circle cx="12" cy="2.6" r="1.1" fill="var(--accent)" />
    </svg>
  );
  if (onSelect && botId) {
    return (
      <span
        className="mb-activity-avatar"
        role="button"
        tabIndex={0}
        title={name}
        onClick={() => onSelect(botId)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(botId);
          }
        }}
      >
        {body}
      </span>
    );
  }
  return (
    <span className="mb-activity-avatar" title={name}>
      {body}
    </span>
  );
}
