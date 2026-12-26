import { expect, it } from 'vitest';
import { collectionWindow } from '../apps/web/collection-window';

it('keeps ten thousand cards bounded to visible rows and overscan', () => {
  const window = collectionWindow({ count: 10000, width: 960, height: 600, scrollTop: 80000 });
  expect(window).toMatchObject({
    columns: 4,
    start: 1544,
    end: 1576,
    top: 79516,
    bottom: 433836,
    totalHeight: 514984,
  });
  expect(window.end - window.start).toBe(32);
});
it('uses one mobile column and renders the final row even after an oversized scroll restoration', () => {
  const mobile = collectionWindow({ count: 10000, width: 360, height: 600, scrollTop: 0 });
  expect(mobile.columns).toBe(1);
  expect(mobile.end).toBe(5);
  const last = collectionWindow({ count: 10000, width: 960, height: 600, scrollTop: 1e8 });
  expect(last.end).toBe(10000);
  expect(last.start).toBeLessThan(last.end);
  expect(last.end - last.start).toBeLessThanOrEqual(36);
});

it('bounds a long list to one column without extra row gaps', () => {
  const list = collectionWindow({
    count: 10000,
    width: 1200,
    height: 640,
    scrollTop: 8000,
    list: true,
  });
  expect(list).toEqual({
    columns: 1,
    start: 98,
    end: 110,
    top: 7840,
    bottom: 791200,
    totalHeight: 800000,
  });
});
