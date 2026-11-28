import * as React from "react";
import { createRoot } from "react-dom/client";
import { MuxBoostPage } from "../../apps/desktop/src/renderer/muxboost/page.js";
let beats = 0,
  maxDelay = 0,
  previous = performance.now();
setInterval(() => {
  const now = performance.now();
  maxDelay = Math.max(maxDelay, now - previous);
  previous = now;
  beats++;
}, 50);
(window as any).muxBoostUiHealth = () => ({
  beats,
  maxDelay,
  overflow: document.documentElement.scrollWidth > window.innerWidth,
});
createRoot(document.getElementById("root")!).render(
  <div className="settings">
    <nav className="settings-nav">
      <h3>MuxCode</h3>
      <button>General</button>
      <button>Appearance</button>
      <button className="active">MuxBoost</button>
    </nav>
    <main className="settings-body">
      <h2>MuxBoost</h2>
      <MuxBoostPage projects={[{ id: "dev", label: "MuxCode workspace" }]} />
    </main>
  </div>,
);
