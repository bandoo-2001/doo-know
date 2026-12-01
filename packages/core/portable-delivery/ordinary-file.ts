import { lstatSync } from 'node:fs';
import { isDooAssetPath } from '../../../shared/storage-paths.js';
import { isDocument } from '../../../shared/whiteboard.js';
import { assetStamp, type AssetDescriptor } from '../asset-stream.js';
import { fail } from '../knowledge/errors.js';
import { manifestName, portablePath } from './manifest.js';
import { portableResourceLimits } from '../../../shared/portable-resource-limits.js';

export function inspectOrdinaryPortableFile(path: string, absolutePath: string): AssetDescriptor {
  portablePath(path);
  if (path.toLowerCase() === manifestName || isDooAssetPath(path) || isDocument(path))
    fail(400, 'PORTABLE_RESOURCE_UNSUPPORTED');
  const stamp = assetStamp(absolutePath);
  const sizeBytes = lstatSync(absolutePath).size;
  if (sizeBytes > portableResourceLimits.ordinaryFileBytes) fail(413, 'PORTABLE_BUDGET_EXCEEDED');
  return { path, absolutePath, stamp, sizeBytes, mime: 'application/octet-stream' };
}
