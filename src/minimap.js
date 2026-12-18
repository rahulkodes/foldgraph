/**
 * Minimap geometry and canvas controller.
 *
 * Pure helpers map world coordinates to and from the 168 × 108 CSS px map and
 * compute the camera's viewport rectangle; the controller draws cards as light
 * blocks plus the viewport rectangle on one DPR-aware canvas (no per-card DOM)
 * and turns pointer input into camera jumps.
 */

export const MINIMAP_WIDTH = 168;
export const MINIMAP_HEIGHT = 108;
export const MINIMAP_PADDING = 6;
export const MINIMAP_DRAG_DURATION = 200;
export const MINIMAP_MAX_HZ = 30;

const MINIMAP_MIN_SPAN = 200;

/**
 * Fit world bounds inside the minimap's padded content box, preserving aspect
 * ratio. Returns the world→minimap transform plus offsets.
 * @param {{ x?: number, y?: number, width: number, height: number }} bounds
 * @param {{ width?: number, height?: number, padding?: number }} [options]
 */
export function minimapTransform(bounds, options = {}) {
  const width = options.width ?? MINIMAP_WIDTH;
  const height = options.height ?? MINIMAP_HEIGHT;
  const padding = options.padding ?? MINIMAP_PADDING;
  const availableWidth = Math.max(1, width - padding * 2);
  const availableHeight = Math.max(1, height - padding * 2);
  const rawWidth = Math.max(0, Number(bounds?.width) || 0);
  const rawHeight = Math.max(0, Number(bounds?.height) || 0);
  const worldWidth = Math.max(rawWidth, MINIMAP_MIN_SPAN);
  const worldHeight = Math.max(rawHeight, MINIMAP_MIN_SPAN);
  const scale = Math.min(availableWidth / worldWidth, availableHeight / worldHeight);
  const contentWidth = rawWidth * scale;
  const contentHeight = rawHeight * scale;
  const originX = bounds?.x ?? 0;
  const originY = bounds?.y ?? 0;
  const offsetX = padding + (availableWidth - Math.min(contentWidth, availableWidth)) / 2;
  const offsetY = padding + (availableHeight - Math.min(contentHeight, availableHeight)) / 2;
  return {
    scale,
    offsetX,
    offsetY,
    originX,
    originY,
    padding,
    width,
    height,
  };
}

/** Map a world point to minimap CSS pixels. */
export function worldPointToMinimap(point, transform) {
  return {
    x: transform.offsetX + (point.x - transform.originX) * transform.scale,
    y: transform.offsetY + (point.y - transform.originY) * transform.scale,
  };
}

/** Map a minimap CSS-pixel point back to world space. */
export function minimapPointToWorld(point, transform) {
  if (!transform || !transform.scale) return { x: 0, y: 0 };
  return {
    x: transform.originX + (point.x - transform.offsetX) / transform.scale,
    y: transform.originY + (point.y - transform.offsetY) / transform.scale,
  };
}

/**
 * The world-space rectangle visible through a camera.
 * @param {{ pan: { x: number, y: number }, scale: number }} camera
 * @param {{ width: number, height: number }} viewportSize
 */
export function viewportWorldRect(camera, viewportSize) {
  const scale = camera.scale || 1;
  return {
    x: -camera.pan.x / scale,
    y: -camera.pan.y / scale,
    width: viewportSize.width / scale,
    height: viewportSize.height / scale,
  };
}

/**
 * The minimap-space rectangle for the camera's visible region.
 * @param {{ pan: { x: number, y: number }, scale: number }} camera
 * @param {{ width: number, height: number }} viewportSize
 * @param {ReturnType<typeof minimapTransform>} transform
 */
export function minimapViewportRect(camera, viewportSize, transform) {
  const world = viewportWorldRect(camera, viewportSize);
  const topLeft = worldPointToMinimap(
    { x: world.x, y: world.y },
    transform,
  );
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: world.width * transform.scale,
    height: world.height * transform.scale,
  };
}

/** Clamp a minimap-space point to the padded content area. */
export function clampMinimapPoint(point, transform) {
  const padding = transform.padding ?? MINIMAP_PADDING;
  return {
    x: Math.min(
      transform.width - padding,
      Math.max(padding, point.x),
    ),
    y: Math.min(
      transform.height - padding,
      Math.max(padding, point.y),
    ),
  };
}

/**
 * Compute the next camera pan that centres a world point, before clamping.
 * Pure sibling of the graph view's `centerOnWorldPoint`.
 */
export function panForWorldPoint(
  point,
  scale,
  viewportSize,
) {
  return {
    x: viewportSize.width / 2 - point.x * scale,
    y: viewportSize.height / 2 - point.y * scale,
  };
}

function drawingTransform(canvas) {
  const ratio = Math.max(
    1,
    Math.min(3, Number(globalThis.devicePixelRatio) || 1),
  );
  const width = canvas.clientWidth || MINIMAP_WIDTH;
  const height = canvas.clientHeight || MINIMAP_HEIGHT;
  if (canvas.width !== Math.round(width * ratio)) {
    canvas.width = Math.round(width * ratio);
  }
  if (canvas.height !== Math.round(height * ratio)) {
    canvas.height = Math.round(height * ratio);
  }
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return context;
}

