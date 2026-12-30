import { describe, expect, it, vi } from 'vitest';
import { localReference, markdown } from '../packages/core/render.js';
import { rewriteLibraryReferences } from '../packages/core/organization/references.js';

describe('lossless organization references', () => {
  it('rebases outgoing attachments and note links when a note moves', () => {
    const input =
      '# Keep  spaces\r\n\r\n![A](_doo-assets/a.png "title") and [B](../Other/b.md#part)\r\n';
    expect(rewriteLibraryReferences(input, 'Notes/a.md', 'New/Deep/a.md', []).content).toBe(
      '# Keep  spaces\r\n\r\n![A](../../Notes/_doo-assets/a.png "title") and [B](../../Other/b.md#part)\r\n',
    );
  });
  it('repairs incoming links using exact directory-prefix boundaries', () => {
    const input = '[one](Notes/a.md) [two](NotesElse/a.md)';
    expect(
      rewriteLibraryReferences(input, 'index.md', 'index.md', [
        { from: 'Notes', to: 'Archive/Notes' },
      ]).content,
    ).toBe('[one](Archive/Notes/a.md) [two](NotesElse/a.md)');
  });
  it('preserves encoded filenames, query and fragment', () => {
    expect(
      rewriteLibraryReferences('[a](<Notes/a%20b.md?view=1#hello>)', 'index.md', 'index.md', [
        { from: 'Notes', to: 'New Notes' },
      ]).content,
    ).toBe('[a](<New%20Notes/a%20b.md?view=1#hello>)');
  });
  it('updates a reference definition once while preserving labels and titles', () => {
    const input = '[A][ref]\n![B][ref]\n\n[ref]: Notes/a.md "Title"\n';
    expect(
      rewriteLibraryReferences(input, 'index.md', 'index.md', [
        { from: 'Notes/a.md', to: 'New/a.md' },
      ]).content,
    ).toBe('[A][ref]\n![B][ref]\n\n[ref]: New/a.md "Title"\n');
  });
  it('leaves code examples and inline code untouched', () => {
    const input = '```md\n[x](Notes/a.md)\n```\n`[x](Notes/a.md)`\n\n[x](Notes/a.md)\n';
    expect(
      rewriteLibraryReferences(input, 'index.md', 'index.md', [{ from: 'Notes', to: 'New' }])
        .content,
    ).toBe('```md\n[x](Notes/a.md)\n```\n`[x](Notes/a.md)`\n\n[x](New/a.md)\n');
  });
  it('preserves external, anchor and stable-ID links byte for byte', () => {
    const input = '[a](https://example.com/Notes/a.md) [b](#hello) [c](asset:abc) [d](note:xyz)';
    expect(rewriteLibraryReferences(input, 'Notes/a.md', 'New/a.md', []).content).toBe(input);
  });
  it('keeps label destinations and title examples out of rewriting', () => {
    const input = '[Notes/a.md](Notes/a.md "[x](Notes/a.md)")';
    expect(
      rewriteLibraryReferences(input, 'index.md', 'index.md', [{ from: 'Notes', to: 'New' }])
        .content,
    ).toBe('[Notes/a.md](New/a.md "[x](Notes/a.md)")');
  });
  it('uses the most specific mapping once without cascading', () => {
    const moves = [
      { from: 'Notes', to: 'New' },
      { from: 'Notes/Specific', to: 'Chosen' },
      { from: 'Chosen', to: 'Wrong' },
    ];
    expect(
      rewriteLibraryReferences('[x](Notes/Specific/a.md)', 'index.md', 'index.md', moves).content,
    ).toBe('[x](Chosen/a.md)');
  });
  it('rewrites wiki destinations without changing the visible label', () => {
    expect(
      rewriteLibraryReferences('[[Notes/a#part|My label]]', 'index.md', 'index.md', [
        { from: 'Notes/a.md', to: 'New/a.md' },
      ]).content,
    ).toBe('[[New/a#part|My label]]');
  });
  it('handles nested parentheses and escaped punctuation in link destinations', () => {
    expect(
      rewriteLibraryReferences('[x](Notes/a\\(b\\).md)', 'index.md', 'index.md', [
        { from: 'Notes', to: 'New' },
      ]).content,
    ).toBe('[x](New/a%28b%29.md)');
  });
  it('rewrites only whiteboard element link values and preserves JSON formatting', () => {
    const input =
      '{\n  "elements": [{"id":"a", "text":"Notes/a.md", "link":"Notes/a.md#part"}],\n  "files": {}\n}\n';
    expect(
      rewriteLibraryReferences(
        input,
        'board.md',
        'board.md',
        [{ from: 'Notes', to: 'New' }],
        true,
      ).content,
    ).toBe(
      '{\n  "elements": [{"id":"a", "text":"Notes/a.md", "link":"New/a.md#part"}],\n  "files": {}\n}\n',
    );
  });
  it('rebases cross-library links without treating their targets as library files', () => {
    const from = '10-Projects/DooKnow-Web', to = '10-Projects/Doo/DooKnow-Web';
    const path = '交付与验收记录.md';
    const input = [
      '[启动](../../../../projects/doo-know-web/README.md)',
      '[验收](../../../../projects/doo-know-web/docs/验收记录.md?view=1&amp;lang=cn#截图 "标题")',
      '[恢复](../../../../projects/doo-know-web/docs/部署与恢复.md)',
      '![图](<../../../Other/图 1%20a.png>)',
      '[[../../../Other/资料#标题|别名]]',
      '',
      '[ref]: ../../../Other/a%2Bb.pdf#page=3',
      '',
    ].join('\r\n');
    const before = from + '/' + path, after = to + '/' + path;
    const result = rewriteLibraryReferences(input, before, after, [
      { from, to }, { from: 'Other', to: 'Wrong' },
    ]);
    expect(result.content).toBe(input
      .replaceAll('../../../../projects/', '../../../../../projects/')
      .replaceAll('../../../Other/', '../../../../Other/'));
    expect(rewriteLibraryReferences(result.content, after, before, [{ from: to, to: from }]).content)
      .toBe(input);
    expect(localReference(after, '../../../../../projects/doo-know-web/README.md')).toBeUndefined();
  });
  it.each([
    ['Notes/a.md', 'New/a.md', '../../outside.md', '../../outside.md'],
    ['README.md', 'New/a.md', '../other/README.md', '../../other/README.md'],
    ['One/Two/a.md', 'README.md', '../../../other/a.md', '../other/a.md'],
    ['One/Two/a.md', 'New/a.md', '../../../..', '../../..'],
    ['One/Two/a.md', 'New/a.md', './../../../other/n.md#top', '../../other/n.md#top'],
    ['One/Two/a.md', 'New/a.md', '%2e%2e/../../other/a%20b.md', '../../other/a%20b.md'],
    ['One/Two/a.md', 'README.md', '../../../', '../'],
  ])('keeps %s → %s pointing at the same external destination (%s)', (from, to, url, expected) => {
    expect(rewriteLibraryReferences('[x](' + url + ')', from, to, []).content)
      .toBe('[x](' + expected + ')');
  });
  it('rebases whiteboard links and HTML images without touching text or code', () => {
    const input = '{"elements":[{"text":"../../b.md","link":"../../b.md#part"}]}';
    expect(rewriteLibraryReferences(input, 'A/a.md', 'B/C/a.md', [], true).content)
      .toBe('{"elements":[{"text":"../../b.md","link":"../../../b.md#part"}]}');
    const html = '<img src="../../b.png">\n\n`[x](../../b.md)`';
    expect(rewriteLibraryReferences(html, 'A/a.md', 'B/C/a.md', [], false, undefined, 'https://example.test').content)
      .toBe(html.replace('../../b.png', '../../../b.png'));
  });
  it.each(['../bad%XX.md', '%2Foutside.md', '..%5Coutside.md', '../a%00b.md'])(
    'reports the original line of an invalid destination (%s) without quoting the URL', (url) => {
      const input = '---\r\ntitle: 😀\r\n---\r\n\r\n[check](' + url + '?private=secret)';
      expect(() => rewriteLibraryReferences(input, 'Notes/a.md', 'New/a.md', []))
        .toThrowError(expect.objectContaining({
          code: 'UNSUPPORTED_REFERENCE',
          reference: { sourcePath: 'Notes/a.md', line: 5, reason: expect.not.stringContaining('secret') },
        }));
    },
  );
  it('reports the location of a native link in its source file', () => {
    const input = '{\n  "elements": [\n    {"link":"../../bad%XX.md"}\n  ]\n}';
    expect(() => rewriteLibraryReferences(input, 'A/board.excalidraw', 'B/board.excalidraw', [], true))
      .toThrowError(expect.objectContaining({
        reference: expect.objectContaining({ sourcePath: 'A/board.excalidraw', line: 3 }),
      }));
  });
  it('ignores frontmatter, mathematical source and escaped examples', () => {
    const input =
      '---\nexample: "[x](Notes/a.md)"\n---\n\n$[x](Notes/a.md)$\n\\[x](Notes/a.md)\n\n[x](Notes/a.md)';
    expect(
      rewriteLibraryReferences(input, 'index.md', 'index.md', [{ from: 'Notes', to: 'New' }])
        .content,
    ).toBe(
      '---\nexample: "[x](Notes/a.md)"\n---\n\n$[x](Notes/a.md)$\n\\[x](Notes/a.md)\n\n[x](New/a.md)',
    );
  });
  it('repairs image and enclosing link destinations independently', () => {
    expect(
      rewriteLibraryReferences('[![A](Notes/a.png)](Notes/a.md)', 'index.md', 'index.md', [
        { from: 'Notes', to: 'New' },
      ]).content,
    ).toBe('[![A](New/a.png)](New/a.md)');
  });
  it('does not treat an invalid wiki destination as an effective reference', () => {
    const input = '[[Notes/a|label]] [[../wrong\\name]]';
    expect(
      rewriteLibraryReferences(input, 'index.md', 'index.md', [{ from: 'Notes', to: 'New' }])
        .content,
    ).toBe('[[New/a|label]] [[../wrong\\name]]');
  });
  it('resolves entity-escaped URL delimiters while preserving their source spelling', () => {
    expect(
      rewriteLibraryReferences(
        '[x](Notes/a.md&#35;part) [y](Notes/a.md?x=1&amp;y=2)',
        'index.md',
        'index.md',
        [{ from: 'Notes/a.md', to: 'New/a.md' }],
      ).content,
    ).toBe('[x](New/a.md&#35;part) [y](New/a.md?x=1&amp;y=2)');
  });
});
it('rebases current Markdown whiteboard path references while preserving ordinary fenced code and UUID references', () => {
  const before =
    '```excalidraw\n../Topic/board.md\n```\n\n```text\n../Topic/board.md\n```\n';
  const after = rewriteLibraryReferences(before, '00-Inbox/note.md', 'Topic/note.md', [
    { from: 'Topic/board.md', to: 'Topic/renamed.md' },
  ]);
  expect(after.content).toBe(
    '```excalidraw\nrenamed.md\n```\n\n```text\n../Topic/board.md\n```\n',
  );
});

it.each([
  ['', '😀 [x](Notes/a.md)\r\n'],
  ['---\nexample: "😀 [x](Notes/a.md)"\n---\n', '\n[x](Notes/a.md)'],
  ['\uFEFF---\r\nexample: "😀 [x](Notes/a.md)"\r\n...\r\n', '\r\n[x](Notes/a.md)'],
])('preserves parser offsets and original frontmatter when rewriting %j', (prefix, body) => {
  const input = prefix + body;
  const parse = vi.spyOn(markdown, 'parse');
  try {
    const output = rewriteLibraryReferences(input, 'index.md', 'index.md', [
      { from: 'Notes', to: 'New' },
    ]).content;
    expect(output).toBe(prefix + body.replace('Notes/a.md', 'New/a.md'));
    const projection = parse.mock.calls[0][0];
    expect(projection.length).toBe(input.length);
    expect(projection.slice(prefix.length)).toBe(body);
    for (let i = 0; i < prefix.length; i++)
      expect(projection[i]).toBe(/[\r\n]/.test(prefix[i]) ? prefix[i] : ' ');
  } finally {
    parse.mockRestore();
  }
});
