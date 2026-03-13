import { App, TAbstractFile, TFile, TFolder, Vault } from "obsidian";

export interface TreeNode {
  id: string;
  file: TFile;
  /** Display name (basename without .md) */
  name: string;
  /** Absolute vault path to the children folder, e.g. "my-topic/subtopic-a" */
  childrenFolderPath: string;
  children: TreeNode[];
  parent: TreeNode | null;
  /** Sibling order index from frontmatter `order` field */
  order: number;
  /** Per-card size overrides (stored in frontmatter). Undefined means use global default. */
  width?: number;
  height?: number;
}

/** Build a full tree rooted at `rootFile`. */
export function buildTree(app: App, rootFile: TFile): TreeNode {
  return buildNode(app, rootFile, null);
}

function buildNode(app: App, file: TFile, parent: TreeNode | null): TreeNode {
  const name = file.basename;
  const childrenFolderPath = getChildrenFolderPath(file);
  const order = getFrontmatterOrder(app, file);
  const { width, height } = getFrontmatterSize(app, file);

  const node: TreeNode = {
    id: file.path,
    file,
    name,
    childrenFolderPath,
    children: [],
    parent,
    order,
    width,
    height,
  };

  const folder = app.vault.getAbstractFileByPath(childrenFolderPath);
  if (folder instanceof TFolder) {
    const childFiles = getOrderedChildFiles(app, folder);
    node.children = childFiles.map((cf) => buildNode(app, cf, node));
  }

  return node;
}

/** Given a .md file, returns the expected path of its children folder. */
export function getChildrenFolderPath(file: TFile): string {
  const dirPath = file.parent ? file.parent.path : "";
  if (dirPath === "" || dirPath === "/") {
    return file.basename;
  }
  return `${dirPath}/${file.basename}`;
}

function getFrontmatterOrder(app: App, file: TFile): number {
  const cache = app.metadataCache.getFileCache(file);
  const order = cache?.frontmatter?.["order"];
  return typeof order === "number" ? order : 9999;
}

function getFrontmatterSize(app: App, file: TFile): { width?: number; height?: number } {
  const fm = app.metadataCache.getFileCache(file)?.frontmatter;
  const width  = typeof fm?.["dw-width"]  === "number" ? fm["dw-width"]  : undefined;
  const height = typeof fm?.["dw-height"] === "number" ? fm["dw-height"] : undefined;
  return { width, height };
}

/** Persist a card's custom size to its frontmatter. */
export async function updateCardSize(
  app: App,
  file: TFile,
  width: number,
  height: number
): Promise<void> {
  await app.fileManager.processFrontMatter(file, (fm) => {
    fm["dw-width"]  = Math.round(width);
    fm["dw-height"] = Math.round(height);
  });
}

function getOrderedChildFiles(app: App, folder: TFolder): TFile[] {
  const files: TFile[] = [];
  for (const child of folder.children) {
    if (child instanceof TFile && child.extension === "md") {
      files.push(child);
    }
  }
  files.sort((a, b) => {
    const oa = getFrontmatterOrder(app, a);
    const ob = getFrontmatterOrder(app, b);
    if (oa !== ob) return oa - ob;
    return a.basename.localeCompare(b.basename);
  });
  return files;
}

/** Find a node by file path within a tree. */
export function findNodeByPath(root: TreeNode, filePath: string): TreeNode | null {
  if (root.file.path === filePath) return root;
  for (const child of root.children) {
    const found = findNodeByPath(child, filePath);
    if (found) return found;
  }
  return null;
}

/** Get all nodes in the tree as a flat array. */
export function flattenTree(root: TreeNode): TreeNode[] {
  const result: TreeNode[] = [root];
  for (const child of root.children) {
    result.push(...flattenTree(child));
  }
  return result;
}

// ── Mutation helpers ──────────────────────────────────────────────────────────

/** Create a new child note under `parent`. Returns the new file path. */
export async function createChildNote(
  app: App,
  parent: TreeNode,
  name: string
): Promise<TFile> {
  const vault = app.vault;
  const folderPath = parent.childrenFolderPath;

  await ensureFolder(vault, folderPath);

  const filePath = `${folderPath}/${sanitizeName(name)}.md`;
  const order = parent.children.length;
  const content = buildFrontmatter({ order }) + "\n";

  return vault.create(filePath, content);
}

