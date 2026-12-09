// Centralized formatting utilities for consistent data display

import { format as formatDateFns } from 'date-fns';

/**
 * Coerce any incoming value into a valid `Date`, or `null` when the value
 * is missing or unparseable. Defensive against API responses that may
 * return strings, numeric timestamps, Date objects, or unexpected shapes.
 */
function coerceDate(dateValue: unknown): Date | null {
  if (dateValue == null || dateValue === '') {
    return null;
  }

  let date: Date;
  if (dateValue instanceof Date) {
    date = dateValue;
  } else if (typeof dateValue === 'string' || typeof dateValue === 'number') {
    date = new Date(dateValue);
  } else {
    return null;
  }

  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Format a date with a date-fns pattern, falling back when the input is
 * missing or unparseable. Prevents `RangeError: Invalid time value` crashes
 * from `format(new Date(maybeBad), ...)` call sites.
 */
export function formatDatePattern(
  dateValue: string | Date | null | undefined,
  pattern: string,
  fallback = 'Not available'
): string {
  const date = coerceDate(dateValue);
  if (!date) {
    return fallback;
  }

  try {
    return formatDateFns(date, pattern);
  } catch {
    return fallback;
  }
}

/**
 * Serialize a picked `Date` into a `yyyy-MM-dd` query param using LOCAL date parts.
 * Use this for date-range filters instead of `Date.toISOString()`, which converts a
 * local-midnight date to a UTC instant on the previous calendar day for +offset zones
 * (e.g. IST), shifting/breaking the server-side date filter. Returns `undefined` for a
 * missing/invalid date so it drops out of the querystring.
 */
export function toDateParam(dateValue: Date | null | undefined): string | undefined {
  const date = coerceDate(dateValue);
  if (!date) {
    return undefined;
  }
  return formatDateFns(date, 'yyyy-MM-dd');
}

export function formatDate(
  dateString: string | Date | null | undefined,
  options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }
): string {
  const date = coerceDate(dateString);
  if (!date) {
    return 'Not available';
  }

  return date.toLocaleDateString('en-IN', options);
}

/**
 * Format date with time
 */
export function formatDateTime(dateString: string | Date | null | undefined): string {
  const date = coerceDate(dateString);
  if (!date) {
    return 'Not available';
  }

  return date.toLocaleString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Format relative time (e.g., "2 days ago")
 */
export function formatRelativeTime(dateString: string | Date | null | undefined): string {
  const date = coerceDate(dateString);
  if (!date) {
    return 'Not available';
  }

  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffInSeconds < 60) return 'Just now';
  if (diffInSeconds < 3600) return `${Math.floor(diffInSeconds / 60)} min ago`;
  if (diffInSeconds < 86400) return `${Math.floor(diffInSeconds / 3600)} hours ago`;
  if (diffInSeconds < 604800) return `${Math.floor(diffInSeconds / 86400)} days ago`;
  
  return formatDate(date);
}

/**
 * Format file size in human readable format
 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

/**
 * Format currency in INR
 */
