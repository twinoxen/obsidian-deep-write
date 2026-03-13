/**
 * EmbeddableMarkdownEditor
 *
 * Embeds a fully-functional Obsidian markdown editor (CodeMirror 6, live-preview)
 * inside any HTMLElement -- not just a WorkspaceLeaf.
 *
 * Original technique by mgmeyers (obsidian-kanban) and documented by Fevol:
 * https://fevol.github.io/obsidian-notes/notes/snippets/embeddable-markdown-renderer/
 *
 * The core trick: we resolve the internal `ScrollableMarkdownEditor` prototype by
 * creating a temporary WidgetEditorView via app.embedRegistry, then subclassing it.
 */

import {
  App,
  Component,
  Scope,
  TFile,
  WorkspaceLeaf,
} from "obsidian";
import { EditorSelection, Extension, Prec } from "@codemirror/state";
import { EditorView, keymap, placeholder as cmPlaceholder, ViewUpdate } from "@codemirror/view";
import { around } from "monkey-around";

// These are internal Obsidian types not exported from the public API.
// We access them at runtime via the embed registry.
type ScrollableMarkdownEditor = any;
type WidgetEditorView = any;
type Constructor<T> = new (...args: any[]) => T;

// ── Type resolution ───────────────────────────────────────────────────────────

let _editorPrototype: Constructor<ScrollableMarkdownEditor> | null = null;

function resolveEditorPrototype(app: App): Constructor<ScrollableMarkdownEditor> {
  if (_editorPrototype) return _editorPrototype;

  const widgetEditorView = (app as any).embedRegistry.embedByExtension["md"](
    { app, containerEl: document.createElement("div") },
    null as unknown as TFile,
    ""
  ) as WidgetEditorView;

  widgetEditorView.editable = true;
  widgetEditorView.showEditor();

  // Two prototype levels up from editMode gets us to ScrollableMarkdownEditor
  const proto = Object.getPrototypeOf(
    Object.getPrototypeOf(widgetEditorView.editMode!)
  );
  _editorPrototype = proto.constructor as Constructor<ScrollableMarkdownEditor>;

  widgetEditorView.unload();
  return _editorPrototype;
}

// ── Public interface ──────────────────────────────────────────────────────────

export interface EmbeddableMarkdownEditorOptions {
  /** Initial markdown content */
  value?: string;
  /** Placeholder text shown when editor is empty */
  placeholder?: string;
  /** Extra CSS class on the editor element */
  cls?: string;
  /** Initial cursor position */
  cursorLocation?: { anchor: number; head: number };

  /** Return true to suppress default Enter behaviour */
  onEnter?: (editor: EmbeddableMarkdownEditor, mod: boolean, shift: boolean) => boolean;
  onEscape?: (editor: EmbeddableMarkdownEditor) => void;
  onSubmit?: (editor: EmbeddableMarkdownEditor) => void;
  onBlur?: (editor: EmbeddableMarkdownEditor) => void;
  onPaste?: (e: ClipboardEvent, editor: EmbeddableMarkdownEditor) => void;
  onChange?: (update: ViewUpdate) => void;
}

const defaults: Required<EmbeddableMarkdownEditorOptions> = {
  value: "",
  placeholder: "",
  cls: "",
  cursorLocation: { anchor: 0, head: 0 },
  onEnter: () => false,
  onEscape: () => undefined,
  onSubmit: () => undefined,
  onBlur: () => undefined,
  onPaste: () => undefined,
  onChange: () => undefined,
};

// ── The class itself ──────────────────────────────────────────────────────────

