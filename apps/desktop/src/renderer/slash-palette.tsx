import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ProviderCommand } from "@muse-code-desktop/shared-contracts";
export function slashQuery(text: string): string | null {
  const match = /^\/([a-z0-9:_-]*)$/i.exec(text);
  return match ? match[1].toLowerCase() : null;
}
export function filterCommands(
  commands: readonly ProviderCommand[],
  query: string,
): readonly ProviderCommand[] {
  return commands.filter((c) =>
    `${c.name} ${c.description}`.toLowerCase().includes(query),
  );
}
/** Nonmodal listbox: editor keeps focus and owns keyboard/IME behavior. */
export function SlashPalette({
  anchor,
  commands,
  active,
  provider,
  onSelect,
  onClose,
}: {
  anchor: HTMLTextAreaElement | null;
  commands: readonly ProviderCommand[];
  active: number;
  provider: string;
  onSelect: (c: ProviderCommand) => void;
  onClose: () => void;
}): React.ReactElement | null {
  const list = useRef<HTMLDivElement>(null),
    [box, setBox] = useState({ left: 8, top: 8, width: 360, height: 200 });
  useLayoutEffect(() => {
    const place = () => {
      if (!anchor) return;
      const r = anchor.getBoundingClientRect(),
        width = Math.min(560, window.innerWidth - 16),
        height = Math.min(
          320,
          Math.max(48, r.top - 16),
          56 + Math.max(1, commands.length) * 58,
        );
      setBox({
        left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
        top: Math.max(8, r.top - height - 8),
        width,
        height,
      });
    };
    place();
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    if (anchor) observer.observe(anchor);
    return () => {
      window.removeEventListener("resize", place);
      observer.disconnect();
    };
  }, [anchor, commands.length]);
  useLayoutEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);
  useLayoutEffect(() => {
    const outside = (event: PointerEvent) => {
      if (
        !list.current?.contains(event.target as Node) &&
        event.target !== anchor
      )
        onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [anchor, onClose]);
  if (!anchor) return null;
  return createPortal(
    <section
      ref={list}
      className="slash-palette"
      style={{
        left: box.left,
        top: box.top,
        width: box.width,
        maxHeight: box.height,
      }}
      aria-label={`${provider} commands`}
      onMouseDown={(e) => e.preventDefault()}
    >
      <p className="slash-heading">
        {provider}
        <span>Commands</span>
      </p>
      <div
        className="slash-options"
        role="listbox"
        id="composer-commands"
        aria-label={`${provider} commands`}
      >
        {commands.map((c, i) => (
          <div
            key={c.commandId}
            id={`composer-command-${i}`}
            role="option"
            aria-selected={i === active}
            aria-disabled={c.availability !== "available"}
            className="slash-option"
            onClick={() => onSelect(c)}
          >
            <span className="slash-name">
              /{c.name}
              <small>
                {c.mayInvokeModel === false
                  ? "LOCAL"
                  : c.mayInvokeModel === true
                    ? "AI"
                    : ""}
              </small>
            </span>
            <span className="slash-description">
              {c.availability === "available"
                ? c.description
                : c.unavailableReason}
            </span>
            <span className="slash-source">
              {c.source === "MUXCODE_UI_ALIAS"
                ? "MuxCode shortcut"
                : c.source === "PROVIDER_SKILL"
                  ? "Provider Skill"
                  : "Provider command"}
            </span>
          </div>
        ))}
        {!commands.length && (
          <p className="slash-empty">
            No supported command matches. Nothing will be sent as a command.
          </p>
        )}
      </div>
    </section>,
    document.body,
  );
}
