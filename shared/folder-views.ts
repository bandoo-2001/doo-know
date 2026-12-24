import type { DocumentProperties } from './frontmatter.js';

export interface NoteFields extends DocumentProperties {
  id: string;
}
export interface ResourcePreview {
  files: { path: string; bytes: number }[];
  excluded: number;
  revision: string;
}
export interface ResourcePublication {
  folder: string;
  slug: string;
  id: string;
  listing: boolean;
  entry: 'home' | 'listing' | 'files' | 'unavailable' | 'expired';
  expiresAt: number | null;
}
export interface PublicationList {
  base: string;
  isolated: boolean;
  items: ResourcePublication[];
}
