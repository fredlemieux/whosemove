// Getting about a picture bigger than its frame, without a scrollbar: a mouse drags it, and a navigator in the
// corner draws the whole picture small, with a box round the part in view. Drag the box, or click to jump there.
// The frame still scrolls the browser's own way, so a wheel, a trackpad and a finger pan it as they always did.

const SVG = "http://www.w3.org/2000/svg";
const MAP = { width: 184, height: 112 }; // the navigator is no bigger than this, and the picture's own shape
const DRAG_FROM = 5; // a press that moves less than this is still a click
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** One of the navigator's marks, in the picture's own units: a card, a lane, a planet. */
export function mark(tag, cls, attrs) {
  const e = document.createElementNS(SVG, tag);
  if (cls) e.setAttribute("class", cls);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/** Lets a mouse drag `scroller`'s picture about. A drag that began on a card isn't also a click on it. */
export function wirePan(scroller) {
  let drag = null;
  scroller.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop, moved: false };
  });
  scroller.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_FROM) return;
    if (!drag.moved) scroller.setPointerCapture(e.pointerId);
    drag.moved = true;
    scroller.classList.add("panning");
    scroller.scrollTo({ left: drag.left - (e.clientX - drag.x), top: drag.top - (e.clientY - drag.y), behavior: "instant" });
  });
  const done = () => {
    const moved = drag?.moved;
    drag = null;
    scroller.classList.remove("panning");
    if (!moved) return;
    // The click that ends a drag belongs to nothing.
    const swallow = (e) => (e.stopPropagation(), e.preventDefault());
    scroller.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => scroller.removeEventListener("click", swallow, { capture: true }));
  };
  scroller.addEventListener("pointerup", done);
  scroller.addEventListener("pointercancel", done);
}

/**
 * Makes a navigator for `scroller`. `picture()` is where the whole picture is on screen now ({ left, top, width,
 * height }), and `watch` the elements whose size changes when the picture is zoomed. `draw(size, marks)` shows a
 * picture `size.width` by `size.height` from `size.x`, `size.y`; the navigator hides itself while it all fits.
 */
export function createNavigator(scroller, { picture, watch = [] }) {
  const el = document.createElement("div");
  el.className = "ge-map";
  el.hidden = true;
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", "Where you are on the whole picture. Drag the box, or click, to move.");
  const svg = mark("svg", null, { preserveAspectRatio: "none" });
  const marks = mark("g", "ge-map-marks", {});
  const view = mark("rect", "ge-map-view", {});
  svg.append(marks, view);
  el.append(svg);
  let size = { x: 0, y: 0, width: 1, height: 1 };

  /** The part of the picture in the frame, in the picture's own units. */
  function inView() {
    const p = picture();
    const f = scroller.getBoundingClientRect();
    if (!p?.width || !f.width) return null;
    const k = size.width / p.width;
    const x0 = clamp((f.left - p.left) * k, 0, size.width);
    const y0 = clamp((f.top - p.top) * k, 0, size.height);
    const x1 = clamp((f.left + scroller.clientWidth - p.left) * k, 0, size.width);
    const y1 = clamp((f.top + scroller.clientHeight - p.top) * k, 0, size.height);
    return { x: size.x + x0, y: size.y + y0, width: x1 - x0, height: y1 - y0, k };
  }

  function sync() {
    const at = inView();
    // Whether it all fits is asked of the picture, not the frame's scroll: a picture easing to its size overflows on the way.
    const p = at && picture();
    el.hidden = !at || (p.width <= scroller.clientWidth + 1 && p.height <= scroller.clientHeight + 1);
    if (el.hidden) return;
    for (const side of ["x", "y", "width", "height"]) view.setAttribute(side, at[side].toFixed(1));
  }
  let queued = 0;
  const soon = () => (queued ||= requestAnimationFrame(() => ((queued = 0), sync())));
  scroller.addEventListener("scroll", soon, { passive: true });
  const resizing = new ResizeObserver(soon);
  for (const watched of [scroller, ...watch]) resizing.observe(watched);

  /** Puts the picture's point under the pointer at the middle of the frame. */
  function moveTo(e) {
    const at = inView();
    if (!at) return;
    const box = svg.getBoundingClientRect();
    const x = size.x + ((e.clientX - box.left) / box.width) * size.width;
    const y = size.y + ((e.clientY - box.top) / box.height) * size.height;
    scroller.scrollBy({ left: (x - (at.x + at.width / 2)) / at.k, top: (y - (at.y + at.height / 2)) / at.k, behavior: "instant" });
    sync();
  }
  el.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    moveTo(e);
  });
  el.addEventListener("pointermove", (e) => el.hasPointerCapture(e.pointerId) && moveTo(e));
  el.addEventListener("click", (e) => e.stopPropagation()); // a click here moves the view, and nothing else

  return {
    el,
    sync,
    draw(to, drawn) {
      size = { x: 0, y: 0, ...to };
      const shape = size.width / size.height;
      const width = Math.min(MAP.width, MAP.height * shape);
      Object.assign(el.style, { width: `${Math.round(width)}px`, height: `${Math.round(width / shape)}px` });
      svg.setAttribute("viewBox", `${size.x} ${size.y} ${size.width} ${size.height}`);
      el.style.setProperty("--map-unit", (size.width / width).toFixed(3)); // one screen pixel, in the picture's units
      marks.replaceChildren(...drawn);
      sync();
    },
    destroy() {
      resizing.disconnect();
      cancelAnimationFrame(queued);
    },
  };
}
