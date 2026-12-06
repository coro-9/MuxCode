// Help menu surfaces (beta.12.5): every Help item opens a real in-app
// surface — no dead placeholders, no unverified external links.

import * as React from 'react';
import type { AppUpdateState, RuntimeStatusReport } from '@muse-code-desktop/shared-contracts';
import type { en } from './locales/en.js';
import { Dialog, ProductMark } from './primitives.js';
import { copyDiagnosticsText } from './diagnostics-clipboard.js';

export type HelpView = 'docs' | 'shortcuts' | 'whatsnew' | 'bug' | 'about';

interface HelpSurfaceProps {
  readonly t: typeof en;
  readonly view: HelpView;
  /** Prebuilt, secret-free diagnostics text for the bug-report surface. */
  readonly diagnostics: string;
  readonly appVersion: string | null;
  /**
   * MAIN-validated release facts (RuntimeStatusReport). Absent or any state
   * other than 'configured' renders the honest no-contact message — the
   * renderer cannot supply or widen the value.
   */
  readonly supportContact?: RuntimeStatusReport['supportContact'];
  readonly update?: AppUpdateState;
  readonly onClose: () => void;
}

function updateMessage(update?: AppUpdateState): string {
  switch (update?.state) {
    case 'checking':
      if (update.reason === 'waiting-for-github-rate-limit') return 'GitHub temporarily limited update checks. Keep MuxCode open and it will retry once after the limit resets.';
      return 'Checking the signed Windows release on GitHub.';
    case 'verified-available':
      return 'A verified Windows update is available.';
    case 'downloading':
      return 'Downloading and verifying the Windows update. Keep MuxCode open.';
    case 'restart-awaiting-approval':
      return 'The update is ready to install when you quit MuxCode normally.';
    case 'current':
      if (update.reason === 'update-prepared-for-normal-exit') return 'The update is ready to install when you quit MuxCode normally.';
      if (update.reason === 'accepted-preparation-expired') return 'The staged update expired. MuxCode will check for a newer eligible release.';
      return 'No newer eligible Windows release was found.';
    case 'disabled':
      if (update.reason === 'authority-helper-absent') return 'The Windows update helper is missing. Run the official Setup for your installed version to complete enrollment.';
      if (update.reason === 'authority-protection') return 'Windows could not verify the installed update helper or its permissions.';
      if (update.reason === 'authority-bootstrap') return 'MuxCode could not connect to its protected Windows update service. Open MuxCode normally under the account that installed it.';
      if (update.reason === 'authority-identity' || update.reason === 'authority-executable') return 'The running MuxCode copy could not be matched to the enrolled Windows installation.';
      if (update.reason === 'authority-observation') return 'The Windows update service could not verify its signed time, policy, or saved update record.';
      if (update.reason === 'installed-security-capability-unconfigured') return 'Windows update enrollment could not be confirmed for this installation. Open MuxCode under the account that installed it and check the original Setup result.';
      return 'Windows updates are unavailable in this session.';
    case 'blocked':
    case 'error':
      if (update.reason === 'github-rate-limited') return 'GitHub temporarily limited update checks on this network. Reopen MuxCode after the limit resets.';
      if (update.reason === 'github-discovery-rejected') return 'MuxCode could not verify the release from GitHub. Check your connection and reopen MuxCode later.';
      if (update.reason === 'update-download-deadline') return 'The package download timed out. Reopen MuxCode to try again.';
      return 'The Windows update check could not finish. Copy the startup timing file if you contact support.';
    default:
      return 'Windows update status is unavailable for this session.';
  }
}

/** One presentation of MAIN's validated status in About and Report Bug. Text
 * only: no HTML sink, automatic browser/mail launch or diagnostics submission. */
function SupportContactNotice({ contact }: { readonly contact: HelpSurfaceProps['supportContact'] }): React.ReactElement {
  return contact?.state === 'configured' && contact.display ? (
    <p role="note">Configured support/security contact: {contact.display}. Copying diagnostics does not send a report. Verify that the destination accepts private vulnerability reports before sharing sensitive details.</p>
  ) : (
    <p role="note">This build has no configured support or private security contact. Copying diagnostics does not send a report. Keep vulnerability details private until a verified private reporting route is available.</p>
  );
}

/** Every binding that actually exists in Shell; keep in sync with KEYMAP. */
const SHORTCUTS: readonly { keys: string; action: keyof typeof en }[] = [
  { keys: 'Ctrl+K', action: 'helpShortcutSearch' },
  { keys: 'Ctrl+B', action: 'menuToggleSidebar' },
  { keys: 'Ctrl+`', action: 'menuTerminal' },
  { keys: 'Ctrl+Shift+F', action: 'focusMode' },
  { keys: 'Ctrl+Enter', action: 'helpShortcutSend' },
  { keys: 'Ctrl+=', action: 'menuZoomIn' },
  { keys: 'Ctrl+-', action: 'menuZoomOut' },
  { keys: 'Ctrl+0', action: 'menuZoomReset' },
  { keys: 'F1', action: 'helpShortcuts' },
  { keys: 'F11', action: 'menuFullScreen' },
];

