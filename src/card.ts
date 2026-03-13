import { App, Component, TFile, TFolder } from "obsidian";
import { TreeNode } from "./tree-model";
import { DeepWriteSettings } from "./settings";
import {
  attachEmbeddableEditor,
  EmbeddableMarkdownEditor,
} from "./embeddable-editor";

export type CardEventType =
  | "focus"
  | "create-child"
  | "create-sibling"
  | "navigate-parent"
  | "navigate-prev-sibling"
  | "navigate-next-sibling"
  | "navigate-child"
  | "promote-to-sibling"
  | "delete-card"
  | "drag-start"
  | "renamed"
  | "resize";

export interface CardResizePayload {
  width: number;
  height: number;
}

export type CardEventHandler = (
  type: CardEventType,
  card: DeepWriteCard,
  /** drag-start: PointerEvent; renamed: new file path string; resize: CardResizePayload */
  extra?: PointerEvent | string | CardResizePayload
) => void;

export class DeepWriteCard extends Component {
  readonly el: HTMLElement;
  private headerEl: HTMLElement;
  private bodyEl: HTMLElement;
  private editor: EmbeddableMarkdownEditor | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private _active = false;

  constructor(
    private app: App,
    private node: TreeNode,
    private settings: DeepWriteSettings,
    private onEvent: CardEventHandler
  ) {
    super();
    this.el = this.buildElement();
  }

  get nodeRef(): TreeNode {
    return this.node;
  }

