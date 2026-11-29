import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { isPaired, pairDevice, unpairDevice } from "./remarkable/auth.js";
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
}