export function HelpSurface(props: HelpSurfaceProps): React.ReactElement {
  const { t, view, onClose } = props;
  const [copied, setCopied] = React.useState(false);
  const [copyFailed, setCopyFailed] = React.useState(false);

  if (view === 'about') {
    return (
      <Dialog title={t.helpAbout} triggerKey="menu-help" onCancel={onClose}>
        <div className="help-about">
          <ProductMark size={32} />
          <h2 className="help-app-name">MuxCode</h2>
          <p className="muted">{t.helpAboutTagline}</p>
          <dl className="help-facts">
            <dt>{t.helpVersion}</dt>
            <dd>{props.appVersion ?? t.helpVersionUnknown}</dd>
            <dt>{t.helpChannel}</dt>
            <dd>beta</dd>
            <dt>Updates</dt>
            <dd>{updateMessage(props.update)}</dd>
          </dl>
          <SupportContactNotice contact={props.supportContact} />
        </div>
      </Dialog>
    );
  }

  if (view === 'shortcuts') {
    return (
      <Dialog title={t.helpShortcuts} triggerKey="menu-help" onCancel={onClose}>
        <table className="help-shortcut-table">
          <tbody>
            {SHORTCUTS.map((row) => (
              <tr key={row.keys}>
                <td className="help-keys"><kbd>{row.keys}</kbd></td>
                <td>{t[row.action]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Dialog>
    );
  }

  if (view === 'docs') {
    return (
      <Dialog title={t.helpDocs} triggerKey="menu-help" onCancel={onClose} wide>
        <div className="help-docs">
          <section>
            <h3>{t.helpDocsGettingStarted}</h3>
            <p>{t.helpDocsGettingStartedBody}</p>
          </section>
          <section>
            <h3>{t.helpDocsProviders}</h3>
            <p>{t.helpDocsProvidersBody}</p>
          </section>
          <section>
            <h3>{t.helpDocsApprovals}</h3>
            <p>{t.helpDocsApprovalsBody}</p>
          </section>
          <section>
            <h3>{t.helpDocsInspect}</h3>
            <p>{t.helpDocsInspectBody}</p>
          </section>
          <section>
            <h3>{t.helpDocsSkills}</h3>
            <p>{t.helpDocsSkillsBody}</p>
          </section>
          <section>
            <h3>Local data and recovery</h3>
            <p>Your Profile and work stay on this device. There is no automatic cloud sync; signing in does not restore unsynced chats or files.</p>
            <p>Use Stop before recovering interrupted work, then inspect the visible results before retrying. Reconnect does not automatically replay a turn. Keep the original project and app data; do not reset or delete them to dismiss an error.</p>
            <p>An unavailable file card cannot reconstruct its original bytes. If you still have the original, attach it again in the intended conversation.</p>
          </section>
        </div>
      </Dialog>
    );
  }

  if (view === 'whatsnew') {
    return (
      <Dialog title={t.helpWhatsNew} triggerKey="menu-help" onCancel={onClose}>
        <div className="help-docs">
          <p className="muted">{props.appVersion ?? ''}</p>
          <ul className="help-notes">
            <li>{t.helpWhatsNew1}</li>
            <li>{t.helpWhatsNew2}</li>
            <li>{t.helpWhatsNew3}</li>
            <li>{t.helpWhatsNew4}</li>
            <li>{t.helpWhatsNew5}</li>
          </ul>
        </div>
      </Dialog>
    );
  }

  // 'bug'
  return (
    <Dialog title={t.helpReportBug} triggerKey="menu-help" onCancel={onClose}>
      <div className="help-bug">
        <p className="muted">{t.helpReportBugBody}</p>
        <SupportContactNotice contact={props.supportContact} />
        <p className="muted">Preview before sharing. Do not add keys, tokens, auth files, private project content or a whole app-data folder.</p>
        <textarea
          className="help-diagnostics"
          readOnly
          rows={10}
          value={props.diagnostics}
          aria-label={t.helpDiagnostics}
        />
        <div className="dialog-actions">
          <button
            type="button"
            onClick={() => {
              setCopyFailed(false);
              setCopied(false);
              void copyDiagnosticsText(props.diagnostics)
                .then(() => setCopied(true))
                .catch(() => setCopyFailed(true));
            }}
          >
            {copied ? t.helpDiagnosticsCopied : t.helpCopyDiagnostics}
          </button>
        </div>
        {copyFailed && <p role="status">{t.clipboardUnavailable}</p>}
      </div>
    </Dialog>
  );
}
