import { App, ItemView, Modal, Notice, Setting, TFile, WorkspaceLeaf } from "obsidian";
import {
  TreeNode,
  buildTree,
  createChildNote,
  createSiblingNote,
  generateAutoName,
  promoteToSibling,
  deleteNode,
  subtreeSize,
  updateCardSize,
  findNodeByPath,
  flattenTree,
} from "./tree-model";
import { computeLayout, getBounds, LayoutMap } from "./layout";
import { DeepWriteCard, CardEventType, CardResizePayload } from "./card";
import { DragDropManager } from "./drag-drop";
import { DeepWriteSettings } from "./settings";

export const DEEP_WRITE_VIEW_TYPE = "deep-write-view";

export interface DeepWriteViewState {
  rootFilePath: string;
  activeNodeId: string;
}

export class DeepWriteView extends ItemView {
  private rootFile: TFile | null = null;
  private rootNode: TreeNode | null = null;
  private layout: LayoutMap = new Map();
  private cards: Map<string, DeepWriteCard> = new Map();
  private activeNodeId: string | null = null;

  /** The inner canvas element that gets panned/zoomed */
  private canvasEl!: HTMLElement;
  /** The transform layer inside canvasEl */
  private worldEl!: HTMLElement;
  /** Connection lines SVG layer */
  private svgEl!: SVGSVGElement;

  private panX = 0;
  private panY = 0;
  private scale = 1;

  private isPanning = false;
  private panStartX = 0;
  private panStartY = 0;
  private panStartPX = 0;
  private panStartPY = 0;

