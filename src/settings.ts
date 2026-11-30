import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { isPaired, pairDevice, unpairDevice } from "./remarkable/auth.js";
import { isValidZone } from "./sync/frontmatter.js";
import type RemarkableSyncPlugin from "./main.js";

const CONNECT_URL = "https://my.remarkable.com/device/desktop/connect";

/**
 * Imperative settings tab. Obsidian 1.13 deprecates `display()` in favour of the declarative
 * `getSettingDefinitions()`, but that API has no shape for pairing — an async exchange of a
 * single-use code for a token, where the user never sees or types the secret itself.
 */
export class RemarkableSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: RemarkableSyncPlugin,
  ) {
    super(app, plugin);
  }

  override display(): void {
    const { containerEl } = this;
    containerEl.empty();

    if (isPaired(this.app.secretStorage)) {
      new Setting(containerEl)
        .setName("reMarkable account")
        .setDesc("Paired. The device token is held in Obsidian's secret storage, not in this plugin's settings file.")
        .addButton((b) =>
          b.setButtonText("Unpair").setDestructive().onClick(() => {
            unpairDevice(this.app.secretStorage);
            this.plugin.client.reset();
            new Notice("reMarkable unpaired.");
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- re-render the tab; see note on display()
            this.display();
          }),
        );
      new Setting(containerEl)
        .setName("Connection")
        .setDesc("Check that the stored token still works.")
        .addButton((b) =>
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
      this.displaySync(containerEl);
      return;
    }

    let code = "";
    const pairing = new Setting(containerEl).setName("Pair with reMarkable");
    pairing.descEl.append(
      "Open ",
      pairing.descEl.createEl("a", { href: CONNECT_URL, text: CONNECT_URL }),
      " and enter the one-time code it shows.",
    );
    pairing
      .addText((t) => t.setPlaceholder("8-character code").onChange((v) => (code = v)))
      .addButton((b) =>
        b.setButtonText("Pair").setCta().onClick(async () => {
          b.setDisabled(true);
          try {
            await pairDevice(code, this.app.secretStorage);
            this.plugin.client.reset();
            new Notice("Paired with reMarkable.");
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- re-render the tab; see note on display()
            this.display();
          } catch (e) {
            // A code is single-use, so say so rather than let the user retype the same one.
            new Notice(`Pairing failed: ${e instanceof Error ? e.message : String(e)}. Codes are single-use — get a fresh one.`, 10000);
          } finally {
            b.setDisabled(false);
          }
        }),
      );
  }

  private displaySync(containerEl: HTMLElement): void {
    const { settings } = this.plugin;
    new Setting(containerEl)
      .setName("Folders to sync")
      .setDesc("One vault folder per line. Leave empty to sync the whole vault. The import folder always syncs.")
      .addTextArea((t) =>
        t.setValue(settings.folders.join("\n")).onChange(async (v) => {
          settings.folders = v
            .split("\n")
            .map((f) => f.trim().replace(/\/+$/, ""))
            .filter((f) => f !== "");
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Import folder")
      .setDesc("Where notebooks written on the tablet are imported to.")
      .addText((t) =>
        t.setValue(settings.importFolder).onChange(async (v) => {
          settings.importFolder = v.trim().replace(/\/+$/, "");
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Sync every (minutes)")
      .setDesc("0 turns the timer off.")
      .addText((t) => {
        t.inputEl.type = "number";
        t.inputEl.min = "0";
        t.setValue(String(settings.pollMinutes)).onChange(async (v) => {
          const n = Number(v);
          if (!Number.isFinite(n) || n < 0) return;
          settings.pollMinutes = n;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("Push on save")
      .setDesc("Sync a few seconds after a note stops changing.")
      .addToggle((t) =>
        t.setValue(settings.pushOnSave).onChange(async (v) => {
          settings.pushOnSave = v;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Open the panel on new notifications")
      .setDesc("Open the reMarkable sync panel when a sync has something new to report.")
      .addToggle((t) =>
        t.setValue(settings.openPanelOnNotify).onChange(async (v) => {
          settings.openPanelOnNotify = v;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Time zone")
      .setDesc("For the sync time written into notes, e.g. Europe/Rome. Leave empty for this computer's zone.")
      .addText((t) =>
        t
          .setPlaceholder("Europe/Rome")
          .setValue(settings.timeZone)
          .onChange(async (v) => {
            const zone = v.trim();
            const ok = isValidZone(zone);
            t.inputEl.toggleClass("mod-error", !ok);
            if (!ok) return;
            settings.timeZone = zone;
            await this.plugin.saveSettings();
          }),
      );
  }
}
