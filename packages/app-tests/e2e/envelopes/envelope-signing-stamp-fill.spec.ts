import fs from 'node:fs';

import { getEnvelopeItemPdfUrl } from '@documenso/lib/utils/envelope-download';
import { prisma } from '@documenso/prisma';
import { DocumentStatus, type Field, FieldType } from '@documenso/prisma/client';
import { seedPendingDocumentWithFullFields } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import { createCanvas } from '@napi-rs/canvas';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { PNG } from 'pngjs';

test.describe.configure({ mode: 'parallel', timeout: 90_000 });

/**
 * The seeded document is A4 (596 x 842 pt). Field sizes are page percentages,
 * so a field's height percentage is scaled by the page shape to get its ratio.
 */
const A4_ASPECT = 596 / 842;

const SQUARE_FIELD = { positionX: 10, positionY: 40, width: 20, height: 20 * A4_ASPECT };
const WIDE_FIELD = { positionX: 45, positionY: 70, width: 36, height: (36 * A4_ASPECT) / 3 };

/**
 * A limiting-axis margin of the stored stamp may be at most this fraction of
 * its side (anti-aliased edges and pixel rounding).
 */
const EDGE_TOLERANCE = 0.02;

type Box = { x: number; y: number; width: number; height: number };

type StampFixture = {
  name: string;
  mimeType: 'image/png' | 'image/jpeg';
  buffer: Buffer;
  isInk: (r: number, g: number, b: number, a: number) => boolean;
};

const STAMP_RED = '#c8202a';

/**
 * Draws a seal whose ink spans exactly `box`: a ring with two bars inside.
 */
const createStamp = ({
  name,
  canvasSize,
  box,
  shape,
  background,
}: {
  name: string;
  canvasSize: { width: number; height: number };
  box: Box;
  shape: 'circle' | 'rect';
  background: 'transparent' | 'white';
}): StampFixture => {
  const canvas = createCanvas(canvasSize.width, canvasSize.height);
  const ctx = canvas.getContext('2d');

  if (background === 'white') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);
  }

  const lineWidth = 18;
  const inset = lineWidth / 2;

  ctx.strokeStyle = STAMP_RED;
  ctx.fillStyle = STAMP_RED;
  ctx.lineWidth = lineWidth;

  ctx.beginPath();

  if (shape === 'circle') {
    ctx.ellipse(
      box.x + box.width / 2,
      box.y + box.height / 2,
      box.width / 2 - inset,
      box.height / 2 - inset,
      0,
      0,
      Math.PI * 2,
    );
  } else {
    ctx.rect(box.x + inset, box.y + inset, box.width - lineWidth, box.height - lineWidth);
  }

  ctx.stroke();

  ctx.fillRect(box.x + box.width * 0.3, box.y + box.height * 0.25, box.width * 0.12, box.height * 0.5);
  ctx.fillRect(box.x + box.width * 0.58, box.y + box.height * 0.25, box.width * 0.12, box.height * 0.5);

  if (background === 'white') {
    return {
      name,
      mimeType: 'image/jpeg',
      buffer: canvas.toBuffer('image/jpeg', 90),
      isInk: (r, g, _b, a) => a >= 128 && r - g > 80,
    };
  }

  return {
    name,
    mimeType: 'image/png',
    buffer: canvas.toBuffer('image/png'),
    isInk: (_r, _g, _b, a) => a >= 128,
  };
};

const SQUARE_PNG = createStamp({
  name: 'stamp-square.png',
  canvasSize: { width: 640, height: 560 },
  box: { x: 180, y: 60, width: 380, height: 380 },
  shape: 'circle',
  background: 'transparent',
});

const WIDE_PNG = createStamp({
  name: 'stamp-wide.png',
  canvasSize: { width: 900, height: 700 },
  box: { x: 100, y: 300, width: 700, height: 200 },
  shape: 'rect',
  background: 'transparent',
});

const SQUARE_WHITE_JPEG = createStamp({
  name: 'stamp-square-white.jpg',
  canvasSize: { width: 800, height: 800 },
  box: { x: 150, y: 250, width: 420, height: 420 },
  shape: 'rect',
  background: 'white',
});

