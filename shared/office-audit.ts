export type PdfCoverage = {
  pages: number;
  // Only these pages may be sent back to the local OCR engine for a retry.
  pending: number[];
  blank: number[];
};
export type OfficeAudit = {
  id: string;
  status: 'pending' | 'failed' | 'partial' | 'ready' | 'disabled' | 'unverified';
  reason: string;
  retryable?: boolean;
  pdf?: PdfCoverage;
};