/** Create a new sibling note next to `sibling` (inserted after it). Returns the new file. */
export async function createSiblingNote(
  app: App,
  sibling: TreeNode,
  name: string
): Promise<TFile> {
  const vault = app.vault;

  const siblingDir = sibling.file.parent
    ? sibling.file.parent.path
    : "";
  const folderPath = siblingDir === "" || siblingDir === "/"
    ? ""
    : siblingDir;

  const siblings = sibling.parent ? sibling.parent.children : [];
  const insertIndex = siblings.indexOf(sibling) + 1;

  const filePath =
    folderPath === ""
      ? `${sanitizeName(name)}.md`
      : `${folderPath}/${sanitizeName(name)}.md`;

  const order = insertIndex;
  const content = buildFrontmatter({ order }) + "\n";

  const newFile = await vault.create(filePath, content);

  // Re-index siblings that come after the new one
  await reindexSiblings(app, siblings, insertIndex, sibling.parent);

  return newFile;
}

/**
 * Move `node` so it becomes a child of `newParent` at `insertIndex`.
 * Moves the file and its children folder if it exists.
 */
export async function moveNode(
  app: App,
  node: TreeNode,
  newParent: TreeNode,
  insertIndex: number
): Promise<void> {
  const vault = app.vault;
  const targetFolder = newParent.childrenFolderPath;

  // Capture the folder the node is leaving before any renames mutate the TFile
  const oldContainingFolder = node.file.parent?.path ?? "";

  await ensureFolder(vault, targetFolder);

  // Find a unique name in the target folder to avoid collisions
  const uniqueBasename = generateAutoName(vault, targetFolder, node.file.basename);
  const newFilePath = `${targetFolder}/${uniqueBasename}.md`;
  const oldChildrenFolderPath = node.childrenFolderPath;

  // Move the .md file
  await vault.rename(node.file, newFilePath);

  // Move the children folder if it exists (rename to match new basename)
  const oldChildrenFolder = app.vault.getAbstractFileByPath(oldChildrenFolderPath);
  if (oldChildrenFolder instanceof TFolder) {
    const newChildrenFolderPath = `${targetFolder}/${uniqueBasename}`;
    await vault.rename(oldChildrenFolder, newChildrenFolderPath);
  }

  // Update order frontmatter
  const movedFile = app.vault.getAbstractFileByPath(newFilePath);
  if (movedFile instanceof TFile) {
    await updateFrontmatterOrder(app, movedFile, insertIndex);
    await reindexSiblings(app, newParent.children, insertIndex + 1, newParent);
  }

  // Remove the old containing folder if it is now empty
  await pruneEmptyFolder(vault, oldContainingFolder);
}

/**
 * Promote `node` from being a child of its parent to being a sibling of its
 * grandparent — i.e. move it up one level (child → sibling).
 * The node is inserted after its former parent in the grandparent's children list.
 */
export async function promoteToSibling(
  app: App,
  node: TreeNode
): Promise<void> {
  const parent = node.parent;
  if (!parent) return; // already at root, can't promote
  const grandParent = parent.parent;

  const vault = app.vault;

  // Capture the folder the node is leaving before any renames mutate the TFile
  const oldContainingFolder = parent.childrenFolderPath;

  // Target folder is grandparent's children folder, or vault root if no grandparent
  const targetFolder = grandParent ? grandParent.childrenFolderPath : "";

  if (targetFolder) {
    await ensureFolder(vault, targetFolder);
  }

  // Find a unique name in the target folder (the node's own name may already be taken)
  const uniqueBasename = generateAutoName(vault, targetFolder, node.file.basename);
  const newFilePath = targetFolder
    ? `${targetFolder}/${uniqueBasename}.md`
    : `${uniqueBasename}.md`;
  const oldChildrenFolderPath = node.childrenFolderPath;

  // Move the .md file (rename to unique name if needed)
  await vault.rename(node.file, newFilePath);

  // Move the children folder if it exists (also rename folder to match new basename)
  const oldChildrenFolder = vault.getAbstractFileByPath(oldChildrenFolderPath);
  if (oldChildrenFolder instanceof TFolder) {
    const newChildrenFolderPath = targetFolder
      ? `${targetFolder}/${uniqueBasename}`
      : uniqueBasename;
    await vault.rename(oldChildrenFolder, newChildrenFolderPath);
  }

  // Assign order: insert after parent in grandparent's sibling list
  if (grandParent) {
    const parentIdx = grandParent.children.indexOf(parent);
    const insertIdx = parentIdx + 1;
    const movedFile = vault.getAbstractFileByPath(newFilePath);
    if (movedFile instanceof TFile) {
      await updateFrontmatterOrder(app, movedFile, insertIdx);
      for (let i = insertIdx; i < grandParent.children.length; i++) {
        await updateFrontmatterOrder(app, grandParent.children[i].file, i + 1);
      }
    }
  }

  // Remove the old containing folder if it is now empty
  await pruneEmptyFolder(vault, oldContainingFolder);
}

