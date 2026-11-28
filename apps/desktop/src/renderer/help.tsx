// Help menu surfaces (beta.12.5): every Help item opens a real in-app
// surface — no dead placeholders, no unverified external links.

import * as React from 'react';
import type { RuntimeStatusReport } from '@muse-code-desktop/shared-contracts';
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
  readonly updateMessage?: string;
  readonly onClose: () => void;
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
            <dd>{props.updateMessage ??
              'Automatic updates are unavailable until a trusted Windows release channel is configured.'}</dd>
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
