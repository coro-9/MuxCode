import { actionableUpdate, AppUpdateDialog, AppUpdateGlyph, useAppUpdate, type AppUpdatePresentation } from "./app-update-menu.js";
// App menu bar (beta.12.5): File / View / Tools / Help as a canonical command
// registry. The menus and the keyboard shortcuts both execute registry
// commands — a visible menu item that cannot run is a contract violation,
// so every item resolves through `run` on the same registry entry.

import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import type { en } from './locales/en.js';
import { Menu, type MenuItem } from './primitives.js';

export type CommandId =
  | 'command-palette' | 'search' | 'current-find' | 'focus-mode' | 'thinking' | 'project-chat' | 'stop' | 'mode-muxcode' | 'mode-muxbot'
  | 'new-chat'
  | 'new-project'
  | 'open-project'
  | 'open-recent'
  | 'close-project'
  | 'exit'
  | 'toggle-sidebar'
  | 'terminal'
  | 'inspect'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'fullscreen'
  | 'plugins'
  | 'skills'
  | 'connections'
  | 'runtime'
  | 'settings'
  | 'help-docs'
  | 'help-shortcuts'
  | 'help-whatsnew'
  | 'help-bug'
  | 'help-about';

export interface AppCommand {
  readonly id: CommandId;
  readonly label: string;
  /** Displayed keyboard hint (text only; the binding is registered in shell). */
  readonly hint?: string;
  readonly enabled: boolean;
  readonly run: () => void;
}

export type CommandRegistry = Readonly<Record<CommandId, AppCommand>>;

/** Fixed menu order. '-' renders a separator; 'recent-list' expands the
 * recent-projects rows inside the File menu. */
export const APP_MENU_LAYOUT = [
  {
    id: 'file' as const,
    items: [
      'new-chat',
      'new-project',
      'open-project',
      '-',
      'recent-list',
      '-',
      'close-project',
      'exit',
    ] as const,
  },
  {
    id: 'view' as const,
    items: [
      'command-palette',
      'current-find',
      'search',
      'toggle-sidebar',
      'terminal',
      'inspect',
      '-',
      'zoom-in',
      'zoom-out',
      'zoom-reset',
      '-',
      'fullscreen',
    ] as const,
  },
  {
    id: 'tools' as const,
    items: [
      'plugins',
      'inspect',
      'skills',
      'connections',
      '-',
      'runtime',
      'settings',
    ] as const,
  },
  {
    id: 'help' as const,
    items: [
      'help-docs',
      'help-shortcuts',
      'help-whatsnew',
      'help-bug',
      '-',
      'help-about',
    ] as const,
  },
];

export type AppMenuId = (typeof APP_MENU_LAYOUT)[number]['id'];

// beta.12.6: dropdown rows are text-only — no icon column. Separators and
// the Open Recent submenu group header remain; accelerators render
// right-aligned via MenuItem.hint.

export interface RecentProjectItem {
  readonly id: string;
  readonly label: string;
}

export function menuLabel(t: typeof en, id: AppMenuId): string {
  if (id === 'file') return t.menuFile;
  if (id === 'view') return t.menuView;
  if (id === 'help') return t.menuHelp;
  return t.menuTools;
}

/** Build the MenuItem list for one menu. Every command item resolves the
 * canonical registry entry — label, hint, enabled, run all come from the
 * registry so menus and shortcuts can never diverge. */
export function menuItems(
  t: typeof en,
  menu: AppMenuId,
  registry: CommandRegistry,
  recents: readonly RecentProjectItem[],
  onOpenRecent: (id: string) => void,
): MenuItem[] {
  const layout = APP_MENU_LAYOUT.find((m) => m.id === menu);
  if (!layout) return [];
  const out: MenuItem[] = [];
  for (const entry of layout.items) {
    if (entry === '-') {
      if (out.length > 0 && out[out.length - 1]?.header !== true)
        out.push({ key: `sep-${out.length}`, label: '', separator: true, header: true });
      continue;
    }
    if (entry === 'recent-list') {
      out.push({ key: 'open-recent', label: t.menuOpenRecent, header: true });
      if (recents.length === 0) {
        out.push({ key: 'open-recent-empty', label: t.menuNoRecent, disabled: true });
      } else {
        for (const p of recents.slice(0, 8)) {
          out.push({
            key: `recent-${p.id}`,
            label: p.label,
            onSelect: () => onOpenRecent(p.id),
          });
        }
      }
      continue;
    }
    const cmd = registry[entry];
    out.push({
      key: cmd.id,
      label: cmd.label,
      hint: cmd.hint,
      disabled: !cmd.enabled,
      onSelect: () => cmd.run(),
    });
  }
  return out;
}

