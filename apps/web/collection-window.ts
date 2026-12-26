export const COLLECTION_CARD_HEIGHT = 190;
export const COLLECTION_CARD_GAP = 16;
export function collectionLayout(width: number, list: boolean) {
  const columns = list
    ? 1
    : Math.max(1, Math.min(5, Math.floor((width + COLLECTION_CARD_GAP) / 240)));
  const gap = list ? 0 : COLLECTION_CARD_GAP;
  const itemHeight = list ? 80 : COLLECTION_CARD_HEIGHT;
  return { columns, gap, itemHeight, stride: itemHeight + gap };
}

export function collectionWindow(input: {
  list?: boolean;
  count: number;
  width: number;
  height: number;
  scrollTop: number;
}) {
  const { columns, gap, stride } = collectionLayout(input.width, !!input.list);
  const rows = Math.ceil(input.count / columns);
  const first = Math.min(Math.max(0, rows - 1), Math.floor(Math.max(0, input.scrollTop) / stride));
  const startRow = Math.max(0, first - 2);
  const endRow = Math.min(
    rows,
    Math.max(first + 1, Math.ceil((Math.max(0, input.scrollTop) + input.height) / stride)) + 2,
  );
  return {
    columns,
    start: startRow * columns,
    end: Math.min(input.count, endRow * columns),
    top: startRow * stride,
    bottom: (rows - endRow) * stride,
    totalHeight: Math.max(0, rows * stride - gap),
  };
}
