export type StudioTarget = {
  id: string;
  title: string;
  kind: '项目';
  detail: string;
  destination: { app: 'projects'; project: string };
};
export type StudioCatalog = { scope: string; items: StudioTarget[] };
export type TaskIdea = { title: string; key: string; noteId?: string };
