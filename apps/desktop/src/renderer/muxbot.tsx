// MuxBot application mode (beta.13.12 §11-§16): a genuine isolated app
// mode — not a provider, not a conversation kind. Shell renders this scene
// in place of the MuxCode workbench while every Shell hook stays mounted,
// so the Code-mode round-trip preserves route/chat/draft/model/focus/rail
// state verbatim. Nothing here sends, opens sessions, or runs tools:
// the switch and this surface are presentational only.

import * as React from 'react';
import type { LocalProfile } from '@muse-code-desktop/shared-contracts';
import type { en } from './locales/en.js';
import { TitleBand } from './shell.js';
import { ProfileFrame } from './frames.js';
import { AvatarView } from './profile.js';
import { ModeSelector } from './sidebar-controls.js';
import { Icon, ProductMark } from './primitives.js';
import type { PersonalState } from './personal/state.js';
import { reportTarget, type StudioReportTarget } from './muxbot/report-navigation.js';

type T = typeof en;

/** Personal is a lazy chunk too — MuxCode mode never pays for it either. */
const PersonalPage = React.lazy(() => import('./personal/page.js').then((m) => ({ default: m.PersonalPage })));

export type MuxBotView = 'personal' | 'studio';
const VIEW_KEY = 'muxbot.view';
function initialView(): MuxBotView {
  try {
    return globalThis.localStorage?.getItem(VIEW_KEY) === 'studio' ? 'studio' : 'personal';
  } catch {
    return 'personal';
  }
}

export interface MuxBotSceneProps {
  readonly t: T;
  readonly dir: 'ltr' | 'rtl';
  /** Shared application menus (same registry as the workbench). */
  readonly menus?: React.ReactNode;
  readonly profile: LocalProfile;
  readonly assetUrl: string | null;
  readonly profileAnchorRef: React.RefObject<HTMLButtonElement>;
  readonly profileOpen: boolean;
  readonly onProfileToggle: () => void;
  /** Shared overlay surfaces — identical nodes as the workbench footer. */
  readonly accountMenu: React.ReactNode;
  readonly profileEditor: React.ReactNode;
  readonly helpSurface: React.ReactNode;
  readonly closeModal: React.ReactNode;
  /** Background truth only: a MuxCode task is still running. */
  readonly codeRunning: boolean;
  readonly approvalPending: boolean;
  readonly onModeChange?: (mode: 'muxcode' | 'muxbot') => void;
  readonly sidebarCollapsed?: boolean;
  readonly sidebarHidden?: boolean;
  /** Personal-mode state — owned by the Shell so it survives mode flips. */
  readonly personal: PersonalState;
  /** Opens the app-wide General settings (the background/tray preference
   * Personal connectivity points at — no second settings system). */
  readonly onOpenGeneralSettings?: () => void;
  /** Opens the MuxCode Plugins gallery — Personal connector reconnects
   * point there (account flows never run inside Personal). */
  readonly onOpenPlugins?: () => void;
}

/** Full MuxBot application scene: own brand, minimal rail, dedicated stage.
 * Shares the Profile/Settings/Connections implementation through the same
 * rendered nodes the workbench uses (§14). */
