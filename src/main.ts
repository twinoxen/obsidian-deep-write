import { Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { DEEP_WRITE_VIEW_TYPE, DeepWriteView } from "./deep-write-view";
import { DeepWriteSettings, DEFAULT_SETTINGS, DeepWriteSettingTab } from "./settings";

export default class DeepWritePlugin extends Plugin {
  settings: DeepWriteSettings = { ...DEFAULT_SETTINGS };

  async onload(): Promise<void> {
    await this.loadSettings();

    // ── Register custom view ────────────────────────────────────────────────
    this.registerView(
      DEEP_WRITE_VIEW_TYPE,
      (leaf) => new DeepWriteView(leaf, this.settings)
    );

    // ── Settings tab ────────────────────────────────────────────────────────
    this.addSettingTab(new DeepWriteSettingTab(this.app, this));

    // ── Ribbon icon ─────────────────────────────────────────────────────────
    this.addRibbonIcon("layout-dashboard", "Open Deep Write", () => {
      this.openBlankView();
    });

    // ── Commands ────────────────────────────────────────────────────────────

    // Open the active file as a Deep Write workspace
    this.addCommand({
      id: "open-as-workspace",
      name: "Open current file as Deep Write workspace",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (file && file.extension === "md") {
          if (!checking) void this.openFileAsWorkspace(file);
          return true;
        }
        return false;
      },
    });

    // Open from the file explorer context menu
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, abstractFile) => {
        if (!(abstractFile instanceof TFile) || abstractFile.extension !== "md") return;
        menu.addItem((item) => {
          item
            .setTitle("Open in Deep Write")
            .setIcon("layout-dashboard")
            .onClick(() => void this.openFileAsWorkspace(abstractFile));
        });
      })
    );

    // Open from editor context menu
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, _editor, view) => {
        const file = (view as any).file as TFile | undefined;
        if (!file || file.extension !== "md") return;
        menu.addItem((item) => {
          item
            .setTitle("Open in Deep Write")
            .setIcon("layout-dashboard")
            .onClick(() => void this.openFileAsWorkspace(file));
        });
      })
    );

    console.log("[DeepWrite] Plugin loaded");
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(DEEP_WRITE_VIEW_TYPE);
    console.log("[DeepWrite] Plugin unloaded");
  }

  // ── Settings ────────────────────────────────────────────────────────────────

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    // Notify all open views to re-read settings
    this.app.workspace.getLeavesOfType(DEEP_WRITE_VIEW_TYPE).forEach((leaf) => {
      const view = leaf.view as DeepWriteView;
      // Settings reference is shared, so the view already sees new values.
      // A full rebuild would be overkill for most settings changes; just notify.
      (view as any).settings = this.settings;
    });
  }

  // ── View management ─────────────────────────────────────────────────────────

  /** Open an existing Deep Write leaf, or create a new one in a split. */
  private async getOrCreateLeaf(): Promise<WorkspaceLeaf> {
    const existing = this.app.workspace.getLeavesOfType(DEEP_WRITE_VIEW_TYPE);
    if (existing.length > 0) return existing[0];

    // Try to open alongside the active leaf
    const activeLeaf = this.app.workspace.getLeaf(false);
    const leaf = this.app.workspace.createLeafBySplit(activeLeaf, "vertical");
    await leaf.setViewState({ type: DEEP_WRITE_VIEW_TYPE, active: true });
    return leaf;
  }

  async openFileAsWorkspace(file: TFile): Promise<void> {
    const leaf = await this.getOrCreateLeaf();
    this.app.workspace.revealLeaf(leaf);

    const view = leaf.view as DeepWriteView;
    await view.loadWorkspace(file);
  }

  private async openBlankView(): Promise<void> {
    const leaf = await this.getOrCreateLeaf();
    this.app.workspace.revealLeaf(leaf);
  }
}