/**
 * Create the minimap controller. It attaches scoped pointer and wheel
 * listeners only inside the minimap panel, so the graph viewport never pans or
 * zooms from events outside its bounds.
 *
 * @param {{
 *   panel: HTMLElement,
 *   canvas: HTMLCanvasElement,
 *   getSnapshot: () => {
 *     bounds: { x?: number, y?: number, width: number, height: number },
 *     groups: { path: string, x: number, y: number, width?: number, height: number, depth?: number }[],
 *     selection: Iterable<string>,
 *     primary?: string | null,
 *     matches?: Iterable<string>,
 *     currentMatch?: string | null,
 *     camera: { pan: { x: number, y: number }, scale: number },
 *     viewport: { width: number, height: number },
 *   },
 *   onJump: (worldPoint: { x: number, y: number }, options: { animate: boolean }) => void,
 * }} options
 */
export function createMinimapController({ panel, canvas, getSnapshot, onJump }) {
  let snapshot = null;
  let transform = null;
  let frame = 0;
  let lastDraw = 0;
  let dragging = false;
  let pointerId = null;
  let lastViewportRect = null;
  let lastTransform = null;
  /** Cached map layer (background + cards) so camera-only redraws copy it. */
  const cardLayer = document.createElement("canvas");
  let cardLayerKey = null;

  function draw() {
    frame = 0;
    snapshot = getSnapshot();
    if (!snapshot || !canvas) return;
    const context = drawingTransform(canvas);
    if (!context) return;
    const width = canvas.clientWidth || MINIMAP_WIDTH;
    const height = canvas.clientHeight || MINIMAP_HEIGHT;
    const styles = getComputedStyle(canvas);
    const accent =
      styles.getPropertyValue("--macos-blue").trim() || "#007AFF";
    const surface =
      styles.getPropertyValue("--minimap-surface").trim() ||
      "rgba(0, 0, 0, 0.04)";
    const cardColor =
      styles.getPropertyValue("--minimap-card").trim() ||
      "rgba(142, 142, 147, 0.38)";
    const selectedColor =
      styles.getPropertyValue("--minimap-selected").trim() || accent;
    const viewportFill =
      styles.getPropertyValue("--minimap-viewport-fill").trim() ||
      "rgba(0, 122, 255, 0.12)";

    transform = minimapTransform(snapshot.bounds, { width, height });
    lastTransform = { ...transform };

    const selection = new Set(snapshot.selection ?? []);
    const matches = new Set(snapshot.matches ?? []);
    const currentMatch = snapshot.currentMatch ?? null;
    const cards = snapshot.groups ?? [];
    const cardWidth = 204;
    // The card layer only changes when layout/selection/search/theme changes;
    // panning redraws just the viewport rectangle over the cached layer.
    const layerKey = [
      cards,
      selection.size ? [...selection].sort().join("\u0000") : "",
      matches.size ? [...matches].sort().join("\u0000") : "",
      currentMatch ?? "",
      accent,
      surface,
      cardColor,
      selectedColor,
      width,
      height,
      canvas.width,
      canvas.height,
    ];
    const sameLayer =
      cardLayerKey &&
      cardLayerKey.length === layerKey.length &&
      layerKey.every((value, index) => cardLayerKey[index] === value);

    if (!sameLayer) {
      cardLayer.width = canvas.width;
      cardLayer.height = canvas.height;
      const layerContext = cardLayer.getContext("2d");
      if (!layerContext) return;
      const ratio = width > 0 ? canvas.width / width : 1;
      layerContext.setTransform(ratio, 0, 0, ratio, 0, 0);
      layerContext.clearRect(0, 0, width, height);
      // Soft map background.
      layerContext.fillStyle = surface;
      layerContext.beginPath();
      layerContext.roundRect?.(0.5, 0.5, width - 1, height - 1, 8);
      if (!layerContext.roundRect) {
        layerContext.rect(0.5, 0.5, width - 1, height - 1);
      }
      layerContext.fill();

      for (const group of cards) {
        const topLeft = worldPointToMinimap(
          { x: group.x, y: group.y },
          transform,
        );
        const cardHeight = Math.max(2, group.height * transform.scale);
        const w = Math.max(4, (group.width ?? cardWidth) * transform.scale);
        const h = Math.max(2, cardHeight);
        const isSelected = selection.has(group.path);
        const isMatch = matches.has(group.path);
        const isCurrent = currentMatch === group.path;
        layerContext.fillStyle =
          isCurrent || isSelected
            ? selectedColor
            : isMatch
              ? accent
              : cardColor;
        layerContext.globalAlpha =
          isCurrent || isSelected ? 0.95 : isMatch ? 0.7 : 0.85;
        layerContext.beginPath();
        layerContext.roundRect?.(topLeft.x, topLeft.y, w, h, 1.5);
        if (!layerContext.roundRect) {
          layerContext.rect(topLeft.x, topLeft.y, w, h);
        }
        layerContext.fill();
      }
      layerContext.globalAlpha = 1;
      cardLayerKey = layerKey;
    }

    context.clearRect(0, 0, width, height);
    context.globalAlpha = 1;
    context.drawImage(cardLayer, 0, 0, width, height);

    const viewport = minimapViewportRect(
      snapshot.camera,
      snapshot.viewport,
      transform,
    );
    lastViewportRect = { ...viewport };
    context.fillStyle = viewportFill;
    context.strokeStyle = accent;
    context.lineWidth = 1.5;
    const vx = Math.max(0.75, Math.min(width - 0.75, viewport.x));
    const vy = Math.max(0.75, Math.min(height - 0.75, viewport.y));
    const vw = Math.max(2, Math.min(width - 1.5 - vx, viewport.width));
    const vh = Math.max(2, Math.min(height - 1.5 - vy, viewport.height));
    context.beginPath();
    context.roundRect?.(vx, vy, vw, vh, 2);
    if (!context.roundRect) context.rect(vx, vy, vw, vh);
    context.fill();
    context.stroke();
  }

  /**
   * Request a redraw. During camera motion the controller coalesces to at most
   * 30 Hz; a quiet redraw (layout/selection change) runs on the next frame.
   * @param {{ immediate?: boolean }} [options]
   */
  function scheduleDraw({ immediate = false } = {}) {
    if (!canvas || panel.hidden) return;
    if (frame) return;
    const now = performance.now();
    const minimumGap = 1000 / MINIMAP_MAX_HZ;
    const elapsed = now - lastDraw;
    const wait = immediate || elapsed >= minimumGap ? 0 : minimumGap - elapsed;
    if (wait <= 0) {
      frame = requestAnimationFrame((timestamp) => {
        lastDraw = timestamp;
        draw();
      });
    } else {
      frame = requestAnimationFrame(() => {
        frame = 0;
        scheduleDraw();
      });
    }
  }

  function jumpFromEvent(event, { animate }) {
    if (!transform || !snapshot) {
      snapshot = getSnapshot();
      if (!snapshot) return;
      const width = canvas.clientWidth || MINIMAP_WIDTH;
      const height = canvas.clientHeight || MINIMAP_HEIGHT;
      transform = minimapTransform(snapshot.bounds, { width, height });
    }
    const rect = canvas.getBoundingClientRect();
    const local = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
    const clamped = clampMinimapPoint(local, transform);
    const world = minimapPointToWorld(clamped, transform);
    onJump?.(world, { animate });
  }

  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    pointerId = event.pointerId ?? null;
    try {
      canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointers may refuse capture; drag still tracks on the canvas.
    }
    jumpFromEvent(event, { animate: true });
  }

  function onPointerMove(event) {
    if (!dragging) return;
    event.preventDefault();
    event.stopPropagation();
    jumpFromEvent(event, { animate: false });
  }

  function onPointerUp(event) {
    if (!dragging) return;
    event.preventDefault();
    event.stopPropagation();
    dragging = false;
    try {
      if (pointerId != null) canvas.releasePointerCapture?.(pointerId);
    } catch {
      // Released implicitly in most engines.
    }
    pointerId = null;
  }

  function onWheel(event) {
    // Keep wheel events inside the minimap from zooming or panning the graph;
    // events outside its bounds never reach this handler.
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyDown(event) {
    if (!snapshot) {
      snapshot = getSnapshot();
      if (!snapshot) return;
    }
    const stepKeys = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const direction = stepKeys[event.key];
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    const scale = snapshot.camera?.scale || 1;
    const viewport = snapshot.viewport ?? { width: 1, height: 1 };
    const worldWidth = viewport.width / scale;
    const worldHeight = viewport.height / scale;
    const centre = {
      x: -snapshot.camera.pan.x / scale + worldWidth / 2,
      y: -snapshot.camera.pan.y / scale + worldHeight / 2,
    };
    const target = {
      x: centre.x + direction[0] * worldWidth * 0.25,
      y: centre.y + direction[1] * worldHeight * 0.25,
    };
    onJump?.(target, { animate: true });
  }

  canvas?.addEventListener("keydown", onKeyDown);
  panel.addEventListener("pointerdown", onPointerDown);
  panel.addEventListener("pointermove", onPointerMove);
  panel.addEventListener("pointerup", onPointerUp);
  panel.addEventListener("pointercancel", onPointerUp);
  panel.addEventListener("wheel", onWheel, { passive: false });

  return {
    invalidate: scheduleDraw,
    drawNow() {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      lastDraw = performance.now();
      draw();
    },
    isDragging: () => dragging,
    getMetrics: () => ({
      transform: lastTransform ? { ...lastTransform } : null,
      viewportRect: lastViewportRect ? { ...lastViewportRect } : null,
    }),
    destroy() {
      if (frame) cancelAnimationFrame(frame);
      panel.removeEventListener("pointerdown", onPointerDown);
      panel.removeEventListener("pointermove", onPointerMove);
      panel.removeEventListener("pointerup", onPointerUp);
      panel.removeEventListener("pointercancel", onPointerUp);
      panel.removeEventListener("wheel", onWheel);
      canvas?.removeEventListener("keydown", onKeyDown);
    },
  };
}