const seedStampRecipient = async () => {
  const { user, team } = await seedUser();

  const { recipients } = await seedPendingDocumentWithFullFields({
    owner: user,
    recipients: ['stamp-fill@test.documenso.com'],
    fields: [FieldType.SIGNATURE, FieldType.SIGNATURE],
    updateDocumentOptions: { internalVersion: 2 },
    teamId: team.id,
  });

  const recipient = recipients[0];

  const [squareField, wideField] = await Promise.all(
    recipient.fields.map(async (field, index) =>
      prisma.field.update({
        where: { id: field.id },
        data: index === 0 ? SQUARE_FIELD : WIDE_FIELD,
      }),
    ),
  );

  return { recipient, squareField, wideField };
};

const signingCanvas = (page: Page) => page.locator('.konva-container canvas').first();

const clickField = async (page: Page, field: Field) => {
  const canvas = signingCanvas(page);
  await expect(canvas).toBeVisible();

  const box = await canvas.boundingBox();

  if (!box) {
    throw new Error('Signing canvas has no bounding box');
  }

  await canvas.click({
    position: {
      x: (box.width * (Number(field.positionX) + Number(field.width) / 2)) / 100,
      y: (box.height * (Number(field.positionY) + Number(field.height) / 2)) / 100,
    },
  });
};

/**
 * The field's width over height as displayed, measured from the page canvas.
 */
const getDisplayedFieldRatio = async (page: Page, field: Field) => {
  const box = await signingCanvas(page).boundingBox();

  if (!box) {
    throw new Error('Signing canvas has no bounding box');
  }

  return (box.width * Number(field.width)) / (box.height * Number(field.height));
};

const openSigningPage = async (page: Page, token: string, route: '/sign' | '/embed/sign' = '/sign') => {
  await page.goto(`${route}/${token}`);
  await expect(signingCanvas(page)).toBeVisible();
};

const signatureDialog = (page: Page) => page.getByRole('dialog').filter({ hasText: 'Sign Signature Field' });

const uploadStamp = async (dialog: Locator, stamp: StampFixture) => {
  await dialog.getByRole('tab', { name: 'Upload' }).click();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: stamp.name,
    mimeType: stamp.mimeType,
    buffer: stamp.buffer,
  });
};

const getStoredSignature = async (fieldId: number) => {
  let value = '';

  await expect(async () => {
    const signature = await prisma.signature.findFirst({ where: { fieldId } });

    expect(signature?.signatureImageAsBase64).toBeTruthy();

    value = signature?.signatureImageAsBase64 ?? '';
  }).toPass({ timeout: 10_000 });

  return value;
};

/**
 * Margins between the ink and each edge of a stored signature, as fractions of
 * the image side.
 */
const measureStoredStamp = (dataUrl: string, stamp: StampFixture) => {
  const png = PNG.sync.read(Buffer.from(dataUrl.replace('data:image/png;base64,', ''), 'base64'));

  let minX = png.width;
  let minY = png.height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;

      if (stamp.isInk(png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3])) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }

  expect(maxX, 'stored signature has ink').toBeGreaterThanOrEqual(0);

  return {
    ratio: png.width / png.height,
    left: minX / png.width,
    right: (png.width - 1 - maxX) / png.width,
    top: minY / png.height,
    bottom: (png.height - 1 - maxY) / png.height,
  };
};

const expectWithin = (value: number, expected: number, tolerance: number, label: string) => {
  expect(Math.abs(value - expected), `${label}: ${value} vs ${expected}`).toBeLessThanOrEqual(tolerance);
};

const completeAndSavePdf = async (page: Page, token: string, envelopeId: string, outputName: string) => {
  await page.getByRole('button', { name: 'Complete' }).click();
  await expect(page.getByRole('heading', { name: 'Are you sure?' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign' }).click();
  await page.waitForURL(`/sign/${token}/complete`);

  await expect(async () => {
    const { status } = await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } });
    expect(status).toBe(DocumentStatus.COMPLETED);
  }).toPass({ timeout: 30_000 });

  const envelopeItem = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId } });

  const response = await fetch(getEnvelopeItemPdfUrl({ type: 'download', envelopeItem, token, version: 'signed' }));

  expect(response.ok).toBeTruthy();

  fs.writeFileSync(test.info().outputPath(outputName), Buffer.from(await response.arrayBuffer()));
};

