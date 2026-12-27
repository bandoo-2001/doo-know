import { z } from 'zod';

export const maxSitePages = 200;
export const maxPageCharacters = 150000;
export const maxSiteBytes = 1800000;
const heading = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\x00-\x1f]+$/);
// Stay inside the HTML datetime-local range in all supported time zones.
const time = z.number().int().min(0).max(253402214399999);
export const siteSchema = z
  .strictObject({
    id: z.uuid(),
    slug: z.string().regex(/^[a-z][a-z0-9-]{1,48}$/),
    title: heading,
    summary: z.string().max(300),
    domain: z.union([z.literal(''), z.hostname().max(253)]),
    enabled: z.boolean(),
    theme: z.enum(['青绿', '靛蓝', '砂岩']),
    comments: z.boolean(),
    subscription: z.boolean(),
    pages: z
      .array(
        z.strictObject({
          id: z.uuid(),
          sourceNoteId: z
            .string()
            .regex(/^[a-zA-Z0-9_-]{1,128}$/)
            .optional(),
          title: heading,
          summary: z.string().max(300),
          markdown: z.string().max(maxPageCharacters),
          section: z.string().max(80),
          start: time.nullable(),
          end: time.min(1).nullable(),
        }),
      )
      .max(maxSitePages),
  })
  .superRefine((site, ctx) => {
    if (new Set(site.pages.map((p) => p.id)).size !== site.pages.length)
      ctx.addIssue({ code: 'custom', message: '文章标识重复' });
    if (site.pages.some((p) => p.end !== null && p.start !== null && p.start >= p.end))
      ctx.addIssue({ code: 'custom', message: '文章撤回时间必须晚于开始时间' });
  });
export type PersonalSite = z.infer<typeof siteSchema>;
export type WebArticle = PersonalSite['pages'][number];
export type SiteComment = {
  id: string;
  article: string;
  name: string;
  body: string;
  approved: number;
  reply: string;
  revision: string;
};
export type DeliveryReport = {
  subscribers: number;
  uncertain: { article: string; reference: string; updated: number }[];
};
export type BatchReport = {
  sent: number;
  failed: number;
  unknown: number;
  remaining: number;
  stopped: boolean;
};
export type SiteReport = DeliveryReport & {
  site: PersonalSite;
  version: number;
  needsApproval: boolean;
  comments: SiteComment[];
  nextComment: number | null;
  views: { day: string; source: string; article: string; count: number }[];
  totals: { article: string; count: number }[];
};
export function published(site: PersonalSite, now = Date.now()) {
  return site.enabled
    ? site.pages.filter(
        (p) => p.start !== null && p.start <= now && (p.end === null || p.end > now),
      )
    : [];
}
