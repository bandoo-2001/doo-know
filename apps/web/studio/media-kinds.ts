import type { MediaSource } from './media-source';

const types: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/mp4',
  epub: 'application/epub+zip',
};
export function libraryMime(name: string) {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return ext && Object.hasOwn(types, ext) ? types[ext] : '';
}
export function libraryAction(path: string) {
  const mime = libraryMime(path);
  return mime.startsWith('image/')
    ? '识别文字'
    : mime === 'application/epub+zip'
      ? '阅读电子书'
      : mime
        ? '播放与转录'
        : '';
}
export function attributedText(text: string, source: MediaSource | undefined, folder: string) {
  if (!source) return text;
  const name = (source.path || source.name || '原始附件')
    .replace(/[\r\n]/g, ' ')
    .replace(/[\\[\]*_`<>]/g, '\\$&');
  let url = '';
  if (source.path) {
    // The new Markdown file can be moved or opened independently of this installation.
    const from = folder.split('/').filter(Boolean),
      target = source.path.split('/');
    if (target.some((part) => !part || part === '..' || part === '.')) return text;
    while (from.length && target.length > 1 && from[0] === target[0]) {
      from.shift();
      target.shift();
    }
    url =
      '../'.repeat(from.length) +
      target
        .map((v) => encodeURIComponent(v).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29')))
        .join('/');
  } else if (source.assetId) url = '/api/assets/' + encodeURIComponent(source.assetId);
  return url ? text + '\n\n来源 · [' + name + '](' + url + ')\n' : text;
}

export type PlaybackMark = {
  version: string;
  seconds: number;
  stamps: number[];
  noteId?: string;
};
export function playbackTime(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), Math.floor(seconds % 60)]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}
export function playbackStamps(text: string) {
  const values = new Set<number>();
  for (const match of text.matchAll(/\[(\d{2,6}):([0-5]\d):([0-5]\d)\]/g)) {
    values.add(+match[1] * 3600 + +match[2] * 60 + +match[3]);
    if (values.size >= 128) break;
  }
  return [...values];
}
export function restoredPlayback(
  raw: string | null,
  version: string,
): { mark: PlaybackMark; replaced: boolean } {
  const empty = { version, seconds: 0, stamps: [] };
  try {
    if (!raw) return { mark: empty, replaced: false };
    const saved = JSON.parse(raw);
    if (saved?.version !== version) return { mark: empty, replaced: true };
    const valid = (n: unknown): n is number =>
      typeof n === 'number' && Number.isFinite(n) && n >= 0;
    return {
      mark: {
        version,
        seconds: valid(saved.seconds) ? saved.seconds : 0,
        stamps: Array.isArray(saved.stamps) ? saved.stamps.filter(valid).slice(-128) : [],
        noteId: typeof saved.noteId === 'string' ? saved.noteId : undefined,
      },
      replaced: false,
    };
  } catch {
    return { mark: empty, replaced: false };
  }
}

// Hash bounded chunks so even a large device file need not be copied into memory.
export async function mediaVersion(file: Blob, active: () => boolean) {
  const { sha256 } = await import('@noble/hashes/sha2.js');
  const hash = sha256.create();
  const chunk = 2 * 1024 * 1024;
  for (let start = 0; start < file.size; start += chunk) {
    if (!active()) return;
    hash.update(new Uint8Array(await file.slice(start, start + chunk).arrayBuffer()));
  }
  return Array.from(hash.digest(), (n) => n.toString(16).padStart(2, '0')).join('');
}
