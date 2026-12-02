export type Size = { width: number; height: number };

export type PixelBounds = { x: number; y: number; width: number; height: number };

/**
 * The upload tab draws the image aspect-fitted into the frame, scaled by
 * `zoom` and shifted from the centered position by the offsets (frame pixels).
 */
export type ImageTransform = { zoom: number; offsetX: number; offsetY: number };

export type RgbaPixels = { data: ArrayLike<number>; width: number; height: number };

const ALPHA_INK_THRESHOLD = 10;
const COLOR_INK_THRESHOLD = 40;
const MIN_INK_PIXELS_PER_LINE = 3;

/**
 * Ink bounds are found on a copy no longer than this on its long side.
 */
export const INK_SAMPLE_MAX_SIDE = 1600;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)];
};

const getBorderBackground = ({ data, width, height }: RgbaPixels) => {
  const channels: [number[], number[], number[]] = [[], [], []];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (y !== 0 && y !== height - 1 && x !== 0 && x !== width - 1) {
        continue;
      }

      const i = (y * width + x) * 4;

      channels[0].push(data[i]);
      channels[1].push(data[i + 1]);
      channels[2].push(data[i + 2]);
    }
  }

  return channels.map(median);
};

const createInkTest = (pixels: RgbaPixels) => {
  const { data } = pixels;

  let hasTransparency = false;

  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) {
      hasTransparency = true;
      break;
    }
  }

  if (hasTransparency) {
    return (i: number) => data[i + 3] >= ALPHA_INK_THRESHOLD;
  }

  const [r, g, b] = getBorderBackground(pixels);

  return (i: number) =>
    Math.max(Math.abs(data[i] - r), Math.abs(data[i + 1] - g), Math.abs(data[i + 2] - b)) > COLOR_INK_THRESHOLD;
};

const findInkSpan = (counts: Uint32Array) => {
  let start = -1;
  let end = -1;

  counts.forEach((count, index) => {
    if (count >= MIN_INK_PIXELS_PER_LINE) {
      start = start === -1 ? index : start;
      end = index;
    }
  });

  return start === -1 ? null : { start, length: end - start + 1 };
};

/**
 * The box around the ink of an image, in its pixel grid. A transparent image's
 * ink is any visible pixel. An opaque image's ink is any pixel that differs
 * from the median border color, so a white or tinted paper background is not
 * ink. Rows and columns with fewer than three ink pixels are dust.
 */
export const findInkBounds = (pixels: RgbaPixels): PixelBounds | null => {
  const { width, height } = pixels;

  const isInk = createInkTest(pixels);

  const rowCounts = new Uint32Array(height);
  const columnCounts = new Uint32Array(width);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isInk((y * width + x) * 4)) {
        rowCounts[y]++;
        columnCounts[x]++;
      }
    }
  }

  const rows = findInkSpan(rowCounts);
  const columns = findInkSpan(columnCounts);

  if (!rows || !columns) {
    return null;
  }

  return { x: columns.start, y: rows.start, width: columns.length, height: rows.length };
};

/**
 * The transform that scales the ink up until it touches the frame on its
 * limiting axis, centered. `image` and `ink` only need to share a pixel grid,
 * so ink found on a downscaled copy works with the copy's size.
 */
export const getInkFillTransform = ({
  image,
  ink,
  frame,
}: {
  image: Size;
  ink: PixelBounds;
  frame: Size;
}): ImageTransform => {
  const fitScale = Math.min(frame.width / image.width, frame.height / image.height);
  const fillScale = Math.min(frame.width / ink.width, frame.height / ink.height);

  return {
    zoom: fillScale / fitScale,
    offsetX: fillScale * (image.width / 2 - (ink.x + ink.width / 2)),
    offsetY: fillScale * (image.height / 2 - (ink.y + ink.height / 2)),
  };
};

/**
 * Width over height of a field as rendered on its page. Field sizes are
 * percentages of the page, so the page size is needed to get the real shape.
 */
export const getFieldAspectRatio = (field: Size, page: Size): number | undefined => {
  const ratio = (page.width * field.width) / (page.height * field.height);

  return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined;
};
