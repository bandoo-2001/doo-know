export type LibraryTab = 'files' | 'storage' | 'audit';
export type SettingsSection =
  | 'editor'
  | 'library'
  | 'git'
  | 'search'
  | 'ai'
  | 'status'
  | 'backup'
  | 'mcp'
  | 'account'
  | 'about';
export interface EditorPreferences {
  autoSaveSeconds?: number;
  homeToday?: boolean;
  editorKind: 'document' | 'source';
  mode: 'edit' | 'preview' | 'split';
  wrap: boolean;
  lineNumbers: boolean;
  fontSize: 14 | 15 | 16 | 18 | 20;
  readingWidth: 'comfortable' | 'wide' | 'full';
  theme: 'light' | 'dark' | 'system';
}
