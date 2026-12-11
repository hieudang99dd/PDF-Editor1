// Compare styled text as streams. Segmentation into runs is not a change.
// Keep memory constant: PDF paragraphs may contain hundreds of thousands of glyphs.
function runsDiffer(a, b) {
  runsDiffer.why = null;
  const level = v => v === 2 ? 2 : v ? 1 : 0;
  const sameStyle = (x, y) =>
    x.family === y.family && Math.abs(x.size - y.size) <= 0.001 &&
    (x.rgba >>> 0) === (y.rgba >>> 0) &&
    level(x.bold) === level(y.bold) && level(x.italic) === level(y.italic) &&
    !!x.underline === !!y.underline && !!x.strike === !!y.strike &&
    (x.script | 0) === (y.script | 0) &&
    (x.renderMode | 0) === (y.renderMode | 0) &&
    ((x.strokeRgba || 0) >>> 0) === ((y.strokeRgba || 0) >>> 0) &&
    Math.abs((x.strokeWidth ?? 1) - (y.strokeWidth ?? 1)) <= 0.05 &&
    Math.abs((x.hScale ?? 1) - (y.hScale ?? 1)) <= 0.005 &&
    Math.abs((x.rise ?? 0) - (y.rise ?? 0)) <= 0.05 &&
    !!x.atomic === !!y.atomic;
  let i = 0, j = 0, ai = 0, bj = 0;
  while (true) {
    while (i < a.length && ai >= (a[i].text || '').length) { i++; ai = 0; }
    while (j < b.length && bj >= (b[j].text || '').length) { j++; bj = 0; }
    if (i === a.length || j === b.length) {
      const changed = i !== a.length || j !== b.length;
      if (changed) runsDiffer.why = 'text length changed';
      return changed;
    }
    const x = a[i], y = b[j];
    if (!sameStyle(x, y)) {
      runsDiffer.why = 'run style changed';
      return true;
    }
    const length = Math.min(x.text.length - ai, y.text.length - bj);
    for (let k = 0; k < length; k++) {
      if (x.text.charCodeAt(ai + k) !== y.text.charCodeAt(bj + k)) {
        runsDiffer.why = 'text changed';
        return true;
      }
    }
    ai += length;
    bj += length;
  }
}
