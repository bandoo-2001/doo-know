export type StudioTarget = {
  id: string;
  title: string;
  kind: '项目' | '数据库' | '数据表' | '保存视图' | '个人工具' | '工具视图';
  detail: string;
  destination: {
    app: 'projects' | 'database' | 'light-apps';
    project?: string;
    database?: string;
    table?: string;
    savedView?: string;
    run?: string;
    toolView?: string;
  };
};
export type StudioCatalog = { scope: string; items: StudioTarget[] };
export type TaskIdea = { title: string; key: string; noteId?: string };