const STAMP_CASES = [
  { stamp: SQUARE_PNG, clicked: 'square', other: 'wide' },
  { stamp: WIDE_PNG, clicked: 'wide', other: 'square' },
  { stamp: SQUARE_WHITE_JPEG, clicked: 'square', other: 'wide' },
] as const;

for (const { stamp, clicked, other } of STAMP_CASES) {
  test(`[STAMP_FILL]: ${stamp.name} uploaded in the ${clicked} field fills it, then fills the ${other} field without a dialog`, async ({
    page,
  }) => {
    const { recipient, ...fields } = await seedStampRecipient();
    const clickedField = clicked === 'square' ? fields.squareField : fields.wideField;
    const otherField = other === 'square' ? fields.squareField : fields.wideField;

    await openSigningPage(page, recipient.token);

    const fieldRatio = await getDisplayedFieldRatio(page, clickedField);
    expectWithin(fieldRatio, clicked === 'square' ? 1 : 3, 0.02, 'seeded field ratio');

    await clickField(page, clickedField);

    const dialog = signatureDialog(page);
    await expect(dialog).toBeVisible();

    await uploadStamp(dialog, stamp);

    const signButton = dialog.getByRole('button', { name: 'Sign', exact: true });
    await expect(signButton).toBeEnabled();

    await dialog.screenshot({ path: test.info().outputPath(`upload-preview-${stamp.name}.png`) });

    await signButton.click();
    await expect(dialog).toHaveCount(0);

    const stored = await getStoredSignature(clickedField.id);
    const margins = measureStoredStamp(stored, stamp);

    expectWithin(margins.ratio, fieldRatio, fieldRatio * 0.01, 'stored signature ratio');

    // The fixture's ink is wider than 3:1, so in the wide field only the width
    // touches the frame and the height is centered. Elsewhere the ink and the
    // frame share a shape, so the ink touches all four edges.
    expect(margins.left).toBeLessThanOrEqual(EDGE_TOLERANCE);
    expect(margins.right).toBeLessThanOrEqual(EDGE_TOLERANCE);

    if (clicked === 'wide') {
      expectWithin(margins.top, margins.bottom, EDGE_TOLERANCE, 'vertical centering');
    } else {
      expect(margins.top).toBeLessThanOrEqual(EDGE_TOLERANCE);
      expect(margins.bottom).toBeLessThanOrEqual(EDGE_TOLERANCE);
    }

    await clickField(page, otherField);

    await expect(getStoredSignature(otherField.id)).resolves.toBe(stored);
    await expect(signatureDialog(page)).toHaveCount(0);

    await page.waitForTimeout(500);
    await signingCanvas(page).screenshot({ path: test.info().outputPath(`signing-${stamp.name}.png`) });

    await completeAndSavePdf(page, recipient.token, clickedField.envelopeId, `completed-${stamp.name}.pdf`);
  });
}

test('[STAMP_FILL]: sidebar upload frame takes the shape of the first signature field', async ({ page }) => {
  const { recipient, squareField, wideField } = await seedStampRecipient();

  await openSigningPage(page, recipient.token);

  const squareRatio = await getDisplayedFieldRatio(page, squareField);

  await page.getByTestId('signature-pad-dialog-button').click();

  const dialog = page.getByRole('dialog');
  await uploadStamp(dialog, SQUARE_PNG);
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeEnabled();

  const [canvasWidth, canvasHeight] = await dialog
    .getByTestId('signature-pad-upload')
    .evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height]);

  expectWithin(canvasWidth / canvasHeight, squareRatio, squareRatio * 0.01, 'sidebar frame ratio');

  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog).toHaveCount(0);

  await clickField(page, wideField);

  const margins = measureStoredStamp(await getStoredSignature(wideField.id), SQUARE_PNG);
  expectWithin(margins.ratio, squareRatio, squareRatio * 0.01, 'auto-inserted signature ratio');
});

