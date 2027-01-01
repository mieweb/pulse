import { beforeEach, expect, it, jest } from '@jest/globals';

import {
  arrowPoints,
  contrastingInk,
  extendMark,
  labelPlacement,
  photoPoint,
  type PhotoMark,
} from './photo-markup-model';
import { renderMarkedPhoto } from './photo-markup-render';

const mockDelete = jest.fn();
const mockWrite = jest.fn();
const mockPhoto = { width: () => 1080, height: () => 1920, dispose: jest.fn() };
const mockJpeg = { encodeToBytes: jest.fn(() => new Uint8Array([1, 2, 3])), dispose: jest.fn() };
const mockCanvas = {
  drawImage: jest.fn(),
  scale: jest.fn(),
  save: jest.fn(),
  restore: jest.fn(),
  translate: jest.fn(),
};
const mockSurface = {
  getCanvas: () => mockCanvas,
  makeImageSnapshot: () => mockJpeg,
  dispose: jest.fn(),
};
const mockMake = jest.fn((_width: number, _height: number) => mockSurface);
const mockParagraph = {
  layout: jest.fn(),
  getLongestLine: () => 300,
  getHeight: () => 75,
  paint: jest.fn(),
  dispose: jest.fn(),
};
const mockMakeParagraph = jest.fn((_style: unknown) => ({
  addText: () => ({ build: () => mockParagraph }),
}));
jest.mock('@shopify/react-native-skia', () => ({
  ImageFormat: { JPEG: 'jpeg' },
  FontWeight: { Bold: 'bold' },
  TextAlign: { Center: 'center' },
  Skia: {
    Data: { fromURI: async () => ({ dispose: jest.fn() }) },
    Image: { MakeImageFromEncoded: () => mockPhoto },
    Surface: { Make: (width: number, height: number) => mockMake(width, height) },
    Color: (value: string) => value,
    ParagraphBuilder: { Make: (style: unknown) => mockMakeParagraph(style) },
  },
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'uuid' }));
jest.mock('expo-file-system', () => ({
  File: class {
    uri: string;
    constructor(dir: string, name: string) {
      this.uri = dir + '/' + name;
    }
    create() {}
    write = mockWrite;
  },
}));
jest.mock('@/utils/storage-root', () => ({ cacheDir: () => 'file:///namespace/cache' }));
jest.mock('@/utils/file-store', () => ({ deleteQuietly: (uri: string) => mockDelete(uri) }));

const at = { x: 0.5, y: 0.5 };
const text: PhotoMark = { tool: 'text', color: '#FFFFFF', text: 'Étage 3', at };
const source = 'file:///untouched.jpg';
const output = 'file:///namespace/cache/markup-uuid.jpg';
beforeEach(() => {
  jest.clearAllMocks();
});

it('keeps every stroke point, but only the anchor and current tip of a shape', () => {
  const start = photoPoint(-0.1, 0);
  const end = photoPoint(0.75, 1.1);
  expect(start).toEqual({ x: 0, y: 0 });
  expect(end).toEqual({ x: 0.75, y: 1 });
  for (const tool of ['pen', 'highlighter', 'circle', 'arrow'] as const) {
    const points = extendMark([start, at], tool, end);
    expect(points).toEqual(
      tool === 'pen' || tool === 'highlighter' ? [start, at, end] : [start, end],
    );
    expect(extendMark(points, tool, end)).toBe(points);
  }
});

it('puts a tapped arrow tip exactly on target, even at a corner of a portrait image', () => {
  const corner = { x: 1, y: 0 };
  const arrow = arrowPoints(corner, corner, 300, 480);
  expect(arrow.tip).toEqual({ x: 300, y: 0 });
  for (const point of [arrow.left, arrow.right, arrow.tail]) {
    expect(point.x).toBeLessThan(300);
    expect(point.y).toBeGreaterThan(0);
  }
  expect(arrowPoints(at, corner, 300, 480).tail).toEqual({ x: 150, y: 240 });
});

it('fits long labels inside the photo and uses opposite shadows on light and dark text', () => {
  expect(contrastingInk('#FFD600')).toBe('#000000');
  expect(contrastingInk('#000000')).toBe('#ffffff');
  expect(labelPlacement(at, 1000, 1400, 200, 70)).toEqual({ x: 500, y: 700, scale: 1 });
  const fitted = labelPlacement({ x: 1, y: 0 }, 1000, 1400, 900, 1200);
  expect(fitted.scale).toBeLessThan(1);
  expect(fitted.y - (1200 * fitted.scale) / 2).toBeCloseTo(25);
  expect(fitted.x + (900 * fitted.scale) / 2).toBeCloseTo(975);
});

it('bakes the upright photo and text shadow into a separate cache JPEG at the decoded size', async () => {
  await expect(renderMarkedPhoto(source, [text])).resolves.toBe(output);
  expect(mockMake).toHaveBeenCalledWith(1080, 1920);
  expect(mockCanvas.drawImage).toHaveBeenCalledWith(mockPhoto, 0, 0);
  expect(mockMakeParagraph).toHaveBeenCalledWith(
    expect.objectContaining({
      textStyle: expect.objectContaining({
        color: '#FFFFFF',
        shadows: expect.arrayContaining([expect.objectContaining({ color: '#000000' })]),
      }),
    }),
  );
  expect(mockParagraph.paint).toHaveBeenCalledTimes(1);
  expect(mockJpeg.encodeToBytes).toHaveBeenCalledWith('jpeg', 95);
  expect(mockWrite).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
  expect(mockDelete).not.toHaveBeenCalled();
});

it('removes only the partial copy and releases native resources when the cache is full', async () => {
  mockWrite.mockImplementationOnce(() => {
    throw new Error('Disk full');
  });
  await expect(renderMarkedPhoto(source, [text])).rejects.toThrow('Disk full');
  expect(mockDelete.mock.calls).toEqual([[output]]);
  for (const item of [mockJpeg, mockPhoto, mockParagraph, mockSurface])
    expect(item.dispose).toHaveBeenCalledTimes(1);
});

it('releases the original when surface allocation fails before any file is written', async () => {
  mockMake.mockImplementationOnce(() => {
    throw new Error('Out of memory');
  });
  await expect(renderMarkedPhoto(source, [text])).rejects.toThrow('Out of memory');
  expect(mockPhoto.dispose).toHaveBeenCalledTimes(1);
  expect(mockWrite).not.toHaveBeenCalled();
  expect(mockDelete).not.toHaveBeenCalled();
});