/**
 * Delete a node's file and its entire children folder (recursively).
 * Returns the count of deleted files so the caller can confirm with the user.
 */
export async function deleteNode(app: App, node: TreeNode): Promise<void> {
  const vault = app.vault;

  // Delete children folder first (Obsidian requires folder to be empty before deleting,
  // but trash handles it as a unit)
  const childrenFolder = vault.getAbstractFileByPath(node.childrenFolderPath);
  if (childrenFolder instanceof TFolder) {
    await vault.trash(childrenFolder, true);
  }

  // Delete the .md file itself
  await vault.trash(node.file, true);
}

/** Count total notes in a subtree (including the root node). */
export function subtreeSize(node: TreeNode): number {
  return 1 + node.children.reduce((sum, c) => sum + subtreeSize(c), 0);
}

/** Reorder a sibling by dragging it to a new position. */
export async function reorderSibling(
  app: App,
  node: TreeNode,
  newIndex: number
): Promise<void> {
  if (!node.parent) return;
  const siblings = node.parent.children;
  const oldIndex = siblings.indexOf(node);
  if (oldIndex === newIndex) return;

  // Re-number all siblings according to the new order
  const reordered = [...siblings];
  reordered.splice(oldIndex, 1);
  reordered.splice(newIndex, 0, node);

  for (let i = 0; i < reordered.length; i++) {
    await updateFrontmatterOrder(app, reordered[i].file, i);
  }
}

// ── Frontmatter helpers ───────────────────────────────────────────────────────

function buildFrontmatter(fields: Record<string, unknown>): string {
  const lines = ["---"];
  for (const [key, value] of Object.entries(fields)) {
    lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  lines.push("---");
  return lines.join("\n");
}

export async function updateFrontmatterOrder(
  app: App,
  file: TFile,
  order: number
): Promise<void> {
  await app.fileManager.processFrontMatter(file, (fm) => {
    fm["order"] = order;
  });
}

async function reindexSiblings(
  app: App,
  siblings: TreeNode[],
  fromIndex: number,
  _parent: TreeNode | null
): Promise<void> {
  for (let i = fromIndex; i < siblings.length; i++) {
    await updateFrontmatterOrder(app, siblings[i].file, i + 1);
  }
}

// ── Utility ───────────────────────────────────────────────────────────────────

function sanitizeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "-").trim();
}

async function ensureFolder(vault: Vault, folderPath: string): Promise<void> {
  if (!folderPath || folderPath === "/") return;
  const existing = vault.getAbstractFileByPath(folderPath);
  if (existing instanceof TFolder) return;
  await vault.createFolder(folderPath);
}

/**
 * Trash a folder if it is completely empty (no files, no subfolders).
 * Safe to call unconditionally — does nothing if the folder doesn't exist
 * or still has contents.
 */
async function pruneEmptyFolder(vault: Vault, folderPath: string): Promise<void> {
  if (!folderPath || folderPath === "/" || folderPath === "") return;
  const folder = vault.getAbstractFileByPath(folderPath);
  if (!(folder instanceof TFolder)) return;
  if (folder.children.length === 0) {
    await vault.trash(folder, true);
  }
}

/**
 * Generate a unique name based on `base` (typically the parent or sibling note name).
 * Tries `base`, then `base 2`, `base 3`, etc. until one is unused in `folderPath`.
 */
export function generateAutoName(
  vault: Vault,
  folderPath: string,
  base: string
): string {
  const candidates =
    folderPath === "" || folderPath === "/"
      ? vault.getFiles().map((f) => f.basename)
      : (() => {
          const folder = vault.getAbstractFileByPath(folderPath);
          if (!(folder instanceof TFolder)) return [] as string[];
          return folder.children
            .filter((c): c is TFile => c instanceof TFile)
            .map((f) => f.basename);
        })();

  if (!candidates.includes(base)) return base;

  let i = 2;
  while (candidates.includes(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

/** Collect all .md files that are "roots" -- not inside any sibling folder. */
export function isLikelyRootNote(app: App, file: TFile): boolean {
  const parent = file.parent;
  if (!parent) return true;
  // A file is a root if its parent folder is not named after another .md file's basename
  const grandParent = parent.parent;
  if (!grandParent) return true;
  const sibling = grandParent.children.find(
    (c): c is TFile => c instanceof TFile && c.basename === parent.name
  );
  return sibling === undefined;
}
