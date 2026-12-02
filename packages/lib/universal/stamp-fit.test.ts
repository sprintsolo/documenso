import { describe, expect, it } from 'vitest';

import type { ImageTransform, PixelBounds, Size } from './stamp-fit';
import { findInkBounds, getFieldAspectRatio, getInkFillTransform } from './stamp-fit';

type Rgba = [number, number, number, number];

const TRANSPARENT: Rgba = [0, 0, 0, 0];
const WHITE: Rgba = [255, 255, 255, 255];
const RED: Rgba = [200, 30, 40, 255];

const createImage = (width: number, height: number, background: Rgba) => {
  const data = new Uint8ClampedArray(width * height * 4);

  for (let i = 0; i < data.length; i += 4) {
    data.set(background, i);
  }

  const fill = (box: PixelBounds, color: Rgba) => {
    for (let y = box.y; y < box.y + box.height; y++) {
      for (let x = box.x; x < box.x + box.width; x++) {
        data.set(color, (y * width + x) * 4);
      }
    }
  };

  return { pixels: { data, width, height }, fill };
};

describe('findInkBounds', () => {
  it('finds the visible pixels of a transparent image', () => {
    const { pixels, fill } = createImage(100, 80, TRANSPARENT);
    fill({ x: 10, y: 20, width: 30, height: 15 }, RED);

    expect(findInkBounds(pixels)).toEqual({ x: 10, y: 20, width: 30, height: 15 });
  });

  it('treats near-invisible haze around a transparent stamp as background', () => {
    const { pixels, fill } = createImage(100, 80, TRANSPARENT);
    fill({ x: 0, y: 0, width: 100, height: 80 }, [200, 30, 40, 9]);
    fill({ x: 10, y: 20, width: 30, height: 15 }, RED);

    expect(findInkBounds(pixels)).toEqual({ x: 10, y: 20, width: 30, height: 15 });
  });

  it('keeps ink that touches the edge of a tightly cropped transparent stamp', () => {
    const { pixels, fill } = createImage(50, 50, TRANSPARENT);
    fill({ x: 0, y: 0, width: 50, height: 4 }, RED);
    fill({ x: 0, y: 46, width: 50, height: 4 }, RED);

    expect(findInkBounds(pixels)).toEqual({ x: 0, y: 0, width: 50, height: 50 });
  });

  it('separates ink from a white paper background with compression noise', () => {
    const { pixels, fill } = createImage(120, 90, WHITE);

    for (let i = 0; i < pixels.data.length; i += 4) {
      const noise = (i / 4) % 7 === 0 ? -35 : 0;
      pixels.data[i] += noise;
      pixels.data[i + 1] += noise;
    }

    fill({ x: 40, y: 30, width: 50, height: 40 }, RED);

    expect(findInkBounds(pixels)).toEqual({ x: 40, y: 30, width: 50, height: 40 });
  });

  it('uses the border color as the background of a tinted scan', () => {
    const { pixels, fill } = createImage(60, 60, [235, 225, 200, 255]);
    fill({ x: 5, y: 10, width: 20, height: 30 }, RED);

    expect(findInkBounds(pixels)).toEqual({ x: 5, y: 10, width: 20, height: 30 });
  });

  it('ignores dust that covers fewer than three pixels of a row or column', () => {
    const { pixels, fill } = createImage(100, 100, WHITE);
    fill({ x: 30, y: 30, width: 40, height: 40 }, RED);
    fill({ x: 2, y: 95, width: 2, height: 2 }, [0, 0, 0, 255]);

    expect(findInkBounds(pixels)).toEqual({ x: 30, y: 30, width: 40, height: 40 });
  });

  it('returns null for an image with no ink', () => {
    expect(findInkBounds(createImage(40, 40, TRANSPARENT).pixels)).toBeNull();
    expect(findInkBounds(createImage(40, 40, WHITE).pixels)).toBeNull();
  });
});

/**
 * Where the upload tab draws the ink for a transform: the image is fitted into
 * the frame, scaled by zoom, centered, then shifted by the offsets.
 */
