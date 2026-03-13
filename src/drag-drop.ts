import { App } from "obsidian";
import { TreeNode, moveNode, reorderSibling, promoteToSibling } from "./tree-model";
import { DeepWriteCard } from "./card";
import { LayoutMap } from "./layout";
import { DeepWriteSettings } from "./settings";

export interface DragDropCallbacks {
  onRebuild: () => Promise<void>;
  onFocusNode: (nodeId: string) => void;
  getCards: () => Map<string, DeepWriteCard>;
  getLayoutMap: () => LayoutMap;
  /** Outer clipping viewport — used for bounds checking and client→world conversion */
  getViewportEl: () => HTMLElement;
  /** Inner transform layer — ghost is appended here */
  getWorldEl: () => HTMLElement;
  getPan: () => { x: number; y: number };
  getScale: () => number;
}

interface DragState {
  card: DeepWriteCard;
  ghost: HTMLElement;
  /** Grab offset in world coords so the ghost follows the pointer at the grab point */
  grabOffsetX: number;
  grabOffsetY: number;
  currentTarget: DropTarget | null;
}

interface DropTarget {
  /**
   * promote  — dragging card onto its direct parent → becomes sibling of parent
   * reorder  — dragging over a sibling → reorder within siblings
   * reparent — dragging over any other card → becomes child of that card
   */
  type: "reparent" | "reorder" | "promote";
  targetCard: DeepWriteCard;
  insertIndex?: number;
}

export class DragDropManager {
  private drag: DragState | null = null;
  private indicators: HTMLElement[] = [];

  constructor(
    private app: App,
    private settings: DeepWriteSettings,
    private callbacks: DragDropCallbacks
  ) {}

  // ── Start ────────────────────────────────────────────────────────────────────

  startDrag(card: DeepWriteCard, pointerEvent: PointerEvent): void {
    if (this.drag) this.cancelDrag();

    const layout = this.callbacks.getLayoutMap();
    const worldEl = this.callbacks.getWorldEl();

    const pos = layout.get(card.nodeRef.id);
    if (!pos) return;

    // Convert the grab point (pointer position) from client to world coords
    const grabWorld = this.clientToWorld(pointerEvent.clientX, pointerEvent.clientY);
    // Offset from the card's top-left to the grab point
    const grabOffsetX = grabWorld.x - pos.x;
    const grabOffsetY = grabWorld.y - pos.y;

    // Build ghost at the card's current world position (use actual card size)
    const ghost = card.el.cloneNode(true) as HTMLElement;
    ghost.classList.add("dw-drag-ghost");
    ghost.style.width = `${pos.width}px`;
    ghost.style.height = `${pos.height}px`;
    ghost.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    worldEl.appendChild(ghost);

    card.el.classList.add("dw-card--dragging");

    this.drag = { card, ghost, grabOffsetX, grabOffsetY, currentTarget: null };

    // Use document-level listeners so events aren't lost outside worldEl
    document.addEventListener("pointermove", this.onPointerMove);
    document.addEventListener("pointerup", this.onPointerUp);
    document.addEventListener("keydown", this.onKeyDown);
  }

