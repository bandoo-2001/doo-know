import type { ToDooOccurrence } from './to-doo-contracts.js';

export type NoteTask = {
  task: string;
  title: string;
  list: string | null;
  occurrence: string;
  revision: string;
  status: ToDooOccurrence['status'];
  date: string | null;
  sourceLine: number | null;
  quote: string | null;
};
export type NoteTaskPage = {
  schedule?: { date: string; time: string | null; title: string }[];
  items: NoteTask[];
  total: number;
  done: number;
  version: string;
};
