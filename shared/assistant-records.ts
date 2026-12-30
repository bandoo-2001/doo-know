export type SessionFile = {
  id: string;
  hash: string;
  name: string;
  size: number;
  page: number;
  expires: number;
};
export type StudyCard = {
  thread: string;
  turnId: string;
  seq: number;
  topic?: string;
  question: string;
  detail: string;
  due: string;
  mastered: boolean;
  revision: number;
};
export type Activity = {
  thread: string;
  turnId: string;
  seq: number;
  kind: string;
  label: string;
  state: 'done' | 'check' | 'failed' | 'skipped';
  at: number;
  resource?: string;
  requestId: string;
};
export type Bookmark = {
  key: string;
  offset: number;
  stamps: number[];
  revision: number;
  updated: number;
};
