/** Owner-only status lists. Never include article bodies or comments. */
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
