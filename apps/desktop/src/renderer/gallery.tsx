// Fixture gallery: every primitive rendered in light/dark × LTR/RTL using
// the real components and central tokens. Built by scripts/build-gallery.mjs
// into dist-dev/ (never shipped). Visual review happens on Windows; layout
// rules themselves are unit-tested (place-popover/overlay/tokens suites).

import { Button, Dialog, Drawer, Field, Icon, IconButton, Menu, Meter, ProductMark, SearchInput, Tabs, type IconName } from './primitives.js';

const ICONS: IconName[] = [
  'm', 'plus', 'search', 'kebab', 'x', 'check', 'copy', 'chevron-down', 'chevron-back',
  'gear', 'pin', 'archive', 'command', 'send', 'paperclip', 'alert',
  'folder', 'message', 'user', 'eye', 'cpu', 'shield', 'card', 'info',
  'code', 'terminal', 'globe', 'cube', 'layers', 'book', 'database',
  'spark', 'flask', 'puzzle', 'gamepad', 'camera', 'wrench', 'chart',
  'blocks', 'activity', 'focus', 'minimize', 'palette', 'message-plus',
  'gauge', 'logout', 'server', 'package', 'mobile', 'desktop', 'bot',
  'brain', 'file-text', 'pen-tool', 'rocket', 'git-branch', 'bell', 'power',
  'arrow-up', 'star',
];

function Section({ title, children }: { title: string; children: React.ReactNode }): JSX.Element {
  return (
    <section className="gal-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function GalleryPage(): JSX.Element {
  return (
    <div className="gal-root">
      <header className="gal-head">
        <ProductMark size={32} />
        <div>
          <h1>Primitive fixtures</h1>
          <p className="gal-sub">Real components · central tokens · no mocks</p>
        </div>
      </header>

      <Section title="Buttons">
        <div className="gal-row">
          <Button variant="primary">Send</Button>
          <Button>Default</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Remove</Button>
          <Button small>Small</Button>
          <Button disabled>Disabled</Button>
        </div>
        <div className="gal-row">
          <IconButton icon="plus" label="New chat" />
          <IconButton icon="search" label="Search" />
          <IconButton icon="kebab" label="Conversation actions" />
          <IconButton icon="gear" label="Settings" />
        </div>
      </Section>

      <Section title="Icon family (16px strokes, currentColor)">
        <div className="gal-grid">
          {ICONS.map((n) => (
            <span key={n} className="gal-icon-cell" title={n}>
              <Icon name={n} />
              <code>{n}</code>
            </span>
          ))}
        </div>
      </Section>

      <Section title="Menu (nonmodal popover)">
        <p className="gal-desc">Fixture menu is posed in-flow; live placement is unit-tested (place-popover suite).</p>
        <Menu
          id="header-menu"
          triggerKey="gal"
          anchorEl={null}
          label="Conversation actions"
          items={[
            { key: 'rename', label: 'Rename conversation with a very long name that must not clip actions', icon: 'message', onSelect: () => undefined },
            { key: 'pin', label: 'Pin', icon: 'pin', onSelect: () => undefined },
            { key: 'archive', label: 'Archive', icon: 'archive', onSelect: () => undefined },
            { key: 'remove', label: 'Remove', icon: 'x', danger: true, onSelect: () => undefined },
          ]}
          onClose={() => undefined}
        />
      </Section>

      <Section title="Dialog (modal, destructive cancels)">
        <Dialog title="Remove project reference?" triggerKey="gal" onCancel={() => undefined}>
          <p>This removes the reference only. No project files are deleted.</p>
          <div className="dialog-actions">
            <Button variant="ghost">Keep editing</Button>
            <Button variant="danger">Remove reference</Button>
          </div>
        </Dialog>
      </Section>

      <Section title="Drawer (explicit side panel)">
        <Drawer title="Activity" triggerKey="gal" onClose={() => undefined}>
          <p>Pending approvals and unread completions land here.</p>
        </Drawer>
      </Section>

      <Section title="Search fields">
        <div className="gal-col">
          <SearchInput value="" onChange={() => undefined} label="Search settings" placeholder="Search settings…" />
          <SearchInput value="usage" onChange={() => undefined} label="Search settings" />
        </div>
      </Section>

      <Section title="Meters (allowance bars)">
        <div className="gal-col">
          <Meter label="Current window" trailing="99% left" value={99} />
          <Meter label="Weekly" trailing="Unavailable" value={null} statusNote="Not exposed by this host" />
        </div>
      </Section>

      <Section title="Tabs (profile editor)">
        <Tabs
          items={[{ key: 'identity', label: 'Identity' }, { key: 'appearance', label: 'Appearance' }]}
          active="identity"
          onSelect={() => undefined}
          label="Profile editor"
        />
      </Section>

      <Section title="Field rows (settings)">
        <Field label="Theme" helper="Follows the OS when set to System." controlId="gal-theme">
          <select id="gal-theme"><option>System</option></select>
        </Field>
      </Section>

      <Section title="Type scale">
        <p className="gal-title">Page title 20/28</p>
        <p className="gal-prose">Chat prose 15/24 — readable column, never shrunk to fix clipping.</p>
        <p className="gal-ui">UI text 13/20 semibold section titles look like this.</p>
        <p className="gal-desc">Descriptions 12/18 carry secondary explanations.</p>
        <p className="gal-code">monospace 13/20 — code, paths, IDs only</p>
      </Section>

      <Section title="Status pairs (never color alone)">
        <div className="gal-row">
          <span className="gal-chip gal-chip-ok"><Icon name="check" /> Ready</span>
          <span className="gal-chip gal-chip-warn"><Icon name="alert" /> Stale snapshot</span>
          <span className="gal-chip gal-chip-bad"><Icon name="x" /> Unavailable</span>
        </div>
      </Section>
    </div>
  );
}
