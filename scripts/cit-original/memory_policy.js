// Studio keeps the source bytes in JS and PDFium, and export needs additional
// full-size buffers. Apply limits before reading a File or allocating pixels.
export const LARGE_PDF_BYTES = 24 * 1024 * 1024;

export function studioFileLimit(deviceMemory, mobile) {
  const mib = deviceMemory > 0 && deviceMemory <= 2 ? 48 : mobile ? 64 : 96;
  return mib * 1024 * 1024;
}

export function checkStudioFile(file) {
  const limit = studioFileLimit(navigator.deviceMemory, matchMedia('(pointer: coarse)').matches);
  if (file.size > limit) {
    throw new Error(
      'Tệp vượt giới hạn chỉnh sửa an toàn ' + limit / (1024 * 1024) +
      ' MiB trên thiết bị này. Hãy tách PDF theo khoảng trang rồi mở lại phần cần sửa.'
    );
  }
}

export function limitedRasterScale(width, height, scale, maxPixels, maxSide = 4096) {
  if (![width, height, scale].every(value => Number.isFinite(value) && value > 0))
    throw new Error('Kích thước trang PDF không hợp lệ.');
  // Round dimensions down in the caller so the allocated bitmap stays in budget.
  return Math.min(scale, maxSide / width, maxSide / height, Math.sqrt(maxPixels / width / height));
}