export function MuxBotScene({
  t,
  dir,
  menus,
  profile,
  assetUrl,
  profileAnchorRef,
  profileOpen,
  onProfileToggle,
  accountMenu,
  profileEditor,
  helpSurface,
  closeModal,
  codeRunning,
  approvalPending,
  onModeChange,
  sidebarCollapsed,
  sidebarHidden = false,
  personal,
  onOpenGeneralSettings,
  onOpenPlugins,
}: MuxBotSceneProps): JSX.Element {
  const [navSlot, setNavSlot] = React.useState<HTMLElement | null>(null);
  const [reportNavigation, setReportNavigation] = React.useState<StudioReportTarget | null>(null);
  React.useEffect(() => {
    const open = (event: Event): void => {
      const target = reportTarget((event as CustomEvent<unknown>).detail);
      if (!target) return;
      setReportNavigation(target);
      setView('studio');
      setSeen(s => ({...s, studio: true}));
    };
    window.addEventListener('muxcode:studio-report-open', open);
    return () => window.removeEventListener('muxcode:studio-report-open', open);
  }, []);
  // [Personal | Studio] — navigation only. Switching never cancels work:
  // both panes stay mounted once visited (state preserved, motion gated by
  // visibility). The choice persists like the command-deck collapse does.
  const [view, setView] = React.useState<MuxBotView>(initialView);
  const [seen, setSeen] = React.useState<Readonly<Record<MuxBotView, boolean>>>(() => {
    const v = initialView();
    return { personal: v === 'personal', studio: v === 'studio' };
  });
  const choose = (v: MuxBotView): void => {
    if (v === view) return;
    setView(v);
    setSeen((s) => ({ ...s, [v]: true }));
    try {
      globalThis.localStorage?.setItem(VIEW_KEY, v);
    } catch {
      /* presentation-only preference */
    }
  };
  return (
    <div className="shell muxbot-shell" dir={dir} data-app-mode="muxbot" data-muxbot-view={view}>
      <TitleBand crumb={null} menus={menus} />
      {closeModal}
      <div className="shell-body">
        <nav className={`rail muxbot-rail${sidebarHidden ? ' rail-hidden' : sidebarCollapsed ? ' rail-collapsed' : ''}`} aria-label={t.appMuxBot} aria-hidden={sidebarHidden}>
          <div className="brand">
            <ModeSelector mode="muxbot" onChange={onModeChange} />
          </div>
          {/* The ONE contextual MuxBot sidebar. Its contents follow the mode:
            * Personal portals its bot list here, Studio its project list —
            * only the active mode receives the host, so they never stack. */}
          <div className="muxbot-rail-projects" data-muxbot-sidebar={view} ref={setNavSlot} />
          {/* One compact account row, shared with the workbench. */}
          <div className="rail-footer">
            <span data-trigger-key="profile-trigger" className="profile-trigger">
              <button
                ref={profileAnchorRef}
                className="profile-footer"
                onClick={onProfileToggle}
                aria-label={t.profile}
                aria-expanded={profileOpen}
                aria-haspopup="menu"
              >
                <ProfileFrame
                  frame={profile.frameStyle}
                  accent={profile.accentId}
                  size={24}
                >
                  <AvatarView
                    avatar={profile.avatar}
                    displayName={profile.displayName}
                    assetUrl={assetUrl}
                    size={24}
                  />
                </ProfileFrame>
                <span className="profile-id">
                  <strong>{profile.displayName ?? t.accountFallback}</strong>
                </span>
                <span className="profile-more"><Icon name="kebab" /></span>
              </button>
            </span>
          </div>
          {accountMenu}
          {profileEditor}
        </nav>
        <section className="center route-muxbot">
          {/* The ONE MuxBot product switch, on the product's own surface —
            * not the global sidebar. Lives outside both panes so it stays
            * reachable when the rail is collapsed or hidden. */}
          <div className="muxbot-modebar">
            <span className="muxbot-modebar-title">{t.appMuxBot}</span>
            <div className="muxbot-view-switch" role="tablist" aria-label="MuxBot view">
              <button
                type="button"
                role="tab"
                data-muxbot-view="personal"
                className={view === 'personal' ? 'muxbot-view-tab active' : 'muxbot-view-tab'}
                aria-selected={view === 'personal'}
                onClick={() => choose('personal')}
              >
                {t.muxBotViewPersonal}
              </button>
              <button
                type="button"
                role="tab"
                data-muxbot-view="studio"
                className={view === 'studio' ? 'muxbot-view-tab active' : 'muxbot-view-tab'}
                aria-selected={view === 'studio'}
                onClick={() => choose('studio')}
              >
                {t.muxBotViewStudio}
              </button>
            </div>
            {(codeRunning || approvalPending) && (
              <span className="muxbot-modebar-status muted small" role="status">
                {codeRunning ? t.muxBotCodeRunning : null}
                {codeRunning && approvalPending ? ' ' : null}
                {approvalPending ? t.muxBotApprovalWaiting : null}
              </span>
            )}
          </div>
          {seen.personal && (
            <div className="muxbot-pane" data-muxbot-pane="personal" hidden={view !== 'personal'}>
              <React.Suspense
                fallback={
                  <div className="muxbot-stage">
                    <span className="muxbot-mark" aria-hidden="true">
                      <ProductMark size={40} />
                    </span>
                    <p className="muted">{t.muxBotStageNote}</p>
                  </div>
                }
              >
                <PersonalPage state={personal} navSlot={view === 'personal' ? navSlot : null} t={t} onOpenGeneralSettings={onOpenGeneralSettings} onOpenPlugins={onOpenPlugins} />
              </React.Suspense>
            </div>
          )}
          {seen.studio && (
            <div className="muxbot-pane" data-muxbot-pane="studio" hidden={view !== 'studio'}>
              <MuxBotSurface
                reportNavigation={reportNavigation}
                onReportNavigated={() => setReportNavigation(null)}
                active={view === 'studio'}
                t={t}
                codeRunning={codeRunning}
                approvalPending={approvalPending}
                navSlot={view === 'studio' ? navSlot : null}
              />
            </div>
          )}
        </section>
      </div>
      {helpSurface}
    </div>
  );
}

/** The real workspace is a lazily-loaded chunk so MuxCode mode never pays
 * for the scene (contract §22). */
const MuxBotWorkspace = React.lazy(() => import('./muxbot/workspace.js'));

/** Scene-ready MuxBot surface: mounts the real workspace and reports
 * background MuxCode work honestly. */
export function MuxBotSurface({
  reportNavigation,
  onReportNavigated,
  t,
  codeRunning,
  approvalPending,
  navSlot,
  active = true,
}: {
  readonly reportNavigation?: StudioReportTarget | null;
  readonly onReportNavigated?: () => void;
  readonly t: T;
  readonly codeRunning: boolean;
  readonly approvalPending: boolean;
  readonly navSlot?: HTMLElement | null;
  readonly active?: boolean;
}): JSX.Element {
  return (
    <React.Suspense
      fallback={
        <div className="muxbot-stage">
          <span className="muxbot-mark" aria-hidden="true">
            <ProductMark size={40} />
          </span>
          <h2>{t.muxBotStageTitle}</h2>
          <p className="muted">{t.muxBotStageNote}</p>
          {(codeRunning || approvalPending) && (
            <p className="muted small muxbot-bg-status" role="status">
              {codeRunning ? t.muxBotCodeRunning : null}
              {codeRunning && approvalPending ? ' ' : null}
              {approvalPending ? t.muxBotApprovalWaiting : null}
            </p>
          )}
        </div>
      }
    >
      <MuxBotWorkspace reportNavigation={reportNavigation} onReportNavigated={onReportNavigated} active={active} t={t} codeRunning={codeRunning} approvalPending={approvalPending} navSlot={navSlot} />
    </React.Suspense>
  );
}
