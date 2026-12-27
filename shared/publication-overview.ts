/** Owner-only status lists. Never include article bodies, comments, scripts or form data. */
export type SiteOverview = {
  id: string;
  title: string;
  enabled: boolean;
  needsApproval: boolean;
  articles: number;
  pages?: {
    id: string;
    title: string;
    section: string;
    sourceNoteId?: string;
    end: number | null;
  }[];
  nextExpiry: number | null;
};

export type FormOverview = {
  id: string;
  title: string;
  published: boolean;
  changed: boolean;
};
