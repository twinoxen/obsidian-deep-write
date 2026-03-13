# Deep Write

A spatial canvas plugin for [Obsidian](https://obsidian.md) that lets you author and organize related markdown notes as a visual tree of cards.

Open any note as the root of a Deep Write workspace and its children appear as an interactive, pannable, zoomable tree — each card a fully editable live markdown editor.

## How it works

Deep Write uses your vault's **folder structure** to represent the tree. A note's children are `.md` files stored in a folder that shares the note's name:

```
My Topic.md
My Topic/
  Subtopic A.md
  Subtopic B.md
  Subtopic B/
    Detail 1.md
```

Sibling order is stored in each note's frontmatter (`order` field) and is managed automatically as you create, move, or reorder cards.

## Getting started

1. Install the plugin and enable it in Obsidian's Community Plugins settings.
2. Open any markdown note.
3. Click the **Deep Write** ribbon icon (grid layout) or run **"Open current file as Deep Write workspace"** from the command palette.

The note opens as the root card, and any existing child notes appear as connected cards branching to the right.

## Navigation

| Action | Default shortcut |
|---|---|
| Focus child card | `Ctrl + →` |
| Focus parent card | `Ctrl + ←` |
| Focus next sibling | `Ctrl + ↓` |
| Focus previous sibling | `Ctrl + ↑` |
| Pan canvas | Click and drag on the background |
| Zoom in / out | Scroll wheel on the background, or `Ctrl + +` / `Ctrl + -` |
| Reset zoom | `Ctrl + 0` or the **100%** button |

All keyboard shortcuts are configurable in the plugin settings.

## Creating & structuring notes

| Action | Default shortcut |
|---|---|
| Create child note | `Ctrl + Shift + →` |
| Create sibling note (below) | `Ctrl + Shift + ↓` |
| Promote card one level up | `Ctrl + Shift + P` |
| Delete active card | `Ctrl + Delete` |

**Promote to sibling** moves a card up one level — the card becomes a sibling of its former parent rather than its child. This is useful for restructuring a deep tree.

**Delete** trashes the card and its entire subtree (all descendant notes and their folder). A confirmation dialog is shown by default; you can disable it in settings or check "Do not ask again" in the dialog itself.

## Drag and drop

Cards can be **dragged** to rearrange the tree:

- Drop a card onto another card to make it a **child** of that card.
- Drop between cards to **reorder** siblings.

## Resizing cards

Each card has a resize handle in its bottom-right corner. Resizing a card saves its custom dimensions to its frontmatter (`dw-width` and `dw-height`), so the size is restored the next time you open the workspace.

## Context menu

Right-click (or use the file-explorer / editor context menus) to open any note directly in Deep Write via the **"Open in Deep Write"** option.

## Settings

Open **Settings → Deep Write** to configure:

| Setting | Default | Description |
|---|---|---|
| Card width | 420 px | Default width of each card |
| Card height | 320 px | Default height of each card |
| Horizontal gap | 80 px | Space between a parent and its children |
| Vertical gap | 24 px | Space between sibling cards |
| Animation duration | 300 ms | Speed of the active-card centering animation |
| Minimum zoom | 0.2 | Smallest zoom level (20%) |
| Maximum zoom | 2.0 | Largest zoom level (200%) |
| Confirm before deleting | on | Show a confirmation dialog before deleting a card |
| Keybindings | various | All navigation and creation shortcuts are customizable |

## Frontmatter fields

Deep Write adds and reads the following frontmatter fields automatically — you don't need to edit them by hand:

| Field | Description |
|---|---|
| `order` | Sibling sort order (integer, lower = higher in the tree) |
| `dw-width` | Per-card width override in pixels |
| `dw-height` | Per-card height override in pixels |

## Installation

Until this plugin is listed in the community plugin browser, install it manually:

1. Download (or build) `main.js`, `manifest.json`, and `styles.css`.
2. Copy them into `<your vault>/.obsidian/plugins/deep-write/`.
3. Reload Obsidian and enable **Deep Write** in **Settings → Community Plugins**.

### Building from source

```bash
npm install
npm run build
```

The compiled `main.js` is written to the project root.

## License

MIT
