import { expect, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import {
  diagramRendererVersions,
  renderPreparedDiagramDocument,
} from '../../shared/diagram-primary';
import type { NoteDocument } from '../../shared/contracts';
/** Build a current-format board through its real intent, preparation and commit API. */
export async function createBrowserBoard(
  page: Page,
  path: string,
  source: string,
): Promise<NoteDocument> {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = {
    origin: 'http://127.0.0.1:' + String(process.env.DOOKNOW_E2E_WEB_PORT || 4179),
    'x-csrf-token': csrf.token,
  };
  const send = async (action: string, input: Record<string, unknown>) => {
    const res = await page.request.post('/api/diagram-documents/' + action, {
      headers,
      data: { ...input, requestId: randomUUID() },
    });
    expect(res.ok(), (await res.text()).slice(0, 240)).toBe(true);
    return res.json();
  };
  const intent = await send('intents', { path, type: 'whiteboard' });
  const prepared = await send('prepare', {
    target: { kind: 'creation', intentId: intent.id },
    type: 'whiteboard',
    source,
    sourceHash: createHash('sha256').update(source).digest('hex'),
    title: path.split('/').at(-1)!.replace(/\.md$/, ''),
    renderer: diagramRendererVersions.whiteboard,
    config: {},
    pngBase64:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7i8AAAAASUVORK5CYII=',
  });
  const markdown = renderPreparedDiagramDocument({ prepared, title: prepared.title, source });
  await send('commit', { preparedId: prepared.id, markdown });
  return (await page.request.get('/api/notes/' + intent.noteId)).json();
}
export async function changeBrowserBoard(page: Page, id: string, source: string) {
  const headers = {
    origin: 'http://127.0.0.1:' + String(process.env.DOOKNOW_E2E_WEB_PORT || 4179),
    'x-csrf-token': (await (await page.request.get('/api/security/csrf')).json()).token,
  };
  const resource = await (await page.request.get('/api/notes/' + id + '/diagram')).json();
  const changed = await page.request.post('/api/diagram-documents/prepare', {
    headers,
    data: {
      target: {
        kind: 'document',
        noteId: id,
        expectedDocumentHash: resource.documentHash,
        expectedSourceHash: resource.source.hash,
      },
      type: 'whiteboard',
      source,
      sourceHash: createHash('sha256').update(source).digest('hex'),
      title: resource.title,
      renderer: diagramRendererVersions.whiteboard,
      config: {},
      pngBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7i8AAAAASUVORK5CYII=',
      requestId: randomUUID(),
    },
  });
  expect(changed.ok(), (await changed.text()).slice(0, 250)).toBe(true);
  const prepared = await changed.json();
  const markdown = renderPreparedDiagramDocument({ prepared, title: prepared.title, source });
  const result = await page.request.post('/api/diagram-documents/commit', {
    headers,
    data: { preparedId: prepared.id, markdown, requestId: randomUUID() },
  });
  expect(result.ok(), (await result.text()).slice(0, 250)).toBe(true);
  return (await (await page.request.get('/api/notes/' + id + '/diagram')).json()).source;
}
