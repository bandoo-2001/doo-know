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