  private dragDropManager: DragDropManager | null = null;
  private activeDragCardId: string | null = null;
  private zoomResetBtn: HTMLButtonElement | null = null;

  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private settings: DeepWriteSettings
  ) {
    super(leaf);
  }

  getViewType(): string {
    return DEEP_WRITE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.rootFile ? `Deep Write: ${this.rootFile.basename}` : "Deep Write";
  }

  getIcon(): string {
    return "layout-dashboard";
  }

  // ── State persistence ───────────────────────────────────────────────────────

  getState(): Record<string, unknown> {
    return {
      rootFilePath: this.rootFile?.path ?? "",
      activeNodeId: this.activeNodeId ?? "",
    };
  }

  async setState(state: Record<string, unknown>, result: { history: boolean }): Promise<void> {
    const rootPath = state["rootFilePath"] as string | undefined;
    const activeId = state["activeNodeId"] as string | undefined;

    if (rootPath) {
      const file = this.app.vault.getAbstractFileByPath(rootPath);
      if (file instanceof TFile) {
        await this.loadWorkspace(file, activeId || rootPath);
      }
    }
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────

  async onOpen(): Promise<void> {
    this.buildDOM();
    this.registerEvents();
    // If we already have a rootFile (set before open), load it
    if (this.rootFile) {
      await this.loadWorkspace(this.rootFile, this.rootFile.path);
    }
  }

  async onClose(): Promise<void> {
    // Flush unsaved editors
    for (const card of this.cards.values()) {
      try {
        await (card as any).flushSave?.();
      } catch { /* ignore */ }
    }
    this.teardownCards();
  }

  // ── DOM ─────────────────────────────────────────────────────────────────────

  private buildDOM(): void {
    const root = this.contentEl;
    root.empty();
    root.classList.add("dw-view");

    // Canvas viewport (clips overflow, receives pan/zoom events)
    this.canvasEl = root.createDiv({ cls: "dw-canvas" });

    // World: the element that we translate/scale
    this.worldEl = this.canvasEl.createDiv({ cls: "dw-world" });

    // SVG layer for connection lines (sits behind cards)
    this.svgEl = document.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement;
    this.svgEl.classList.add("dw-connections");
    this.worldEl.appendChild(this.svgEl);

    this.dragDropManager = new DragDropManager(this.app, this.settings, {
      onRebuild: () => this.rebuildTree(),
      onFocusNode: (id) => this.setActiveNode(id),
      getCards: () => this.cards,
      getLayoutMap: () => this.layout,
      getViewportEl: () => this.canvasEl,
      getWorldEl: () => this.worldEl,
      getPan: () => ({ x: this.panX, y: this.panY }),
      getScale: () => this.scale,
    });

    // ── Zoom buttons ──
    const zoomControls = this.canvasEl.createDiv({ cls: "dw-zoom-controls" });

    const zoomIn = zoomControls.createEl("button", { cls: "dw-zoom-btn", attr: { "aria-label": "Zoom in" } });
    zoomIn.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path d="M8 2a.75.75 0 0 1 .75.75v4.5h4.5a.75.75 0 0 1 0 1.5h-4.5v4.5a.75.75 0 0 1-1.5 0v-4.5h-4.5a.75.75 0 0 1 0-1.5h4.5v-4.5A.75.75 0 0 1 8 2Z"/></svg>`;
    zoomIn.addEventListener("click", () => this.stepZoom(1));

    const zoomOut = zoomControls.createEl("button", { cls: "dw-zoom-btn", attr: { "aria-label": "Zoom out" } });
    zoomOut.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path d="M2 8a.75.75 0 0 1 .75-.75h10.5a.75.75 0 0 1 0 1.5H2.75A.75.75 0 0 1 2 8Z"/></svg>`;
    zoomOut.addEventListener("click", () => this.stepZoom(-1));

    const zoomReset = zoomControls.createEl("button", { cls: "dw-zoom-btn dw-zoom-reset", attr: { "aria-label": "Reset zoom" } });
    zoomReset.setText("100%");
    zoomReset.addEventListener("click", () => { this.scale = 1; this.panX = 0; this.panY = 0; this.applyTransform(); });
    this.zoomResetBtn = zoomReset;
  }

  private registerEvents(): void {
    // Pan on canvas background (not on cards)
    this.canvasEl.addEventListener("pointerdown", this.onCanvasPointerDown.bind(this));
    this.canvasEl.addEventListener("pointermove", this.onCanvasPointerMove.bind(this));
    this.canvasEl.addEventListener("pointerup", this.onCanvasPointerUp.bind(this));
    this.canvasEl.addEventListener("pointercancel", this.onCanvasPointerUp.bind(this));

    // Zoom via Ctrl+Plus / Ctrl+Minus / Ctrl+0 — captured at the view root
    // so it works whether a card editor or the canvas is focused.
    this.contentEl.addEventListener("keydown", this.onCanvasKeyDown.bind(this), true);

    // Scroll over the canvas zooms; scroll over a card scrolls the card content.
    this.canvasEl.addEventListener("wheel", this.onWheel.bind(this), { passive: false });

    // Rebuild when files in our workspace are deleted, renamed, or created externally
    this.registerEvent(this.app.vault.on("delete", () => this.scheduleRebuild()));
    this.registerEvent(this.app.vault.on("rename", () => this.scheduleRebuild()));
    this.registerEvent(this.app.vault.on("create", () => this.scheduleRebuild()));

    // Rebuild when this leaf becomes active again (e.g. user switches back to it)
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf === this.leaf) this.scheduleRebuild();
      })
    );
  }

  /**
   * Debounced rebuild — coalesces rapid vault events (e.g. deleting a folder
   * fires one event per child file) into a single canvas refresh.
   */
  private scheduleRebuild(): void {
    if (this.rebuildTimer !== null) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(async () => {
      this.rebuildTimer = null;
      if (!this.rootFile) return;
      // If the root file itself was deleted, there's nothing to show
      const stillExists = this.app.vault.getAbstractFileByPath(this.rootFile.path);
      if (!stillExists) {
        this.teardownCards();
        this.rootFile = null;
        return;
      }
      await this.rebuildTree(this.activeNodeId ?? undefined);
    }, 150);
  }

  // ── Load / rebuild ──────────────────────────────────────────────────────────

  /** Public entry: open a file as the workspace root. */
  async loadWorkspace(file: TFile, focusNodeId?: string): Promise<void> {
    this.rootFile = file;
    await this.rebuildTree(focusNodeId ?? file.path);
  }

  private async rebuildTree(focusNodeId?: string): Promise<void> {
    if (!this.rootFile) return;

    const prevActiveId = focusNodeId ?? this.activeNodeId ?? this.rootFile.path;

    // Flush all pending saves
    for (const card of this.cards.values()) {
      try { await (card as any).flushSave?.(); } catch { /* ignore */ }
    }

    this.teardownCards();

    this.rootNode = buildTree(this.app, this.rootFile);
    this.layout = computeLayout(this.rootNode, this.settings);

    this.renderCards(this.rootNode);
    this.renderConnections(this.rootNode);

    // Restore focus
    const targetId = prevActiveId && this.cards.has(prevActiveId)
      ? prevActiveId
      : this.rootFile.path;

    this.setActiveNode(targetId, false);
    this.centerOnNode(targetId, true);
  }

  // ── Card rendering ──────────────────────────────────────────────────────────

  private renderCards(root: TreeNode): void {
    const all = flattenTree(root);
    for (const node of all) {
      const card = new DeepWriteCard(this.app, node, this.settings, this.handleCardEvent.bind(this));
      this.addChild(card);
      card.load();
      this.cards.set(node.id, card);

      const pos = this.layout.get(node.id);
      if (pos) {
        card.setPosition(pos.x, pos.y);
        card.setSize(pos.width, pos.height);
      }

      this.worldEl.appendChild(card.el);
    }
  }

  private teardownCards(): void {
    for (const card of this.cards.values()) {
      this.removeChild(card);
      card.el.remove();
    }
    this.cards.clear();
  }

  // ── Connection lines ────────────────────────────────────────────────────────

  private renderConnections(root: TreeNode): void {
    // Clear existing paths
    while (this.svgEl.firstChild) this.svgEl.firstChild.remove();

    const bounds = this.getWorldBounds();
    this.svgEl.setAttribute("width", String(bounds.w + 200));
    this.svgEl.setAttribute("height", String(bounds.h + 200));
    this.svgEl.style.left = `${bounds.minX - 100}px`;
    this.svgEl.style.top = `${bounds.minY - 100}px`;
    // Offset the SVG's internal coordinate system
    this.svgEl.setAttribute("viewBox", `${bounds.minX - 100} ${bounds.minY - 100} ${bounds.w + 200} ${bounds.h + 200}`);

    this.drawConnectionsForNode(root);
  }

  private drawConnectionsForNode(node: TreeNode): void {
    const parentEntry = this.layout.get(node.id);
    if (!parentEntry) return;

    for (const child of node.children) {
      const childEntry = this.layout.get(child.id);
      if (!childEntry) continue;

      // Bezier from right-center of parent to left-center of child
      const x1 = parentEntry.x + parentEntry.width;
      const y1 = parentEntry.y + parentEntry.height / 2;
      const x2 = childEntry.x;
      const y2 = childEntry.y + childEntry.height / 2;
      const mx = (x1 + x2) / 2;

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`);
      path.classList.add("dw-connection");
      this.svgEl.appendChild(path);

      this.drawConnectionsForNode(child);
    }
  }

  private getWorldBounds(): { minX: number; minY: number; w: number; h: number } {
    const b = getBounds(this.layout);
    if (!isFinite(b.minX)) return { minX: 0, minY: 0, w: 0, h: 0 };
    return { minX: b.minX, minY: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
  }

  // ── Active card / focus ─────────────────────────────────────────────────────

  setActiveNode(nodeId: string, animate = true): void {
    // Deactivate old
    if (this.activeNodeId) {
      this.cards.get(this.activeNodeId)?.setActive(false);
    }

    this.activeNodeId = nodeId;
    const card = this.cards.get(nodeId);
    if (card) {
      card.setActive(true);
      this.centerOnNode(nodeId, animate);
    }
  }

  private centerOnNode(nodeId: string, animate: boolean): void {
    const pos = this.layout.get(nodeId);
    if (!pos) return;

    const vpW = this.canvasEl.clientWidth;
    const vpH = this.canvasEl.clientHeight;
    const cw = this.settings.cardWidth;
    const ch = this.settings.cardHeight;

    // The canvas center in world space (after accounting for current pan/zoom)
    // We want: worldEl pos such that card center is at viewport center
    // viewport center in world coords = (vpW/2 - panX) / scale, (vpH/2 - panY) / scale
    // We want that to equal card center = pos.x + cw/2, pos.y + ch/2
    // So: panX = vpW/2 - (pos.x + cw/2) * scale
    //     panY = vpH/2 - (pos.y + ch/2) * scale

    const newPanX = vpW / 2 - (pos.x + cw / 2) * this.scale;
    const newPanY = vpH / 2 - (pos.y + ch / 2) * this.scale;

    if (animate) {
      this.worldEl.style.transition = `transform ${this.settings.animationDurationMs}ms ease`;
      setTimeout(() => {
        this.worldEl.style.transition = "";
      }, this.settings.animationDurationMs + 50);
    } else {
      this.worldEl.style.transition = "";
    }

    this.panX = newPanX;
    this.panY = newPanY;
    this.applyTransform();
  }

  // ── Card event handling ─────────────────────────────────────────────────────

  private handleCardEvent(type: CardEventType, card: DeepWriteCard, extra?: PointerEvent | string): void {
    const node = card.nodeRef;

    switch (type) {
      case "focus":
        this.setActiveNode(node.id);
        break;

      case "create-child":
        void this.doCreateChild(node);
        break;

      case "create-sibling":
        void this.doCreateSibling(node);
        break;

      case "navigate-parent":
        if (node.parent) this.setActiveNode(node.parent.id);
        break;

      case "navigate-prev-sibling": {
        if (!node.parent) break;
        const siblings = node.parent.children;
        const idx = siblings.indexOf(node);
        if (idx > 0) this.setActiveNode(siblings[idx - 1].id);
        break;
      }

      case "navigate-next-sibling": {
        if (!node.parent) break;
        const siblings = node.parent.children;
        const idx = siblings.indexOf(node);
        if (idx < siblings.length - 1) this.setActiveNode(siblings[idx + 1].id);
        break;
      }

      case "navigate-child": {
        if (node.children.length > 0) this.setActiveNode(node.children[0].id);
        break;
      }

      case "promote-to-sibling":
        void this.doPromoteToSibling(node);
        break;

      case "delete-card":
        void this.doDeleteCard(node);
        break;

      case "drag-start":
        if (extra instanceof PointerEvent && this.dragDropManager) {
          this.dragDropManager.startDrag(card, extra);
        }
        break;

      case "renamed":
        // extra is the new file path — update activeNodeId so the upcoming
        // debounced rebuild focuses the renamed card, not the root.
        if (typeof extra === "string") {
          this.activeNodeId = extra;
        }
        break;

      case "resize":
        if (extra && typeof extra === "object" && "width" in extra) {
          void this.doResizeCard(node, extra as CardResizePayload);
        }
        break;
    }
  }

  // ── Note creation ────────────────────────────────────────────────────────────

  private async doCreateChild(parent: TreeNode): Promise<void> {
    const name = generateAutoName(this.app.vault, parent.childrenFolderPath, "Untitled");
    try {
      const newFile = await createChildNote(this.app, parent, name);
      await this.rebuildTree(newFile.path);
    } catch (err) {
      new Notice(`Deep Write: Failed to create child note.\n${err}`);
    }
  }

  private async doCreateSibling(sibling: TreeNode): Promise<void> {
    if (!sibling.file.parent) {
      new Notice("Deep Write: Cannot create a sibling of the root note.");
      return;
    }
    const folderPath = sibling.file.parent.path;
    const name = generateAutoName(this.app.vault, folderPath, "Untitled");
    try {
      const newFile = await createSiblingNote(this.app, sibling, name);
      await this.rebuildTree(newFile.path);
    } catch (err) {
      new Notice(`Deep Write: Failed to create sibling note.\n${err}`);
    }
  }

  private async doDeleteCard(node: TreeNode): Promise<void> {
    // Determine where focus should move after deletion
    const fallbackId = this.getDeleteFallbackId(node);

    const performDelete = async () => {
      try {
        await deleteNode(this.app, node);
        await this.rebuildTree(fallbackId ?? undefined);
      } catch (err) {
        new Notice(`Deep Write: Failed to delete note.\n${err}`);
      }
    };

    if (!this.settings.confirmDelete) {
      await performDelete();
      return;
    }

    const count = subtreeSize(node);
    new DeleteConfirmModal(
      this.app,
      node.name,
      count,
      async (confirmed, doNotAskAgain) => {
        if (doNotAskAgain) {
          this.settings.confirmDelete = false;
          // Persist via the plugin — access through the registered plugin instance
          const plugin = (this.app as any).plugins?.plugins?.["deep-write"];
          if (plugin) await plugin.saveSettings();
        }
        if (confirmed) await performDelete();
      }
    ).open();
  }

  /** Find the best node to focus after `node` is deleted. */
  private getDeleteFallbackId(node: TreeNode): string | null {
    if (!node.parent) return null; // deleting root — nothing to fall back to
    const siblings = node.parent.children;
    const idx = siblings.indexOf(node);
    // Prefer previous sibling, then next, then parent
    if (idx > 0) return siblings[idx - 1].id;
    if (idx < siblings.length - 1) return siblings[idx + 1].id;
    return node.parent.id;
  }

  private async doResizeCard(node: TreeNode, size: CardResizePayload): Promise<void> {
    try {
      await updateCardSize(this.app, node.file, size.width, size.height);
      // Rebuild so the layout reflows around the new size; keep focus on this card
      await this.rebuildTree(node.id);
    } catch (err) {
      new Notice(`Deep Write: Failed to save card size.\n${err}`);
    }
  }

  private async doPromoteToSibling(node: TreeNode): Promise<void> {
    if (!node.parent) {
      new Notice("Deep Write: Root note cannot be promoted.");
      return;
    }
    if (!node.parent.parent) {
      new Notice("Deep Write: Cannot promote — parent is already the root.");
      return;
    }
    try {
      await promoteToSibling(this.app, node);
      await this.rebuildTree(node.file.path);
    } catch (err) {
      new Notice(`Deep Write: Failed to promote note.\n${err}`);
    }
  }

  // ── Pan ─────────────────────────────────────────────────────────────────────

  private onCanvasPointerDown(e: PointerEvent): void {
    if ((e.target as HTMLElement).closest(".dw-card")) return;

    this.isPanning = true;
    this.panStartPX = e.clientX;
    this.panStartPY = e.clientY;
    this.panStartX = this.panX;
    this.panStartY = this.panY;
    this.canvasEl.setPointerCapture(e.pointerId);
    this.canvasEl.classList.add("dw-canvas--panning");
  }

  private onCanvasPointerMove(e: PointerEvent): void {
    if (!this.isPanning) return;
    this.panX = this.panStartX + (e.clientX - this.panStartPX);
    this.panY = this.panStartY + (e.clientY - this.panStartPY);
    this.applyTransform();
  }

  private onCanvasPointerUp(e: PointerEvent): void {
    this.isPanning = false;
    this.canvasEl.classList.remove("dw-canvas--panning");
  }

  // ── Zoom ─────────────────────────────────────────────────────────────────────

  private onWheel(e: WheelEvent): void {
    // If the pointer is over a card, let the event reach the card's scroller.
    if ((e.target as HTMLElement).closest(".dw-card")) return;

    e.preventDefault();

    const delta = e.deltaY < 0 ? 1.1 : 0.9;
    const rect = this.canvasEl.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const worldX = (mouseX - this.panX) / this.scale;
    const worldY = (mouseY - this.panY) / this.scale;

    this.scale = Math.max(this.settings.zoomMin, Math.min(this.settings.zoomMax, this.scale * delta));
    this.panX = mouseX - worldX * this.scale;
    this.panY = mouseY - worldY * this.scale;
    this.applyTransform();
  }

  private onCanvasKeyDown(e: KeyboardEvent): void {
    if (!e.ctrlKey && !e.metaKey) return;

    const isPlus  = e.key === "+" || e.key === "=" || e.key === "ZoomIn";
    const isMinus = e.key === "-" || e.key === "_" || e.key === "ZoomOut";
    const isZero  = e.key === "0";

    if (!isPlus && !isMinus && !isZero) return;

    e.preventDefault();

    if (isZero) {
      this.scale = 1;
      this.panX = 0;
      this.panY = 0;
      this.applyTransform();
    } else {
      this.stepZoom(isPlus ? 1 : -1);
    }
  }

  /** Step zoom in (+1) or out (-1) centred on the viewport. */
  private stepZoom(direction: 1 | -1): void {
    const delta = direction === 1 ? 1.15 : 1 / 1.15;
    const rect = this.canvasEl.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const worldX = (cx - this.panX) / this.scale;
    const worldY = (cy - this.panY) / this.scale;

    this.scale = Math.max(this.settings.zoomMin, Math.min(this.settings.zoomMax, this.scale * delta));
    this.panX = cx - worldX * this.scale;
    this.panY = cy - worldY * this.scale;
    this.applyTransform();
  }

  private applyTransform(): void {
    this.worldEl.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})`;
    if (this.zoomResetBtn) {
      this.zoomResetBtn.setText(`${Math.round(this.scale * 100)}%`);
    }
  }
}

