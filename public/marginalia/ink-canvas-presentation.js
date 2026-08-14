const inkCanvasPresentations = new WeakMap();

export function inkStrokesPresentationRevision(strokes) {
  const list = Array.isArray(strokes) ? strokes : [];
  let hash = 2166136261;
  let pointCount = 0;
  for (const stroke of list) {
    const points = Array.isArray(stroke?.points) ? stroke.points : [];
    pointCount += points.length;
    hash = hashPresentationValue(hash, stroke?.color || '');
    hash = hashPresentationValue(hash, Number(stroke?.width) || 0);
    hash = hashPresentationValue(hash, stroke?.pressureEnabled === true ? 1 : 0);
    hash = hashPresentationPoint(hash, points[0]);
    if (points.length > 2) hash = hashPresentationPoint(hash, points[Math.floor(points.length / 2)]);
    if (points.length > 1) hash = hashPresentationPoint(hash, points.at(-1));
    hash = hashPresentationValue(hash, points.length);
  }
  return `${list.length}:${pointCount}:${hash >>> 0}`;
}

export function presentInkCanvasBitmap(canvas, options = {}) {
  if (!canvas?.style) return false;
  const hasContent = options.hasContent !== false;
  if (!hasContent) {
    clearInkCanvasPresentation(canvas);
    clearInkCanvasPixels(canvas);
    return true;
  }

  const bounds = canvas.getBoundingClientRect?.() || {};
  const width = presentationDimension(options.width, bounds.width || canvas.clientWidth || canvas.width);
  const height = presentationDimension(options.height, bounds.height || canvas.clientHeight || canvas.height);
  const revision = String(options.revision ?? '');
  const key = `${revision}:${width}x${height}`;
  const previous = inkCanvasPresentations.get(canvas);
  if (previous?.key === key && previous.backgroundImage) {
    applyInkCanvasPresentation(canvas, previous.backgroundImage);
    clearInkCanvasPixels(canvas);
    return true;
  }

  try {
    const snapshot = previous?.snapshot || canvas.ownerDocument?.createElement?.('canvas');
    if (!snapshot?.getContext || typeof snapshot.toDataURL !== 'function') {
      clearInkCanvasPresentation(canvas);
      return false;
    }
    if (snapshot.width !== width) snapshot.width = width;
    if (snapshot.height !== height) snapshot.height = height;
    const context = snapshot.getContext('2d');
    if (!context) {
      clearInkCanvasPresentation(canvas);
      return false;
    }
    context.setTransform?.(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, width, height);
    const url = snapshot.toDataURL('image/png');
    if (!url) {
      clearInkCanvasPresentation(canvas);
      return false;
    }
    const backgroundImage = `url("${url}")`;
    inkCanvasPresentations.set(canvas, { key, backgroundImage, snapshot });
    applyInkCanvasPresentation(canvas, backgroundImage);
    clearInkCanvasPixels(canvas);
    return true;
  } catch {
    clearInkCanvasPresentation(canvas);
    return false;
  }
}

export function clearInkCanvasPresentation(canvas) {
  if (!canvas?.style) return;
  inkCanvasPresentations.delete(canvas);
  canvas.style.backgroundImage = 'none';
}

function applyInkCanvasPresentation(canvas, backgroundImage) {
  canvas.style.backgroundImage = backgroundImage;
  canvas.style.backgroundPosition = 'center';
  canvas.style.backgroundRepeat = 'no-repeat';
  canvas.style.backgroundSize = '100% 100%';
}

function clearInkCanvasPixels(canvas) {
  const context = canvas?.getContext?.('2d');
  if (!context) return;
  context.save?.();
  context.setTransform?.(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.restore?.();
}

function presentationDimension(preferred, fallback) {
  const value = Number(preferred);
  if (Number.isFinite(value) && value > 0) return Math.max(1, Math.round(value));
  const fallbackValue = Number(fallback);
  return Number.isFinite(fallbackValue) && fallbackValue > 0 ? Math.max(1, Math.round(fallbackValue)) : 1;
}

function hashPresentationPoint(hash, point) {
  if (!point) return hashPresentationValue(hash, '');
  const x = Number.isFinite(point?.x) ? point.x : point?.[0];
  const y = Number.isFinite(point?.y) ? point.y : point?.[1];
  const pressure = Number.isFinite(point?.pressure) ? point.pressure : point?.[2];
  hash = hashPresentationValue(hash, roundedPresentationNumber(x));
  hash = hashPresentationValue(hash, roundedPresentationNumber(y));
  return hashPresentationValue(hash, roundedPresentationNumber(pressure));
}

function roundedPresentationNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 1000) / 1000 : '';
}

function hashPresentationValue(hash, value) {
  const text = `${value}|`;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash;
}