  // ── Pointer move ─────────────────────────────────────────────────────────────

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.drag) return;

    // Cancel if pointer leaves the visible viewport
    const viewport = this.callbacks.getViewportEl();
    const rect = viewport.getBoundingClientRect();
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    ) {
      this.cancelDrag();
      return;
    }

    // Convert client position to world coords, then subtract the grab offset
    const world = this.clientToWorld(e.clientX, e.clientY);
    const ghostX = world.x - this.drag.grabOffsetX;
    const ghostY = world.y - this.drag.grabOffsetY;

    this.drag.ghost.style.transform = `translate(${ghostX}px, ${ghostY}px)`;

    const target = this.findDropTarget(ghostX, ghostY, this.drag.card);
    this.updateDropIndicators(target);
    this.drag.currentTarget = target;
  };

  // ── Pointer up ───────────────────────────────────────────────────────────────

  private onPointerUp = async (e: PointerEvent): Promise<void> => {
    if (!this.drag) return;
    const { card, currentTarget } = this.drag;
    this.endDrag();

    if (!currentTarget) return;

    if (currentTarget.type === "promote") {
      await promoteToSibling(this.app, card.nodeRef);
      await this.callbacks.onRebuild();
      this.callbacks.onFocusNode(card.nodeRef.file.path);
    } else if (currentTarget.type === "reparent") {
      await moveNode(
        this.app,
        card.nodeRef,
        currentTarget.targetCard.nodeRef,
        currentTarget.targetCard.nodeRef.children.length
      );
      await this.callbacks.onRebuild();
      this.callbacks.onFocusNode(card.nodeRef.file.path);
    } else if (currentTarget.type === "reorder") {
      await reorderSibling(this.app, card.nodeRef, currentTarget.insertIndex ?? 0);
      await this.callbacks.onRebuild();
      this.callbacks.onFocusNode(card.nodeRef.file.path);
    }
  };

  // ── Escape to cancel ─────────────────────────────────────────────────────────

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.drag) {
      e.preventDefault();
      this.cancelDrag();
    }
  };

  // ── Cleanup ──────────────────────────────────────────────────────────────────

  private endDrag(): void {
    if (!this.drag) return;
    const { card, ghost } = this.drag;

    document.removeEventListener("pointermove", this.onPointerMove);
    document.removeEventListener("pointerup", this.onPointerUp);
    document.removeEventListener("keydown", this.onKeyDown);

    card.el.classList.remove("dw-card--dragging");
    ghost.remove();
    this.clearDropIndicators();
    this.drag = null;
  }

  cancelDrag(): void {
    this.endDrag();
  }

  // ── Drop target detection ────────────────────────────────────────────────────

  /**
   * Determine the drop action for the current ghost position.
   *
   * Promote (highest priority):
   *   The ghost's LEFT EDGE has passed back into the parent's column
   *   (ghostX < parentPos.x + cardWidth). The user just needs to drag
   *   leftward — no precise overlap required.
   *
   * Reorder:
   *   Ghost overlaps a same-level sibling (AABB).
   *
   * Reparent:
   *   Ghost overlaps any other card (circular drops blocked).
   */
  private findDropTarget(
    ghostX: number,
    ghostY: number,
    draggingCard: DeepWriteCard
  ): DropTarget | null {
    const layout = this.callbacks.getLayoutMap();
    const cards = this.callbacks.getCards();

    const draggingEntry = layout.get(draggingCard.nodeRef.id);
    const ghostW = draggingEntry?.width  ?? this.settings.cardWidth;
    const ghostH = draggingEntry?.height ?? this.settings.cardHeight;
    const ghostCY = ghostY + ghostH / 2;
    const ghostCenterX = ghostX + ghostW / 2;

    const draggingNode = draggingCard.nodeRef;
    const parentNode = draggingNode.parent;

    // ── Priority 1: Promote ──────────────────────────────────────────────────
    // Trigger when the ghost center drifts left of the parent's right edge.
    if (parentNode) {
      const parentEntry = layout.get(parentNode.id);
      const parentCard = cards.get(parentNode.id);
      if (parentEntry && parentCard && ghostCenterX < parentEntry.x + parentEntry.width) {
        return { type: "promote", targetCard: parentCard };
      }
    }

    // ── Priority 2 & 3: Overlap-based ────────────────────────────────────────
    let bestOverlap = 0;
    let bestTarget: DropTarget | null = null;

    for (const [, card] of cards) {
      if (card === draggingCard) continue;
      if (parentNode && card.nodeRef.id === parentNode.id) continue;

      const pos = layout.get(card.nodeRef.id);
      if (!pos) continue;

      const ox = Math.max(0, Math.min(ghostX + ghostW, pos.x + pos.width)  - Math.max(ghostX, pos.x));
      const oy = Math.max(0, Math.min(ghostY + ghostH, pos.y + pos.height) - Math.max(ghostY, pos.y));
      const overlap = ox * oy;
      if (overlap < 1500 || overlap <= bestOverlap) continue;
      bestOverlap = overlap;

      const targetNode = card.nodeRef;

      const isSibling =
        parentNode !== null &&
        targetNode.parent !== null &&
        parentNode.id === targetNode.parent.id;

      if (isSibling) {
        const targetIdx = parentNode!.children.indexOf(targetNode);
        const insertIndex = ghostCY < pos.y + pos.height / 2 ? targetIdx : targetIdx + 1;
        bestTarget = { type: "reorder", targetCard: card, insertIndex };
      } else if (!isDescendant(targetNode, draggingNode)) {
        bestTarget = { type: "reparent", targetCard: card };
      }
    }

    return bestTarget;
  }

  // ── Visual indicators ────────────────────────────────────────────────────────

  private updateDropIndicators(target: DropTarget | null): void {
    this.clearDropIndicators();
    if (!target) return;

    const worldEl = this.callbacks.getWorldEl();
    const layout = this.callbacks.getLayoutMap();
    const pos = layout.get(target.targetCard.nodeRef.id);
    if (!pos) return;

    if (target.type === "promote") {
      target.targetCard.el.classList.add("dw-card--promote-target");
      this.indicators.push(target.targetCard.el);
    } else if (target.type === "reparent") {
      target.targetCard.el.classList.add("dw-card--drop-target");
      this.indicators.push(target.targetCard.el);
    } else {
      const insertY =
        (target.insertIndex ?? 0) === 0 ? pos.y - 8 : pos.y + pos.height + 8;

      const line = document.createElement("div");
      line.classList.add("dw-drop-line");
      line.style.transform = `translate(${pos.x}px, ${insertY}px)`;
      line.style.width = `${pos.width}px`;
      worldEl.appendChild(line);
      this.indicators.push(line);
    }
  }

  private clearDropIndicators(): void {
    for (const el of this.indicators) {
      el.classList.remove("dw-card--drop-target");
      el.classList.remove("dw-card--promote-target");
      if (el.classList.contains("dw-drop-line")) el.remove();
    }
    this.indicators = [];
  }

  // ── Coordinate conversion ────────────────────────────────────────────────────

  /**
   * Convert a client (viewport) coordinate to a world coordinate.
   *
   * worldEl transform: translate(panX, panY) scale(scale)
   * So: clientX = viewportLeft + panX + worldX * scale
   *     worldX  = (clientX - viewportLeft - panX) / scale
   */
  private clientToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const viewport = this.callbacks.getViewportEl();
    const rect = viewport.getBoundingClientRect();
    const pan = this.callbacks.getPan();
    const scale = this.callbacks.getScale();
    return {
      x: (clientX - rect.left - pan.x) / scale,
      y: (clientY - rect.top - pan.y) / scale,
    };
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function isDescendant(candidate: TreeNode, ancestor: TreeNode): boolean {
  let node: TreeNode | null = candidate.parent;
  while (node) {
    if (node.id === ancestor.id) return true;
    node = node.parent;
  }
  return false;
}