// ── Delete confirmation modal ──────────────────────────────────────────────────

class DeleteConfirmModal extends Modal {
  constructor(
    app: App,
    private noteName: string,
    private totalCount: number,
    private onResult: (confirmed: boolean, doNotAskAgain: boolean) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();

    this.titleEl.setText("Delete note?");

    const desc = contentEl.createEl("p", { cls: "dw-delete-desc" });
    if (this.totalCount === 1) {
      desc.setText(`"${this.noteName}" will be moved to the trash.`);
    } else {
      desc.setText(
        `"${this.noteName}" and its ${this.totalCount - 1} child note${this.totalCount - 1 === 1 ? "" : "s"} will be moved to the trash.`
      );
    }

    let doNotAskAgain = false;

    // "Do not ask again" checkbox via Obsidian Setting
    new Setting(contentEl)
      .setName("Do not ask again")
      .setDesc("Future deletions will skip this confirmation. You can re-enable it in plugin settings.")
      .addToggle((toggle) =>
        toggle.setValue(false).onChange((val) => {
          doNotAskAgain = val;
        })
      );

    // Buttons
    const btnRow = contentEl.createDiv({ cls: "dw-delete-btn-row" });

    const cancelBtn = btnRow.createEl("button", { text: "Cancel" });
    cancelBtn.addEventListener("click", () => {
      this.onResult(false, doNotAskAgain);
      this.close();
    });

    const deleteBtn = btnRow.createEl("button", { text: "Delete", cls: "mod-warning" });
    deleteBtn.addEventListener("click", () => {
      this.onResult(true, doNotAskAgain);
      this.close();
    });

    // Focus the cancel button by default (safer)
    setTimeout(() => cancelBtn.focus(), 50);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

