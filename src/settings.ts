import { App, Plugin, PluginSettingTab, Setting } from "obsidian";

export interface DeepWriteSettings {
  cardWidth: number;
  cardHeight: number;
  horizontalGap: number;
  verticalGap: number;
  animationDurationMs: number;
  zoomMin: number;
  zoomMax: number;
  // Create actions (Ctrl+Arrow)
  keyCreateChild: string;
  keyCreateSibling: string;
  // Navigate actions (Ctrl+Shift+Arrow)
  keyNavigateChild: string;
  keyNavigateParent: string;
  keyNavigateNextSibling: string;
  keyNavigatePrevSibling: string;
  // Structural: move node up one level in tree
  keyPromoteToSibling: string;
  // Delete
  keyDeleteCard: string;
  confirmDelete: boolean;
}

export const DEFAULT_SETTINGS: DeepWriteSettings = {
  cardWidth: 420,
  cardHeight: 320,
  horizontalGap: 80,
  verticalGap: 24,
  animationDurationMs: 300,
  zoomMin: 0.2,
  zoomMax: 2.0,
  // Navigate (Ctrl+Arrow)
  keyNavigateChild: "Ctrl+ArrowRight",
  keyNavigateParent: "Ctrl+ArrowLeft",
  keyNavigateNextSibling: "Ctrl+ArrowDown",
  keyNavigatePrevSibling: "Ctrl+ArrowUp",
  // Create (Ctrl+Shift+Arrow)
  keyCreateChild: "Ctrl+Shift+ArrowRight",
  keyCreateSibling: "Ctrl+Shift+ArrowDown",
  // Structural
  keyPromoteToSibling: "Ctrl+Shift+p",
  // Delete
  keyDeleteCard: "Ctrl+Delete",
  confirmDelete: true,
};

export class DeepWriteSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: Plugin & { settings: DeepWriteSettings; saveSettings(): Promise<void> }) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Deep Write Settings" });

    // ── Card dimensions ──────────────────────────────────────
    containerEl.createEl("h3", { text: "Card dimensions" });

    new Setting(containerEl)
      .setName("Card width (px)")
      .setDesc("Width of each note card on the canvas.")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.cardWidth)).onChange(async (value) => {
          const n = parseInt(value, 10);
          if (!isNaN(n) && n > 100) { this.plugin.settings.cardWidth = n; await this.plugin.saveSettings(); }
        })
      );

    new Setting(containerEl)
      .setName("Card height (px)")
      .setDesc("Height of each note card on the canvas.")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.cardHeight)).onChange(async (value) => {
          const n = parseInt(value, 10);
          if (!isNaN(n) && n > 100) { this.plugin.settings.cardHeight = n; await this.plugin.saveSettings(); }
        })
      );

    new Setting(containerEl)
      .setName("Horizontal gap (px)")
      .setDesc("Space between a parent card and its children.")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.horizontalGap)).onChange(async (value) => {
          const n = parseInt(value, 10);
          if (!isNaN(n) && n >= 0) { this.plugin.settings.horizontalGap = n; await this.plugin.saveSettings(); }
        })
      );

    new Setting(containerEl)
      .setName("Vertical gap (px)")
      .setDesc("Space between sibling cards.")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.verticalGap)).onChange(async (value) => {
          const n = parseInt(value, 10);
          if (!isNaN(n) && n >= 0) { this.plugin.settings.verticalGap = n; await this.plugin.saveSettings(); }
        })
      );

    // ── Behaviour ────────────────────────────────────────────
    containerEl.createEl("h3", { text: "Behaviour" });

    new Setting(containerEl)
      .setName("Animation duration (ms)")
      .setDesc("Duration of the active-card centering animation.")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.animationDurationMs)).onChange(async (value) => {
          const n = parseInt(value, 10);
          if (!isNaN(n) && n >= 0) { this.plugin.settings.animationDurationMs = n; await this.plugin.saveSettings(); }
        })
      );

    // ── Zoom ─────────────────────────────────────────────────
    containerEl.createEl("h3", { text: "Zoom" });

    new Setting(containerEl)
      .setName("Minimum zoom")
      .setDesc("e.g. 0.2 = 20%")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.zoomMin)).onChange(async (value) => {
          const n = parseFloat(value);
          if (!isNaN(n) && n > 0) { this.plugin.settings.zoomMin = n; await this.plugin.saveSettings(); }
        })
      );

    new Setting(containerEl)
      .setName("Maximum zoom")
      .setDesc("e.g. 2.0 = 200%")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.zoomMax)).onChange(async (value) => {
          const n = parseFloat(value);
          if (!isNaN(n) && n > 0) { this.plugin.settings.zoomMax = n; await this.plugin.saveSettings(); }
        })
      );

    // ── Keybindings ──────────────────────────────────────────
    containerEl.createEl("h3", { text: "Keybindings" });
    containerEl.createEl("p", {
      text: "Format: Modifier+Key, e.g. Ctrl+ArrowRight or Ctrl+Shift+ArrowDown",
      cls: "setting-item-description",
    });

    const kb = (name: string, desc: string, key: keyof DeepWriteSettings) =>
      new Setting(containerEl).setName(name).setDesc(desc).addText((text) =>
        text.setValue(String(this.plugin.settings[key])).onChange(async (value) => {
          (this.plugin.settings as any)[key] = value.trim();
          await this.plugin.saveSettings();
        })
      );

    containerEl.createEl("h4", { text: "Navigate (Ctrl+Arrow)" });
    kb("Navigate to child", "Move focus to first child card", "keyNavigateChild");
    kb("Navigate to parent", "Move focus to parent card", "keyNavigateParent");
    kb("Navigate to next sibling", "Move focus to sibling below", "keyNavigateNextSibling");
    kb("Navigate to previous sibling", "Move focus to sibling above", "keyNavigatePrevSibling");

    containerEl.createEl("h4", { text: "Create (Ctrl+Shift+Arrow)" });
    kb("Create child", "Create a new child note", "keyCreateChild");
    kb("Create sibling (below)", "Create a new sibling note below", "keyCreateSibling");

    containerEl.createEl("h4", { text: "Structure" });
    kb("Promote to sibling", "Move this card up one level (child → sibling of parent)", "keyPromoteToSibling");
    kb("Delete card", "Delete the active card (and its children)", "keyDeleteCard");

    new Setting(containerEl)
      .setName("Confirm before deleting")
      .setDesc("Show a confirmation dialog before deleting a card. Uncheck to skip the prompt.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.confirmDelete).onChange(async (value) => {
          this.plugin.settings.confirmDelete = value;
          await this.plugin.saveSettings();
        })
      );
  }
}
