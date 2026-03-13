import { TreeNode } from "./tree-model";
import { DeepWriteSettings } from "./settings";

export interface LayoutEntry {
  x: number;
  y: number;
  /** Resolved card width (per-node override or global default) */
  width: number;
  /** Resolved card height (per-node override or global default) */
  height: number;
}

export type LayoutMap = Map<string, LayoutEntry>;

/**
 * Compute absolute canvas positions for every node in the tree.
 *
 * Layout strategy:
 *   - The root sits at (0, 0) (its top-left corner).
 *   - Children are placed to the right of their parent by (parentWidth + horizontalGap).
 *   - Siblings are stacked vertically with `verticalGap` between them.
 *   - Each node is vertically centered over its subtree.
 *
 * Returns a LayoutMap (nodeId → {x, y, width, height}).
 */
export function computeLayout(
  root: TreeNode,
  settings: DeepWriteSettings
): LayoutMap {
  const layout: LayoutMap = new Map();
  const vGap = settings.verticalGap;
  const hGap = settings.horizontalGap;

  function nodeW(node: TreeNode): number {
    return node.width  ?? settings.cardWidth;
  }
  function nodeH(node: TreeNode): number {
    return node.height ?? settings.cardHeight;
  }

  /** Total vertical space consumed by the subtree rooted at node. */
  function subtreeHeight(node: TreeNode): number {
    if (node.children.length === 0) return nodeH(node);
    const childrenTotal =
      node.children.reduce((sum, c) => sum + subtreeHeight(c), 0) +
      (node.children.length - 1) * vGap;
    return Math.max(nodeH(node), childrenTotal);
  }

  function assign(node: TreeNode, x: number, topY: number): void {
    const sh = subtreeHeight(node);
    const nh = nodeH(node);
    const nw = nodeW(node);
    const nodeY = topY + (sh - nh) / 2;
    layout.set(node.id, { x, y: nodeY, width: nw, height: nh });

    if (node.children.length === 0) return;

    const childX = x + nw + hGap;
    let cursor = topY;
    for (const child of node.children) {
      const childSH = subtreeHeight(child);
      assign(child, childX, cursor);
      cursor += childSH + vGap;
    }
  }

  assign(root, 0, 0);
  return layout;
}

/** Return the bounding box of all laid-out nodes (in canvas coordinates). */
export function getBounds(
  layout: LayoutMap
): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  for (const { x, y, width, height } of layout.values()) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + width);
    maxY = Math.max(maxY, y + height);
  }

  return { minX, minY, maxX, maxY };
}