const getDrawnInk = (image: Size, ink: PixelBounds, frame: Size, { zoom, offsetX, offsetY }: ImageTransform) => {
  const scale = Math.min(frame.width / image.width, frame.height / image.height) * zoom;

  const imageX = (frame.width - image.width * scale) / 2 + offsetX;
  const imageY = (frame.height - image.height * scale) / 2 + offsetY;

  const left = imageX + ink.x * scale;
  const top = imageY + ink.y * scale;
  const right = left + ink.width * scale;
  const bottom = top + ink.height * scale;

  return { left, top, right, bottom };
};

describe('getInkFillTransform', () => {
  it('fills a square frame with an off-center square stamp', () => {
    const image = { width: 1000, height: 800 };
    const ink = { x: 100, y: 450, width: 300, height: 300 };
    const frame = { width: 400, height: 400 };

    const drawn = getDrawnInk(image, ink, frame, getInkFillTransform({ image, ink, frame }));

    expect(drawn.left).toBeCloseTo(0);
    expect(drawn.top).toBeCloseTo(0);
    expect(drawn.right).toBeCloseTo(400);
    expect(drawn.bottom).toBeCloseTo(400);
  });

  it('fills the width of a frame with a stamp wider than the frame, centered vertically', () => {
    const image = { width: 500, height: 500 };
    const ink = { x: 50, y: 200, width: 400, height: 100 };
    const frame = { width: 600, height: 300 };

    const drawn = getDrawnInk(image, ink, frame, getInkFillTransform({ image, ink, frame }));

    expect(drawn.left).toBeCloseTo(0);
    expect(drawn.right).toBeCloseTo(600);
    expect(drawn.top).toBeCloseTo(75);
    expect(drawn.bottom).toBeCloseTo(225);
  });

  it('fills the height of a wide frame with a tall stamp, centered horizontally', () => {
    const image = { width: 300, height: 900 };
    const ink = { x: 0, y: 0, width: 300, height: 600 };
    const frame = { width: 900, height: 300 };

    const drawn = getDrawnInk(image, ink, frame, getInkFillTransform({ image, ink, frame }));

    expect(drawn.top).toBeCloseTo(0);
    expect(drawn.bottom).toBeCloseTo(300);
    expect(drawn.left).toBeCloseTo(375);
    expect(drawn.right).toBeCloseTo(525);
  });

  it('gives the same transform for ink found on a downscaled copy', () => {
    const frame = { width: 700, height: 300 };

    const full = getInkFillTransform({
      image: { width: 3200, height: 2400 },
      ink: { x: 400, y: 600, width: 1600, height: 800 },
      frame,
    });

    const sample = getInkFillTransform({
      image: { width: 1600, height: 1200 },
      ink: { x: 200, y: 300, width: 800, height: 400 },
      frame,
    });

    expect(sample.zoom).toBeCloseTo(full.zoom);
    expect(sample.offsetX).toBeCloseTo(full.offsetX);
    expect(sample.offsetY).toBeCloseTo(full.offsetY);
  });
});

describe('getFieldAspectRatio', () => {
  const LETTER = { width: 612, height: 792 };

  it('accounts for the page shape, since field sizes are page percentages', () => {
    expect(getFieldAspectRatio({ width: 20, height: 20 }, LETTER)).toBeCloseTo(612 / 792);
    expect(getFieldAspectRatio({ width: 20, height: (20 * 612) / 792 }, LETTER)).toBeCloseTo(1);
    expect(getFieldAspectRatio({ width: 30, height: (10 * 612) / 792 }, LETTER)).toBeCloseTo(3);
  });

  it('is undefined when the field or page has no area', () => {
    expect(getFieldAspectRatio({ width: 20, height: 0 }, LETTER)).toBeUndefined();
    expect(getFieldAspectRatio({ width: 0, height: 20 }, LETTER)).toBeUndefined();
    expect(getFieldAspectRatio({ width: 20, height: 20 }, { width: 612, height: Number.NaN })).toBeUndefined();
  });
});
