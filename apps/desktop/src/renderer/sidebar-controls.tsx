import * as React from 'react';
import { useRef, useState } from 'react';
import { Icon, Menu } from './primitives.js';
import { DISCLOSURE_BASE, disclosureMore, disclosureShown } from './disclosure.js';

/** One disclosure row for either a global list or an explicitly owned list. */
export function ChatDisclosure({ total, visible, controls, moreLabel, lessLabel, onChange }: {
  total: number; visible: number; controls: string;
  moreLabel: string; lessLabel: string; onChange: (visible: number) => void;
}): JSX.Element | null {
  if (total <= DISCLOSURE_BASE) return null;
  const shown = disclosureShown(visible, total);
  const expanded = shown > DISCLOSURE_BASE;
  return <div className="disclosure-row">
    {shown < total && <button className="disclosure-toggle disclosure-more" aria-controls={controls}
      aria-expanded={expanded} onClick={() => onChange(disclosureMore(shown, total))}>{moreLabel}</button>}
    {expanded && <button className="disclosure-toggle disclosure-less" aria-controls={controls}
      aria-expanded={expanded} onClick={() => onChange(DISCLOSURE_BASE)}>{lessLabel}</button>}
  </div>;
}

/** Opening the brand menu is inert; only an explicit menu choice changes mode. */
export function ModeSelector({ mode, onChange }: {
  mode: 'muxcode' | 'muxbot'; onChange?: (mode: 'muxcode' | 'muxbot') => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const label = mode === 'muxcode' ? 'MuxCode' : 'MuxBot';
  return <>
    <button ref={anchor} className="brand-mode" data-trigger-key="mode-switch-trigger"
      aria-label={`${label}: Switch mode`} title={`${label}: Switch mode`}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <span className="mark" aria-hidden="true"><img src="brand/muxcode.png" width="20" height="20" alt="" /></span>
      <span className="brand-name">{label}</span>
      <span className="brand-chevron"><Icon name="chevron-down" size={12} /></span>
    </button>
    {open && <Menu id="header-menu" triggerKey="mode-switch-trigger" anchorEl={anchor.current}
      label="Switch mode" width={180} autoFocus onClose={() => setOpen(false)} items={[
        { key: 'heading', label: 'Switch mode', header: true },
        ...(['muxcode', 'muxbot'] as const).map(value => ({
          key: value, label: value === 'muxcode' ? 'MuxCode' : 'MuxBot',
          checked: mode === value,
          icon: mode === value ? 'check' as const : undefined,
          onSelect: () => { setOpen(false); if (value !== mode) onChange?.(value); },
        })),
      ]} />}
  </>;
}
