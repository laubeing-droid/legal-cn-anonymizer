// OffscreenCanvas adapter for the detector and recognizer.
export default function pixels(input) {
  let width = input.width,
    height = input.height,
    left = 0,
    top = 0,
    w = width,
    h = height,
    flip = false,
    raw = false;
  const chain = {
    metadata: () => ({ width, height }),
    clone: () => pixels(input),
    ensureAlpha: () => chain,
    resize(x, y) {
      w = x;
      h = y;
      return chain;
    },
    rotate(angle) {
      flip = angle === 180;
      return chain;
    },
    extract(rect) {
      ({ left, top, width, height } = rect);
      w = width;
      h = height;
      return chain;
    },
    png() {
      return chain;
    },
    raw() {
      raw = true;
      return chain;
    },
    toBuffer() {
      const c = new OffscreenCanvas(w, h),
        g = c.getContext("2d");
      g.fillStyle = "white";
      g.fillRect(0, 0, w, h);
      if (flip) {
        g.translate(w, h);
        g.rotate(Math.PI);
      }
      g.drawImage(input, left, top, width, height, 0, 0, w, h);
      return raw ? g.getImageData(0, 0, w, h).data : c;
    },
  };
  return chain;
}