export function formatCurrency(
  amount: number,
  options: { compact?: boolean; showSymbol?: boolean } = {}
): string {
  const { compact = false, showSymbol = true } = options;
  
  if (compact) {
    if (amount >= 10000000) {
      return `${showSymbol ? '₹' : ''}${(amount / 10000000).toFixed(2)} Cr`;
    }
    if (amount >= 100000) {
      return `${showSymbol ? '₹' : ''}${(amount / 100000).toFixed(2)} L`;
    }
    if (amount >= 1000) {
      return `${showSymbol ? '₹' : ''}${(amount / 1000).toFixed(1)}K`;
    }
  }
  
  return new Intl.NumberFormat('en-IN', {
    style: showSymbol ? 'currency' : 'decimal',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

/**
 * Format LPA (Lakhs Per Annum) - common in Indian recruitment.
 * Accepts numbers, numeric strings (Prisma Decimal serializes as string), or nullable values.
 */
export function formatLPA(
  lpa: number | string | null | undefined,
  fallback = 'Not provided'
): string {
  if (lpa == null || lpa === '') {
    return fallback;
  }

  const numericLpa = typeof lpa === 'string' ? Number(lpa) : lpa;

  return Number.isFinite(numericLpa) ? `₹${numericLpa.toFixed(1)} LPA` : fallback;
}

/**
 * Format stipend amount (monthly)
 */
export function formatStipend(amount: number): string {
  return `₹${formatCurrency(amount, { showSymbol: false })}/month`;
}

/**
 * Format percentage with optional decimal places
 */
export function formatPercentage(value: number, decimals: number = 1): string {
  return `${value.toFixed(decimals)}%`;
}

const toMarkNumber = (value: number | string | null | undefined): number | null => {
  if (value == null || value === '') return null;
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) ? n : null;
};
const trimMark = (n: number) => String(Number(n.toFixed(2)));

/**
 * 10th / 12th mark for display: "88.4%", or `fallback` ("—") when the CRM hasn't published it.
 * A missing mark is never shown as 0.
 */
export function formatMarkPercent(value: number | string | null | undefined, fallback = '—'): string {
  const n = toMarkNumber(value);
  return n == null ? fallback : `${trimMark(n)}%`;
}

/**
 * Diploma score for display. The CRM sends a diploma result as a CGPA out of 10 (e.g. 7.58) or as a percentage,
 * in the same field — so a value ≤ 10 renders as "7.58 / 10", anything above as "72.5%".
 */
export function formatDiplomaScore(value: number | string | null | undefined, fallback = '—'): string {
  const n = toMarkNumber(value);
  if (n == null) return fallback;
  return n <= 10 ? `${trimMark(n)} / 10` : `${trimMark(n)}%`;
}

/**
 * The student's "12th or diploma" slot: a diploma student (no 12th, diploma present) shows "Diploma" with its
 * score, everyone else "12th". Use wherever a single 12th cell is shown.
 */
export function secondaryMark(profile: {
  twelfth_percentage?: number | string | null;
  diploma_percentage?: number | string | null;
} | null | undefined): { label: '12th' | 'Diploma'; display: string } {
  const twelfth = toMarkNumber(profile?.twelfth_percentage);
  const diploma = toMarkNumber(profile?.diploma_percentage);
  if (twelfth == null && diploma != null) return { label: 'Diploma', display: formatDiplomaScore(diploma) };
  return { label: '12th', display: formatMarkPercent(twelfth) };
}

/** Prior UG / PG / ITI result fields (CRM), as carried on the student and admin student payloads. */
export type HigherQualificationSource = {
  board_ug?: string | null;
  passing_year_ug?: number | null;
  ug_percentage?: number | string | null;
  board_pg?: string | null;
  passing_year_pg?: number | null;
  pg_percentage?: number | string | null;
  board_iti?: string | null;
  passing_year_iti?: number | null;
  iti_percentage?: number | string | null;
};

export type HigherQualification = {
  label: 'Graduation (UG)' | 'Post Graduation (PG)' | 'ITI';
  /** Display score: "80%" or "8.2 / 10" (a CGPA), '—' when only board/year are known. */
  score: string;
  board: string | null;
  year: number | null;
};

/**
 * The student's UG / PG / ITI results — only the ones the CRM actually has (most students have none, so this
 * is usually empty). Scores may be a percentage or a CGPA out of 10, so they render like a diploma score.
 */
export function higherQualifications(source: HigherQualificationSource | null | undefined): HigherQualification[] {
  if (!source) return [];
  const rows: Array<[HigherQualification['label'], string | null | undefined, number | null | undefined, number | string | null | undefined]> = [
    ['Graduation (UG)', source.board_ug, source.passing_year_ug, source.ug_percentage],
    ['Post Graduation (PG)', source.board_pg, source.passing_year_pg, source.pg_percentage],
    ['ITI', source.board_iti, source.passing_year_iti, source.iti_percentage],
  ];
  return rows
    .filter(([, board, year, score]) => Boolean(board?.trim()) || year != null || toMarkNumber(score) != null)
    .map(([label, board, year, score]) => ({
      label,
      score: formatDiplomaScore(score),
      board: board?.trim() || null,
      year: year ?? null,
    }));
}

/** Plain value for CSV/Excel exports: the number, or '' when missing (never 0). */
export function markExportValue(value: number | string | null | undefined): number | '' {
  const n = toMarkNumber(value);
  return n == null ? '' : Number(n.toFixed(2));
}

/**
 * Format CGPA.
 * Per project rule: NULL/missing CGPA is treated as zero (default fallback '0.00').
 * Callers can override the fallback explicitly if they want a different empty-state.
 */
export function formatCGPA(
  cgpa: number | string | null | undefined,
  fallback = '0.00'
): string {
  if (cgpa == null || cgpa === '') {
    return fallback;
  }

  const numericCgpa = typeof cgpa === 'string' ? Number(cgpa) : cgpa;

  return Number.isFinite(numericCgpa) ? numericCgpa.toFixed(2) : fallback;
}

/**
 * Format phone number (Indian format)
 */
export function formatPhoneNumber(phone: string): string {
  const cleaned = phone.replace(/\D/g, '');
  if (cleaned.length === 10) {
    return `+91 ${cleaned.slice(0, 5)} ${cleaned.slice(5)}`;
  }
  if (cleaned.length === 12 && cleaned.startsWith('91')) {
    return `+${cleaned.slice(0, 2)} ${cleaned.slice(2, 7)} ${cleaned.slice(7)}`;
  }
  return phone;
}

/**
 * Truncate text with ellipsis
 */
export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength - 3) + '...';
}

/**
 * Get initials from full name
 */
export function getInitials(name: string, maxLength: number = 2): string {
  return name
    .split(' ')
    .map(word => word[0])
    .filter(Boolean)
    .slice(0, maxLength)
    .join('')
    .toUpperCase();
}
