// A pinch on a picture zooms the picture, not the page: two fingers, Safari's gestures (an iPad's pinch, and a Mac
// trackpad's), and the wheel with ctrl held (how Chrome and Firefox send a trackpad's pinch, and ctrl and a mouse's
// wheel). One finger still scrolls, as the browser does it.
//
// `camera` is the picture's: `live()` whether it's still on show, `scale()` its zoom, `at(x, y)` where a point on
// the screen falls on the picture, `zoom(scale, x, y, at)` zooms keeping the picture's point `at` under the screen's
// (x, y), and `moving(on)` says while a pinch moves it, so it can stop easing after the fingers.

const mid = (t) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
const apart = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;

export function wirePinch(el, camera) {
  let pinch = null;
  const begin = (x, y, extra) => {
    camera.moving(true);
    pinch = { scale: camera.scale(), at: camera.at(x, y), ...extra };
  };
  const done = () => {
    pinch = null;
    camera.moving(false);
  };

  el.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 2 || !camera.live()) return;
    const m = mid(e.touches);
    begin(m.x, m.y, { apart: apart(e.touches), touch: true });
  }, { passive: true });
  el.addEventListener("touchmove", (e) => {
    if (!pinch?.touch || e.touches.length !== 2) return;
    if (e.cancelable) e.preventDefault(); // or the browser scrolls as well
    const m = mid(e.touches);
    camera.zoom(pinch.scale * (apart(e.touches) / pinch.apart), m.x, m.y, pinch.at);
  }, { passive: false });
  for (const type of ["touchend", "touchcancel"]) el.addEventListener(type, (e) => pinch?.touch && e.touches.length < 2 && done());

  // Safari's own pinch would zoom the whole page. On an iPad the touches above do the zooming.
  el.addEventListener("gesturestart", (e) => {
    e.preventDefault();
    if (!pinch && camera.live()) begin(e.clientX, e.clientY, { touch: false });
  }, { passive: false });
  el.addEventListener("gesturechange", (e) => {
    e.preventDefault();
    if (pinch && !pinch.touch) camera.zoom(pinch.scale * e.scale, e.clientX, e.clientY, pinch.at);
  }, { passive: false });
  el.addEventListener("gestureend", () => pinch && !pinch.touch && done());

  let wheelDone = 0;
  el.addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !camera.live()) return;
    e.preventDefault();
    camera.moving(true);
    camera.zoom(camera.scale() * Math.exp(-e.deltaY / 200), e.clientX, e.clientY, camera.at(e.clientX, e.clientY));
    clearTimeout(wheelDone);
    wheelDone = setTimeout(() => camera.moving(false), 150);
  }, { passive: false });
}
