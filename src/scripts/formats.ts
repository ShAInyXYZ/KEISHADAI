/** Reading order direction */
export type ReadingOrder = 'rtl' | 'ltr';

/** Page format definitions — dimensions in mm at print DPI */
export interface PageFormat {
  name: string;
  width: number;
  height: number;
  dpi: number;
  bleedMm: number;
  readingOrder: ReadingOrder;
}

export const PAGE_FORMATS: Record<string, PageFormat> = {
  manga: {
    name: 'Manga (B5)',
    width: 2598,
    height: 3720,
    dpi: 600,
    bleedMm: 3,
    readingOrder: 'rtl',
  },
  webtoon: {
    name: 'Webtoon',
    width: 800,
    height: 1280,
    dpi: 72,
    bleedMm: 0,
    readingOrder: 'ltr',
  },
  manhwa: {
    name: 'Manhwa',
    width: 690,
    height: 1024,
    dpi: 150,
    bleedMm: 0,
    readingOrder: 'ltr',
  },
  'us-comic': {
    name: 'US Comic',
    width: 1988,
    height: 3075,
    dpi: 300,
    bleedMm: 3,
    readingOrder: 'ltr',
  },
};
