import { addMonths } from "../format";

// The month math of `MonthPicker`. A month is a "YYYY-MM" string, so a plain string comparison puts months in order.

/** The year of a "YYYY-MM" month. */
export function yearOf(month: string): number {
    return Number(month.slice(0, 4));
}

/** The "YYYY-MM" month for a year and a month number from 1 to 12. */
export function monthOf(year: number, monthNumber: number): string {
    return `${String(year).padStart(4, "0")}-${String(monthNumber).padStart(2, "0")}`;
}

/** True if the month is in the range. A missing limit has no effect. */
export function inRange(month: string, min?: string, max?: string): boolean {
    return (min === undefined || month >= min) && (max === undefined || month <= max);
}

/** The nearest month in the range. */
export function clampMonth(month: string, min?: string, max?: string): string {
    if (min !== undefined && month < min) return min;
    if (max !== undefined && month > max) return max;
    return month;
}

/** True if at least one month of the year is in the range. */
export function yearInRange(year: number, min?: string, max?: string): boolean {
    return inRange(monthOf(year, 12), min, undefined) && inRange(monthOf(year, 1), undefined, max);
}

/**
 * The month that a key moves the focus to in the grid of 3 columns and 4 rows. The arrows move one
 * month, or one row of 3 months. Page Up and Page Down move one year. Home and End go to January and
 * December. The result is null for a key that does not move the focus. A move out of the range keeps the
 * focus where it is.
 */
export function stepMonth(month: string, key: string, min?: string, max?: string): string | null {
    const monthNumber = Number(month.slice(5, 7));
    const steps: Record<string, number> = {
        ArrowLeft: -1,
        ArrowRight: 1,
        ArrowUp: -3,
        ArrowDown: 3,
        PageUp: -12,
        PageDown: 12,
        Home: 1 - monthNumber,
        End: 12 - monthNumber,
    };
    const step = steps[key];
    if (step === undefined) return null;
    const next = addMonths(month, step);
    if (inRange(next, min, max)) return next;
    // Home and End go as far as the range lets them.
    return key === "Home" || key === "End" ? clampMonth(next, min, max) : month;
}
