import { memo, useEffect, useRef } from 'react';
import { mountCharacterV2, type CharacterProps, type CharacterController } from './character-v2.mjs';
// Adapter delta (recorded): the kit's `import './character-v2.css'` is removed
// — this project's bundlers have no .css loader, and the CSP (style-src 'self')
// already ships the stylesheet through <link href="./muxbot/approved-v2/character-v2.css">
// in index.html. Character logic and artwork below remain verbatim.

/** Exact approved V2 artwork: React manages lifecycle, not a second drawing. */
// Unchanged primitive props must not rebuild faces/output or force fit()
// during unrelated chat state updates. Motion remains owned by the kit.
export const MuxBotCharacterV2 = memo(function MuxBotCharacterV2(props: CharacterProps) {
  const host = useRef<HTMLDivElement>(null);
  const controller = useRef<CharacterController | null>(null);
  const latest = useRef(props);
  const applied = useRef<CharacterProps | null>(null);
  latest.current = props;

  useEffect(() => {
    if (!host.current) return;
    const mounted = mountCharacterV2(host.current, latest.current);
    controller.current = mounted;
    applied.current = latest.current;
    return () => {
      controller.current = null;
      applied.current = null;
      mounted.destroy();
    };
  }, []);

  useEffect(() => {
    if (applied.current === props) return;
    controller.current?.update(props);
    applied.current = props;
  }, [props]);

  return <div ref={host} className="muxbot-approved-v2-host" data-muxbot-character="approved-v2" />;
});
