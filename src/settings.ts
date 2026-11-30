import { App, normalizePath, Notice, PluginSettingTab, type SettingDefinitionItem } from "obsidian";
import { isPaired, pairDevice, unpairDevice } from "./remarkable/auth.js";
import { isValidZone } from "./sync/frontmatter.js";
import type RemarkableSyncPlugin from "./main.js";
import type { RemarkableSettings } from "./main.js";

const CONNECT_URL = "https://my.remarkable.com/device/desktop/connect";

/** "a/b/" → "a/b": folder paths are stored without surrounding blanks or trailing slashes */
const cleanFolder = (f: string): string => f.trim().replace(/\/+$/, "");

/**
 * Declarative settings tab. Pairing has no declarative shape — an async exchange of a single-use
 * code for a token, where the user never sees the secret — so those rows render imperatively.
 */
export class RemarkableSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: RemarkableSyncPlugin,
  ) {
    super(app, plugin);
  }

  override getControlValue(key: string): unknown {
    if (key === "viewOnly") return this.plugin.viewOnly;
    // the folders list is edited as one line per folder
    if (key === "folders") return this.plugin.settings.folders.join("\n");
    return super.getControlValue(key);
  }

  override async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === "viewOnly") {
      // per device, so it is not a plugin setting and is not written to data.json
      this.plugin.viewOnly = value === true;
      this.update();
      return;
    }
    const settings = this.plugin.settings as unknown as Record<string, unknown>;
    if (key === "folders") {
      settings.folders = String(value).split("\n").map(cleanFolder).filter((f) => f !== "");
    } else if (key === "logNote") {
      const path = String(value).trim();
      settings.logNote = path === "" ? "" : normalizePath(path.endsWith(".md") ? path : `${path}.md`);
    } else if (key === "importFolder" || key === "timeZone") {
      settings[key] = key === "importFolder" ? cleanFolder(String(value)) : String(value).trim();
    } else {
      settings[key] = value;
    }
    await this.plugin.saveSettings();
  }

  override getSettingDefinitions(): SettingDefinitionItem<keyof RemarkableSettings | "viewOnly">[] {
    const syncs = () => !this.plugin.viewOnly;
    const paired = () => syncs() && isPaired(this.app.secretStorage);
    return [
      {
        name: "View only on this device",
        desc: "This device never syncs with reMarkable; its sync panel shows the log written by the device that does. Only one device should sync. Applies to this device only.",
        aliases: ["read only", "do not sync", "desktop"],
        control: { type: "toggle", key: "viewOnly" },
      },
      {
        name: "Pair with reMarkable",
        aliases: ["connect", "one-time code"],
        visible: () => syncs() && !isPaired(this.app.secretStorage),
        render: (setting) => {
          let code = "";
          setting.descEl.append(
            "Open ",
            setting.descEl.createEl("a", { href: CONNECT_URL, text: CONNECT_URL }),
            " and enter the one-time code it shows.",
          );
          setting
            .addText((t) => t.setPlaceholder("8-character code").onChange((v) => (code = v)))
            .addButton((b) =>
              b.setButtonText("Pair").setCta().onClick(async () => {
                b.setDisabled(true);
                try {
                  await pairDevice(code, this.app.secretStorage);
                  this.plugin.client.reset();
                  new Notice("Paired with reMarkable.");
                  this.update();
                } catch (e) {
                  // A code is single-use, so say so rather than let the user retype the same one.
                  new Notice(`Pairing failed: ${e instanceof Error ? e.message : String(e)}. Codes are single-use — get a fresh one.`, 10000);
                } finally {
                  b.setDisabled(false);
                }
              }),
            );
        },
      },
      {
        name: "reMarkable account",
        desc: "Paired. The device token is held in Obsidian's secret storage, not in this plugin's settings file.",
        aliases: ["unpair"],
        visible: paired,
        render: (setting) => {
          setting.addButton((b) =>
            b.setButtonText("Unpair").setDestructive().onClick(() => {
              unpairDevice(this.app.secretStorage);
              this.plugin.client.reset();
              new Notice("reMarkable unpaired.");
              this.update();
            }),
          );
        },
      },
      {
        name: "Connection",
        desc: "Check that the stored token still works.",
        visible: paired,
        render: (setting) => {
          setting.addButton((b) =>
            b.setButtonText("Test").onClick(async () => {
              b.setDisabled(true);
              try {
                const count = await this.plugin.client.run(async (api) => (await api.listItems()).length);
                new Notice(`Connected. ${count} item${count === 1 ? "" : "s"} in your reMarkable account.`);
              } catch (e) {
                new Notice(`Could not connect: ${e instanceof Error ? e.message : String(e)}`, 8000);
              } finally {
                b.setDisabled(false);
              }
            }),
          );
        },
      },
      {
        name: "Folders to sync",
        desc: "One vault folder per line. Leave empty to sync the whole vault. The import folder always syncs.",
        visible: paired,
        control: { type: "textarea", key: "folders" },
      },
      {
        name: "Import folder",
        desc: "Where notebooks written on the tablet are imported to.",
        visible: paired,
        control: { type: "text", key: "importFolder" },
      },
      {
        name: "Sync every (minutes)",
        desc: "0 turns the timer off.",
        visible: paired,
        control: {
          type: "number",
          key: "pollMinutes",
          min: 0,
          validate: (n) => (Number.isFinite(n) && n >= 0 ? undefined : "Enter 0 or a positive number."),
        },
      },
      {
        name: "Push on save",
        desc: "Sync a few seconds after a note stops changing.",
        visible: paired,
        control: { type: "toggle", key: "pushOnSave" },
      },
      {
        name: "Open the panel on new notifications",
        desc: "Open the reMarkable sync panel when a sync has something new to report.",
        visible: paired,
        control: { type: "toggle", key: "openPanelOnNotify" },
      },
      {
        name: "Sync log note",
        desc: "Note where the syncing device writes what its sync panel shows, so other devices can read it. Never synced to the tablet. Leave empty to turn it off.",
        visible: paired,
        control: { type: "text", key: "logNote", placeholder: "reMarkable/Sync log.md" },
      },
      {
        name: "Time zone",
        desc: "For the sync time written into notes, e.g. Europe/Rome. Leave empty for this computer's zone.",
        visible: paired,
        control: {
          type: "text",
          key: "timeZone",
          placeholder: "Europe/Rome",
          validate: (v) => (isValidZone(v.trim()) ? undefined : "Not a known time zone."),
        },
      },
    ];
  }
}
