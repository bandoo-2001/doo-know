import { expect, it } from 'vitest';
import { createRichProjection } from '../apps/web/editor/rich-adapter';
import { readDocumentProperties } from '../shared/frontmatter';

it('displays readable YAML from the protected source without putting it in editor attributes', () => {
  const yaml = '---\r\n状态: 待整理 # 保留注释\r\n自定义:\r\n  子项: "保留格式"\r\n---\r\n\r\n';
  const projection = createRichProjection(yaml + '正文\r\n');
  const json = structuredClone(projection.json);
  const [properties, paragraph] = json.content!;
  const unit = projection.sourceRange(properties.attrs!.sourceId)!;
  expect(properties.type).toBe('opaqueSource');
  expect(unit.kind).toBe('frontmatter');
  expect(JSON.stringify(properties.attrs)).not.toContain('保留格式');
  expect(readDocumentProperties(unit.raw).properties).toEqual([
    { key: '状态', value: '待整理', editable: true },
    { key: '自定义', editable: false },
  ]);
  paragraph.content![0].text = '新正文';
  const result = projection.serialize(json);
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.markdown.startsWith(yaml + '新正文')).toBe(true);
});
it('does not silently discard malformed properties or other unknown source atoms', () => {
  const raw = '---\n未知: [\n---\n\n正文\n\n<!-- 保留 -->\n';
  const projection = createRichProjection(raw);
  const original = projection.json;
  expect(projection.serialize(original)).toEqual({ ok: true, markdown: raw });
  const blocks = original.content!.filter((n) => n.type === 'opaqueSource');
  expect(blocks).toHaveLength(2);
  const unit = projection.sourceRange(blocks[0].attrs!.sourceId)!;
  expect(readDocumentProperties(unit.raw).error).toBeTruthy();
  for (const block of blocks)
    expect(
      projection.serialize({ ...original, content: original.content!.filter((n) => n !== block) })
        .ok,
    ).toBe(false);
});
