# Troubleshooting

| Symptom | What to check |
| --- | --- |
| Windows shows an unknown publisher | Download Setup from the official versioned release and compare its SHA-256. The beta installer is unsigned. Follow your organization’s application policy. |
| A new installation shows no provider account | Open **Connections** and choose **Connect**. Version 1.0.2 requires an explicit successful connection before restoring a supported native provider. |
| A model or usage meter is missing | Check the selected provider’s runtime, current sign-in and catalog. The app reports usage only where the provider supplies it. |
| Startup reports conflicting or inaccessible data roots | Preserve all app-data directories and back up your work. Capture the visible error and version. Avoid resetting stores or moving credential files while investigating. |
| A turn is interrupted | Check tool results and project changes before submitting again. The provider or a tool may already have completed an action. |
| A PDF preview is unavailable | Check the 5 MiB and 20-page limits. Use a dedicated viewer or an appropriately smaller copy for larger files. Complex documents can also exceed the rendering deadline. |
| A folder was dropped into chat | If it belongs to the current project, ask about its files in that project chat. To use a different folder, choose **Open Project** and select it in the Windows picker. A text-only draft keeps its prompt. You can also select individual files for the current chat. |
| A file was rejected and the message is still unsent | Remove the rejected file from the composer, attach a supported file, and send again in the same chat. The prompt stays in place. |
| A previous conversation says the model is starting fresh | MuxCode 1.0.2 saved some replies without their data source. Those messages remain readable on this device. Write the next request in the same chat. |
| The updater refuses a release | Check whether Setup completed its administrator-approved update configuration and whether the official release and signed policy are current. Keep the existing installation, update data and visible error. See [Windows updates](UPDATES.md) before retrying. |
| Work is missing on another computer | Projects, drafts and conversations are stored locally. Signing in to the same provider does not restore another computer’s MuxCode profile. |

[Support](../SUPPORT.md) · [Data and privacy](../PRIVACY.md) · [Protected updates](UPDATES.md)