// We can't use a static class declaration because the base class isn't known at
// compile time. Instead we build a factory that returns the correctly-typed class.
export function createEmbeddableMarkdownEditorClass(app: App) {
  const Base = resolveEditorPrototype(app);

  return class EmbeddableMarkdownEditor extends (Base as any) implements ScrollableMarkdownEditor {
    options: Required<EmbeddableMarkdownEditorOptions>;
    initialValue: string;
    scope: Scope;

    constructor(
      appArg: App,
      container: HTMLElement,
      options: EmbeddableMarkdownEditorOptions
    ) {
      super(appArg, container, {
        app: appArg,
        onMarkdownScroll: () => undefined,
        getMode: () => "source",
      });

      this.options = { ...defaults, ...options };
      this.initialValue = this.options.value;
      this.scope = new Scope(appArg.scope);

      // Prevent "Open link in new leaf" hotkey from swallowing Mod+Enter
      this.scope.register(["Mod"], "Enter", () => true);

      // Mock the MarkdownView interface expected by editor commands
      this.owner.editMode = this;
      this.owner.editor = this.editor;

      this.set(this.options.value);

      // Prevent workspace focus being stolen while this editor is active
      this.register(
        around(appArg.workspace as any, {
          setActiveLeaf: (orig: (leaf: WorkspaceLeaf, params?: { focus?: boolean }) => void) =>
            (leaf: WorkspaceLeaf, params: { focus?: boolean }) => {
              if (!this.activeCM.hasFocus) orig.call(appArg.workspace, leaf, params);
            },
        })
      );

      // Blur
      this.editor.cm.contentDOM.addEventListener("blur", () => {
        appArg.keymap.popScope(this.scope);
        if (this._loaded) this.options.onBlur(this);
      });

      // Focus -- sets the workspace activeEditor so editor commands work
      this.editor.cm.contentDOM.addEventListener("focusin", () => {
        appArg.keymap.pushScope(this.scope);
        appArg.workspace.activeEditor = this.owner;
      });

      if (this.options.cls) this.editorEl.classList.add(this.options.cls);

      if (this.options.cursorLocation) {
        this.editor.cm.dispatch({
          selection: EditorSelection.range(
            this.options.cursorLocation.anchor,
            this.options.cursorLocation.head
          ),
        });
      }
    }

    get value(): string {
      return this.editor.cm.state.doc.toString();
    }

    onUpdate(update: ViewUpdate, changed: boolean): void {
      super.onUpdate(update, changed);
      if (changed) this.options.onChange(update);
    }

    buildLocalExtensions(): Extension[] {
      const exts: Extension[] = super.buildLocalExtensions();

      if (this.options.placeholder) {
        exts.push(cmPlaceholder(this.options.placeholder));
      }

      exts.push(
        EditorView.domEventHandlers({
          paste: (event) => {
            this.options.onPaste(event, this);
          },
        })
      );

      exts.push(
        Prec.highest(
          keymap.of([
            {
              key: "Enter",
              run: () => this.options.onEnter(this, false, false),
              shift: () => this.options.onEnter(this, false, true),
            },
            {
              key: "Mod-Enter",
              run: () => this.options.onEnter(this, true, false),
              shift: () => this.options.onEnter(this, true, true),
            },
            {
              key: "Escape",
              run: () => {
                this.options.onEscape(this);
                return true;
              },
              preventDefault: true,
            },
          ])
        )
      );

      return exts;
    }

    destroy(): void {
      if (this._loaded) this.unload();
      this.app.keymap.popScope(this.scope);
      this.app.workspace.activeEditor = null;
      this.containerEl.empty();
      super.destroy();
    }

    onunload(): void {
      super.onunload();
      this.destroy();
    }
  };
}

/** Type alias for instances produced by the factory. */
export type EmbeddableMarkdownEditor = InstanceType<
  ReturnType<typeof createEmbeddableMarkdownEditorClass>
>;

/**
 * Convenience: create and attach an editor to a container element,
 * registering it as a child of `component` for lifecycle management.
 */
export function attachEmbeddableEditor(
  app: App,
  container: HTMLElement,
  component: Component,
  options: EmbeddableMarkdownEditorOptions
): EmbeddableMarkdownEditor {
  const EditorClass = createEmbeddableMarkdownEditorClass(app);
  const editor = new EditorClass(app, container, options);
  component.addChild(editor as unknown as Component);
  return editor;
}
