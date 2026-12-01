import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { ZipFile } from 'yazl';

export function createPortableZip(root: string, directories: string[], files: string[]) {
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  zip.on('error', (error) => output.destroy(error));
  for (const directory of directories) zip.addEmptyDirectory(directory, { mode: 0o40700 });
  for (const file of files) zip.addFile(join(root, file), file, { mode: 0o100600 });
  zip.end();
  return output;
}
