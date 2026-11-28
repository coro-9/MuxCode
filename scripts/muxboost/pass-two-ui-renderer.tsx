import * as React from "react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MuxBoostPage } from "../../apps/desktop/src/renderer/muxboost/page.js";
import { AssistRow } from "../../apps/desktop/src/renderer/muxboost/assist-row.js";
import type { TurnAssistResult } from "../../apps/desktop/src/muxboost/pass2-contracts.js";
let beats = 0,
  maxGap = 0,
  last = performance.now();
setInterval(() => {
  const now = performance.now();
  maxGap = Math.max(maxGap, now - last);
  last = now;
  beats++;
}, 50);
(window as any).uiHealth = () => ({
  beats,
  maxGap,
  overflow: document.documentElement.scrollWidth > innerWidth,
});
function Harness(): React.ReactElement {
  const [result, setResult] = useState<TurnAssistResult>();
  (window as any).showResult = setResult;
  return (
    <div className="settings">
      <nav className="settings-nav">
        <h3>MuxCode</h3>
        <button className="active">MuxBoost</button>
      </nav>
      <main className="settings-body">
        <h2>MuxBoost</h2>
        <AssistRow
          result={result}
          onCopy={(text) => {
            (window as any).copiedSupplement = text;
          }}
        />
        <MuxBoostPage
          projects={[{ id: "dev", label: "Disposable source fixture" }]}
        />
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Harness />);
