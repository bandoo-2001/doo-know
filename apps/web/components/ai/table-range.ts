import { materialCharacters } from '../../../../shared/ai-materials';
export type TableSource = string | [string, string][];
export type Point = { row: number; column: number };
export function coordinate(value: string): Point | undefined {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value);
  if (!match) return;
  const column = [...match[1]].reduce((a, v) => a * 26 + v.charCodeAt(0) - 64, 0),
    row = Number(match[2]);
  if (column <= 16384 && row <= 1048576) return { row, column };
}
export function letters(column: number) {
  let result = '';
  for (; column > 0; column = Math.floor((column - 1) / 26))
    result = String.fromCharCode(65 + ((column - 1) % 26)) + result;
  return result;
}
// CSV records are logical rows. Newlines and delimiters inside quotes are data.
function scanCsv(csv: string, cell: (row: number, column: number, body: string) => void) {
  let row = 1,
    column = 1,
    quoted = false,
    closed = false,
    body = '';
  for (let i = 0; i <= csv.length; i++) {
    const c = csv[i];
    if (quoted) {
      if (c === '"' && csv[i + 1] === '"') {
        body += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        closed = true;
      } else if (c !== undefined) body += c;
    } else if (c === ',' || c === '\n' || c === '\r' || c === undefined) {
      if (body) cell(row, column, body);
      body = '';
      closed = false;
      if (c === ',') column++;
      else {
        if (c === '\r' && csv[i + 1] === '\n') i++;
        row++;
        column = 1;
      }
    } else if (!body && !closed && c === '"') quoted = true;
    else if (closed || c === '"') throw Error('CSV 引号格式异常，请改用手动选段。');
    else body += c;
  }
  if (quoted) throw Error('CSV 引号没有闭合，请改用手动选段。');
}
function eachCell(source: TableSource, cell: (row: number, column: number, value: string) => void) {
  if (typeof source === 'string') scanCsv(source, cell);
  else
    for (const [key, value] of source) {
      const point = coordinate(key.toUpperCase());
      if (point) cell(point.row, point.column, value);
    }
}
export function gridPage(source: TableSource, origin: Point) {
  const rows = 50,
    cols = 16;
  const cells = new Map<string, string>();
  let height = 0,
    width = 0;
  eachCell(source, (row, column, value) => {
    if (row > 1048576 || column > 16384) return;
    height = Math.max(height, row);
    width = Math.max(width, column);
    if (
      row < origin.row ||
      row >= origin.row + rows ||
      column < origin.column ||
      column >= origin.column + cols
    )
      return;
    cells.set(letters(column) + row, value.length > 260 ? value.slice(0, 260) + '…' : value);
  });
  return { height, width, cells, rows, cols };
}
export function tableExcerpt(input: string, source: TableSource) {
  const range = input.trim().toUpperCase();
  const [from, to = from, extra] = range.split(':');
  const first = coordinate(from),
    last = coordinate(to);
  if (extra !== undefined || !first || !last || first.column > last.column || first.row > last.row)
    throw Error('请输入左上到右下的范围，例如 B2:D6。');
  if ((last.column - first.column + 1) * (last.row - first.row + 1) > 2000)
    throw Error('每次最多选择 2000 个单元格。');
  const output: string[] = [];
  let size = 0;
  function cell(row: number, column: number, value: string) {
    if (row < first!.row || row > last!.row || column < first!.column || column > last!.column)
      return;
    const line = letters(column) + row + ': ' + JSON.stringify(value);
    size += line.length + 1;
    if (size > materialCharacters) throw Error('选中内容过长，请缩小范围。');
    output.push(line);
  }
  eachCell(source, cell);
  if (!output.length) throw Error('没有提取到该范围的非空单元格，请核对坐标或手动选段。');
  return { range, count: output.length, text: output.join('\n') };
}