/**
 * The visible-ink box of a canvas in the dialog, as a width over height ratio
 * and margins that are fractions of the canvas side.
 */
const measureCanvasInk = async (canvas: Locator) =>
  canvas.evaluate((element: HTMLCanvasElement) => {
    const { width, height } = element;
    const { data } = element.getContext('2d')!.getImageData(0, 0, width, height);

    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] >= 128) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
    }

    return {
      inkRatio: (maxX - minX + 1) / (maxY - minY + 1),
      left: minX / width,
      right: (width - 1 - maxX) / width,
      top: minY / height,
      bottom: (height - 1 - maxY) / height,
    };
  });

test('[STAMP_FILL]: reopening a signed stamp shows it undistorted in both tabs', async ({ page }) => {
  const { recipient, squareField } = await seedStampRecipient();

  await openSigningPage(page, recipient.token);
  await clickField(page, squareField);

  const dialog = signatureDialog(page);
  await uploadStamp(dialog, SQUARE_PNG);
  await dialog.getByRole('button', { name: 'Sign', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await getStoredSignature(squareField.id);

  await clickField(page, squareField);
  await expect(dialog).toBeVisible();

  // A stored image opens on the draw tab, which must not squash the stamp into
  // the wider pad.
  await expect(dialog.getByRole('tab', { name: 'Draw' })).toHaveAttribute('aria-selected', 'true');
  await expect(async () => {
    const drawn = await measureCanvasInk(dialog.getByTestId('signature-pad-draw'));
    expectWithin(drawn.inkRatio, 1, 0.03, 'draw tab ink ratio');
  }).toPass({ timeout: 5_000 });

  await dialog.getByRole('tab', { name: 'Upload' }).click();
  await expect(async () => {
    const uploaded = await measureCanvasInk(dialog.getByTestId('signature-pad-upload'));
    expectWithin(uploaded.inkRatio, 1, 0.03, 'upload tab ink ratio');
    expect(Math.max(uploaded.left, uploaded.right, uploaded.top, uploaded.bottom)).toBeLessThanOrEqual(EDGE_TOLERANCE);
  }).toPass({ timeout: 5_000 });

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});

// Clara opens signing through the embed route, which renders the same v2 view.
test('[STAMP_FILL]: embedded signing fits an uploaded stamp to the clicked field and the sidebar frame', async ({
  page,
}) => {
  const { recipient, squareField, wideField } = await seedStampRecipient();

  await openSigningPage(page, recipient.token, '/embed/sign');

  const squareRatio = await getDisplayedFieldRatio(page, squareField);

  await page.getByTestId('signature-pad-dialog-button').click();

  const sidebarDialog = page.getByRole('dialog');
  await uploadStamp(sidebarDialog, SQUARE_PNG);

  const [canvasWidth, canvasHeight] = await sidebarDialog
    .getByTestId('signature-pad-upload')
    .evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height]);

  expectWithin(canvasWidth / canvasHeight, squareRatio, squareRatio * 0.01, 'embedded sidebar frame ratio');

  await sidebarDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(sidebarDialog).toHaveCount(0);

  await clickField(page, squareField);

  const dialog = signatureDialog(page);
  await expect(dialog).toBeVisible();
  await uploadStamp(dialog, SQUARE_PNG);
  await dialog.getByRole('button', { name: 'Sign', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const stored = await getStoredSignature(squareField.id);
  const margins = measureStoredStamp(stored, SQUARE_PNG);

  expectWithin(margins.ratio, squareRatio, squareRatio * 0.01, 'embedded stored signature ratio');
  expect(Math.max(margins.left, margins.right, margins.top, margins.bottom)).toBeLessThanOrEqual(EDGE_TOLERANCE);

  await clickField(page, wideField);

  await expect(getStoredSignature(wideField.id)).resolves.toBe(stored);
  await expect(signatureDialog(page)).toHaveCount(0);
});
