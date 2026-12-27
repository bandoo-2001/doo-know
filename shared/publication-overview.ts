/** Owner-only status lists. Never include article bodies, comments, scripts or form data. */
export type SiteOverview = {
  id: string;
  title: string;
  enabled: boolean;
  needsApproval: boolean;
  articles: number;
  nextExpiry: number | null;
};

export type FormOverview = {
  id: string;
  title: string;
  published: boolean;
  changed: boolean;
};
