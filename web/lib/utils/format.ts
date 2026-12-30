import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';

dayjs.extend(utc);
dayjs.extend(timezone);

const TIMEZONE = process.env.NEXT_PUBLIC_TIMEZONE || 'Asia/Kolkata';

/**
 * Formats a numeric value into Indian Rupee currency format (e.g. ₹1,85,000.00)
 */
export function formatCurrencyINR(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || isNaN(amount)) {
    return '₹0.00';
  }

  // Format using Indian Numbering system with 2 decimal places
  const formatted = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);

  return formatted;
}

/**
 * Safely parses DD-MM-YYYY, YYYY-MM-DD, Date objects, or ISO timestamps
 * into an Asia/Kolkata Dayjs date without UTC -1 day shifts or "Invalid Date".
 */
export function parseBusinessDate(date: string | number | Date | dayjs.Dayjs | null | undefined): dayjs.Dayjs | null {
  if (!date) return null;
  if (dayjs.isDayjs(date)) {
    return date.isValid() ? date.tz(TIMEZONE) : null;
  }
  if (typeof date === 'string') {
    const trimmed = date.trim();
    if (!trimmed) return null;
    // Exact DD-MM-YYYY (Indian business date string)
    const dmy = trimmed.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (dmy) {
      const iso = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
      const d = dayjs.tz(iso, TIMEZONE);
      return d.isValid() ? d : null;
    }
    // Exact YYYY-MM-DD (calendar date without timezone shift)
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const d = dayjs.tz(trimmed, TIMEZONE);
      return d.isValid() ? d : null;
    }
  }
  const parsed = dayjs(date).tz(TIMEZONE);
  return parsed.isValid() ? parsed : null;
}

/**
 * Formats a date string, Date object, or timestamp to DD-MM-YYYY in Asia/Kolkata
 */
export function formatDate(date: string | number | Date | null | undefined): string {
  if (!date) return '-';
  if (typeof date === 'string') {
    const trimmed = date.trim();
    if (!trimmed) return '-';
    if (/^\d{2}-\d{2}-\d{4}$/.test(trimmed)) {
      return trimmed;
    }
  }
  const parsed = parseBusinessDate(date);
  if (!parsed) return '-';
  return parsed.format('DD-MM-YYYY');
}

/**
 * Formats a date string, Date object, or timestamp to DD-MM-YYYY hh:mm A in Asia/Kolkata
 */
export function formatDateTime(date: string | number | Date | null | undefined): string {
  if (!date) return '-';
  const parsed = dayjs(date).tz(TIMEZONE);
  if (!parsed.isValid()) return '-';
  return parsed.format('DD-MM-YYYY hh:mm A');
}

/**
 * Calculates Financial Year string (e.g. "2026-27") for a given date in Asia/Kolkata.
 * Cycle: January 1 to December 31.
 * Format: "YYYY-YY" (e.g., 2026 is "2026-27").
 */
export function getFinancialYear(dateInput?: string | number | Date | dayjs.Dayjs | null): string {
  const d = dateInput ? dayjs(dateInput).tz(TIMEZONE) : dayjs().tz(TIMEZONE);
  if (!d.isValid()) {
    throw new Error('Invalid date provided to getFinancialYear');
  }

  const year = d.year();
  const nextYearShort = String(year + 1).slice(-2);

  return `${year}-${nextYearShort}`;
}

