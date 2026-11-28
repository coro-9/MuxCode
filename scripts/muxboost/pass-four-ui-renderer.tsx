import * as React from "react";
import { createRoot } from "react-dom/client";
import { MuxBoostPage } from "../../apps/desktop/src/renderer/muxboost/page.js";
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
createRoot(document.getElementById("root")!).render(
  <div className="settings">
    <nav className="settings-nav">
      <h3>MuxCode</h3>
      <button className="active">MuxBoost</button>
    </nav>
    <main className="settings-body">
      <h2>MuxBoost</h2>
      <MuxBoostPage projects={[{id:'p',label:'Disposable preview project'}]} />
    </main>
  </div>,
);