export function AppMenuBar(props: {
  updateScope?: string;
  update?: AppUpdatePresentation;
  t: typeof en;
  registry: CommandRegistry;
  recents: readonly RecentProjectItem[];
  onOpenRecent: (id: string) => void;
}): React.ReactElement {
  const { t } = props;
  const update = useAppUpdate(props.updateScope ?? "app", props.update);
  const available = actionableUpdate(update.state);
  const [updateOpen, setUpdateOpen] = useState(false);
  useEffect(() => { if (!available) setFocusIndex(i => i === 4 ? 3 : i); if (!available && update.state.state !== "downloading" && update.state.state !== "restart-awaiting-approval") setUpdateOpen(false); }, [available, update.state.state]);
  const [open, setOpen] = useState<AppMenuId | null>(null);
  const [focusIndex,setFocusIndex]=useState(0);
  const anchors = useRef<Record<string, HTMLElement | null>>({});
  return (
    <div className="menubar" role="menubar" aria-label={t.menuBar} onKeyDown={event=>{
      const target=event.target as HTMLElement;if(!target.dataset.menu)return;
      const rtl=document.documentElement.dir==='rtl';
      const ids = available ? (rtl ? ['file','view','tools','update','help'] : ['file','view','tools','help','update']) : APP_MENU_LAYOUT.map(m => m.id);
      const current=ids.indexOf(target.dataset.menu!);
      let next=current;
      if(event.key==='ArrowRight')next=(current+(rtl?-1:1)+ids.length)%ids.length;
      else if(event.key==='ArrowLeft')next=(current+(rtl?1:-1)+ids.length)%ids.length;
      else if(event.key==='Home')next=0;else if(event.key==='End')next=ids.length-1;else return;
      event.preventDefault();const id=ids[next];if(id){setFocusIndex(id === 'update' ? 4 : APP_MENU_LAYOUT.findIndex(m => m.id === id));anchors.current[id]?.focus();if(open!==null)setOpen(id === "update" ? null : id as AppMenuId);}
    }}>
      {APP_MENU_LAYOUT.map((m,index) => (
        <span key={m.id} style={{ display: 'inline-flex', ...(m.id === 'help' && available ? { direction: 'ltr' as const } : {}) }}>
          <button
            role="menuitem"
            tabIndex={focusIndex===index?0:-1}
            onFocus={()=>setFocusIndex(index)}
            onKeyDown={event=>{if(event.key==='ArrowDown'){event.preventDefault();setOpen(m.id);}}}
            ref={(el) => {
              anchors.current[m.id] = el;
            }}
            className={open === m.id ? 'menubar-btn active' : 'menubar-btn'}
            data-menu={m.id}
            data-trigger-key={`menu-${m.id}`}
            aria-haspopup="menu"
            aria-expanded={open === m.id}
            onClick={() => setOpen((v) => (v === m.id ? null : m.id))}
            onMouseEnter={() => {
              if (open !== null && open !== m.id) setOpen(m.id);
            }}
          >
            {menuLabel(t, m.id)}
          </button>
          {m.id === 'help' && available && <button role="menuitem" type="button" data-menu="update" data-trigger-key="app-update"
            className="menubar-btn app-update-button" ref={el => { anchors.current.update = el; }} tabIndex={focusIndex === 4 ? 0 : -1}
            aria-label="Update available" title="Update available" aria-haspopup="dialog" aria-expanded={updateOpen}
            onFocus={() => setFocusIndex(4)} onClick={() => { setOpen(null); setUpdateOpen(true); }}
            onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(null); setUpdateOpen(true); } }}><AppUpdateGlyph /></button>}
        </span>
      ))}
      {updateOpen && <AppUpdateDialog update={update} close={() => setUpdateOpen(false)} />}
      {open !== null && (
        <Menu
          id="header-menu"
          triggerKey={`menu-${open}`}
          anchorEl={anchors.current[open]}
          label={menuLabel(t, open)}
          onClose={() => setOpen(null)}
          items={[...menuItems(t, open, props.registry, props.recents, props.onOpenRecent),
            ...(open === 'help' && update.state.state === 'restart-awaiting-approval'
              ? [{ key: 'prepared-update', label: 'Prepared update…', onSelect: () => setUpdateOpen(true) }] : [])]}
        />
      )}
    </div>
  );
}
