import {
  Menu,
  type BrowserWindow,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
} from "electron";
/** Only Chromium's native context parameters determine these fixed edit roles. */
export function textContextTemplate(
  params: Pick<ContextMenuParams, "isEditable" | "selectionText" | "editFlags">,
): MenuItemConstructorOptions[] {
  const flags = params.editFlags;
  if (!params.isEditable)
    return params.selectionText
      ? [{ role: "copy", enabled: flags.canCopy }]
      : [];
  return [
    { role: "undo", enabled: flags.canUndo },
    { role: "redo", enabled: flags.canRedo },
    { type: "separator" },
    { role: "cut", enabled: flags.canCut },
    { role: "copy", enabled: flags.canCopy },
    { role: "paste", enabled: flags.canPaste },
    { type: "separator" },
    { role: "selectAll", enabled: flags.canSelectAll },
  ];
}
export function installTextContextMenu(window: BrowserWindow): void {
  window.webContents.on("context-menu", (event, params) => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    const template = textContextTemplate(params);
    if (!template.length) return;
    event.preventDefault();
    Menu.buildFromTemplate(template).popup({ window });
  });
}