  get isActive(): boolean {
    return this._active;
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────

  onload(): void {
    this.initEditor();
  }

  onunload(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  // ── DOM construction ────────────────────────────────────────────────────────

  private inlineTitleEl!: HTMLElement;

  private buildElement(): HTMLElement {
    const el = document.createElement("div");
    el.classList.add("dw-card");
    el.dataset.nodeId = this.node.id;

    el.style.width = `${this.settings.cardWidth}px`;
    el.style.height = `${this.settings.cardHeight}px`;

    // ── Minimal header: drag handle only ──
    this.headerEl = el.createDiv({ cls: "dw-card-header" });

    const dragHandle = this.headerEl.createDiv({ cls: "dw-card-drag-handle" });
    dragHandle.setAttribute("title", "Drag to reorder or reparent");
    dragHandle.createEl("span", { cls: "dw-drag-icon" });

    // ── Body (inline title + editor) ──
    this.bodyEl = el.createDiv({ cls: "dw-card-body" });

    // Inline title — lives at the top of the card body, click to rename
    this.inlineTitleEl = this.bodyEl.createDiv({ cls: "dw-card-inline-title" });
    this.inlineTitleEl.setText(this.node.name);
    this.inlineTitleEl.setAttribute("title", "Click to rename");
    this.inlineTitleEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      this.onEvent("focus", this);
    });
    this.inlineTitleEl.addEventListener("click", (e) => {
      e.stopPropagation();
      this.startInlineRename();
    });

    // ── Keyboard navigation intercept ──
    el.addEventListener("keydown", this.handleKeyDown.bind(this), true);

    // ── Click-to-focus on header ──
    this.headerEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      this.onEvent("focus", this);
    });

    // ── Drag handle ──
    dragHandle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onEvent("drag-start", this, e);
    });

    // ── Resize handle (bottom-right corner) ──
    const resizeHandle = el.createDiv({ cls: "dw-card-resize-handle" });
    resizeHandle.setAttribute("title", "Drag to resize");
    resizeHandle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.startResize(e);
    });

    return el;
  }

  private startInlineRename(): void {
    const titleEl = this.inlineTitleEl;
    const current = this.node.name;

    const input = document.createElement("input");
    input.type = "text";
    input.value = current;
    input.className = "dw-card-rename-input";

    titleEl.replaceWith(input);
    input.focus();
    input.select();

    const commit = async () => {
      const newName = input.value.trim();
      input.replaceWith(titleEl);
      if (!newName || newName === current) return;

      const sanitized = newName.replace(/[\\/:*?"<>|]/g, "-");

      // Compute old and new paths for both the .md file and its children folder
      const oldFilePath = this.node.file.path;
      const oldFolderPath = this.node.childrenFolderPath;

      const fileDir = oldFilePath.includes("/")
        ? oldFilePath.slice(0, oldFilePath.lastIndexOf("/"))
        : "";
      const newFilePath = fileDir ? `${fileDir}/${sanitized}.md` : `${sanitized}.md`;

      const folderDir = oldFolderPath.includes("/")
        ? oldFolderPath.slice(0, oldFolderPath.lastIndexOf("/"))
        : "";
      const newFolderPath = folderDir ? `${folderDir}/${sanitized}` : sanitized;

      try {
        // Rename the .md file first
        await this.app.fileManager.renameFile(this.node.file, newFilePath);

        // Rename the children folder if it exists
        const childrenFolder = this.app.vault.getAbstractFileByPath(oldFolderPath);
        if (childrenFolder instanceof TFolder) {
          await this.app.fileManager.renameFile(childrenFolder, newFolderPath);
        }

        titleEl.setText(newName);
        // Notify the view of the new path so activeNodeId stays in sync
        // before the debounced vault-rename rebuild fires.
        this.onEvent("renamed", this, newFilePath);
      } catch (err) {
        console.error("[DeepWrite] Rename failed:", err);
      }
    };

    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
      if (e.key === "Escape") { input.value = current; input.blur(); }
    });
  }

  // ── Resize ──────────────────────────────────────────────────────────────────

  private startResize(startEvent: PointerEvent): void {
    const startW = this.el.offsetWidth;
    const startH = this.el.offsetHeight;
    const startX = startEvent.clientX;
    const startY = startEvent.clientY;
    const MIN_W = 200;
    const MIN_H = 120;

    this.el.classList.add("dw-card--resizing");

    const onMove = (e: PointerEvent) => {
      const w = Math.max(MIN_W, startW + (e.clientX - startX));
      const h = Math.max(MIN_H, startH + (e.clientY - startY));
      this.el.style.width  = `${w}px`;
      this.el.style.height = `${h}px`;
    };

    const onUp = (e: PointerEvent) => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup",   onUp);
      this.el.classList.remove("dw-card--resizing");

      const w = Math.max(MIN_W, startW + (e.clientX - startX));
      const h = Math.max(MIN_H, startH + (e.clientY - startY));
      this.onEvent("resize", this, { width: w, height: h } as CardResizePayload);
    };

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup",   onUp);
  }

  private initEditor(): void {
    if (this.editor) return;

    const file = this.node.file;

    // Load initial content
    this.app.vault.cachedRead(file).then((content) => {
      // Strip frontmatter before displaying
      const body = stripFrontmatter(content);

      this.editor = attachEmbeddableEditor(
        this.app,
        this.bodyEl,
        this,
        {
          value: body,
          placeholder: "Start writing…",
          onChange: () => {
            this.scheduleSave();
          },
          onEnter: () => false,
          onEscape: () => undefined,
          onSubmit: () => undefined,
          onBlur: () => undefined,
          onPaste: () => undefined,
        }
      );

      this.bodyEl.addEventListener("pointerdown", (e) => {
        e.stopPropagation(); // don't trigger canvas pan
        this.onEvent("focus", this);
      });
    });
  }

  // ── Keyboard navigation ─────────────────────────────────────────────────────

  private handleKeyDown(e: KeyboardEvent): void {
    const key = buildKeyString(e);

    const match = (setting: string) => key === setting;

    if (match(this.settings.keyCreateChild)) {
      e.preventDefault(); e.stopPropagation();
      this.onEvent("create-child", this); return;
    }
    if (match(this.settings.keyCreateSibling)) {
      e.preventDefault(); e.stopPropagation();
      this.onEvent("create-sibling", this); return;
    }
    if (match(this.settings.keyNavigateParent)) {
      e.preventDefault(); e.stopPropagation();
      this.onEvent("navigate-parent", this); return;
    }
    if (match(this.settings.keyNavigatePrevSibling)) {
      e.preventDefault(); e.stopPropagation();
      this.onEvent("navigate-prev-sibling", this); return;
    }
    if (match(this.settings.keyNavigateNextSibling)) {
      e.preventDefault(); e.stopPropagation();
      this.onEvent("navigate-next-sibling", this); return;
    }
    if (match(this.settings.keyNavigateChild)) {
      e.preventDefault(); e.stopPropagation();
      this.onEvent("navigate-child", this); return;
    }
    if (match(this.settings.keyPromoteToSibling)) {
      e.preventDefault(); e.stopPropagation();
      this.onEvent("promote-to-sibling", this); return;
    }
    if (match(this.settings.keyDeleteCard)) {
      e.preventDefault(); e.stopPropagation();
      this.onEvent("delete-card", this); return;
    }
  }

  // ── Active state ────────────────────────────────────────────────────────────

  setActive(active: boolean): void {
    this._active = active;
    this.el.classList.toggle("dw-card--active", active);
    if (active) {
      // Focus the editor on next tick so layout has settled
      setTimeout(() => {
        try {
          (this.editor as any)?.editor?.cm?.focus();
        } catch {
          // editor may not be ready yet
        }
      }, 50);
    }
  }

  // ── Persistence ─────────────────────────────────────────────────────────────

  private scheduleSave(): void {
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveContent();
    }, 500);
  }

  private async saveContent(): Promise<void> {
    if (!this.editor) return;
    const body = this.editor.value;

    try {
      await this.app.fileManager.processFrontMatter(this.node.file, (fm) => {
        // preserve existing frontmatter, just update the file body
        // processFrontMatter handles the frontmatter block; we update via vault.process
      });

      // Read the current file to get its frontmatter block
      const raw = await this.app.vault.read(this.node.file);
      const fm = extractFrontmatterBlock(raw);
      const newContent = fm ? `${fm}\n${body}` : body;
      await this.app.vault.modify(this.node.file, newContent);
    } catch (err) {
      console.error("[DeepWrite] Failed to save card content:", err);
    }
  }

  /** Force an immediate save (e.g., before the card is destroyed). */
  async flushSave(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.saveContent();
  }

  // ── Position / size ──────────────────────────────────────────────────────────

  setPosition(x: number, y: number): void {
    this.el.style.transform = `translate(${x}px, ${y}px)`;
  }

  setSize(width: number, height: number): void {
    this.el.style.width  = `${width}px`;
    this.el.style.height = `${height}px`;
  }

  /** Update the inline title (e.g., after an external rename). */
  updateTitle(name: string): void {
    this.inlineTitleEl.textContent = name;
  }
}

// ── Utilities ─────────────────────────────────────────────────────────────────

/**
 * Convert a KeyboardEvent to a canonical key string like "Ctrl+ArrowRight".
 * Matches the format used in DeepWriteSettings.
 */
export function buildKeyString(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(e.key);
  return parts.join("+");
}

function stripFrontmatter(content: string): string {
  if (!content.startsWith("---")) return content;
  const end = content.indexOf("\n---", 3);
  if (end === -1) return content;
  return content.slice(end + 4).trimStart();
}

function extractFrontmatterBlock(content: string): string | null {
  if (!content.startsWith("---")) return null;
  const end = content.indexOf("\n---", 3);
  if (end === -1) return null;
  return content.slice(0, end + 4);
}
