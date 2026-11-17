import { effectiveNow } from "./simulated_date";

/** Format an amount in millionths of a dollar as a currency string. */
export function formatCurrency(millionths: number): string {
    const dollars = millionths / 1_000_000;
    return dollars.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Parse a currency input string to millionths of a dollar. */
export function parseCurrencyInput(input: string): number | null {
    const cleaned = input.replace(/[$,\s]/g, "");
    const value = parseFloat(cleaned);
    if (isNaN(value)) return null;
    return Math.round(value * 1_000_000);
}

/** Get the current YYYY-MM string in BUDGET_TZ (America/New_York).
 *
 * The budget anchors in ET per the architecture spec. Using local-time
 * `getMonth()` would shift the answer by up to a day for users in any
 * negative-offset timezone — wrong on the 1st of every month for east-of-UTC
 * users, and especially wrong under simulation (date pickers think in days,
 * not UTC instants). Respects the dev-only simulated date via `effectiveNow`.
 */
export function currentYearMonth(): string {
    const fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
    });
    const parts = fmt.formatToParts(effectiveNow());
    const year = parts.find((p) => p.type === "year")?.value ?? "";
    const month = parts.find((p) => p.type === "month")?.value ?? "";
    return `${year}-${month}`;
}

/** Format YYYY-MM as a readable month string. */
export function formatYearMonth(yearMonth: string): string {
    const [year, month] = yearMonth.split("-");
    const date = new Date(parseInt(year), parseInt(month) - 1);
    return date.toLocaleDateString("en-US", { year: "numeric", month: "long" });
}

/** Get the previous YYYY-MM. */
export function prevYearMonth(yearMonth: string): string {
    const [year, month] = yearMonth.split("-").map(Number);
    const date = new Date(year, month - 2);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/** Get the next YYYY-MM. */
export function nextYearMonth(yearMonth: string): string {
    const [year, month] = yearMonth.split("-").map(Number);
    const date = new Date(year, month);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/** Compare two YYYY-MM strings. Returns "past", "current", or "future" relative to the current month. */
export function monthTense(yearMonth: string): "past" | "current" | "future" {
    const current = currentYearMonth();
    if (yearMonth < current) return "past";
    if (yearMonth === current) return "current";
    return "future";
}

const MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

export interface MoneyFormat {
    /** Show the cents. When false, round to whole dollars. */
    cents?: boolean;
    /** "auto" puts a minus sign before a negative value. "always" also puts a plus sign before a positive value. */
    sign?: "auto" | "always";
}

/**
 * Format an amount in millionths of a dollar, such as "$1,234.56" or "−$12.00".
 *
 * The function rounds before it looks at the sign, so a very small negative amount shows as "$0.00" and
 * never as "−$0.00". The minus sign is U+2212, which has the same width as a digit.
 */
export function formatMoney(millionths: number, { cents = true, sign = "auto" }: MoneyFormat = {}): string {
    const unit = cents ? 10_000 : 1_000_000;
    // Round half away from zero, so that a negative amount rounds the same as its positive amount.
    const units = Math.sign(millionths) * Math.round(Math.abs(millionths) / unit);
    const dollars = Math.abs(units) / (cents ? 100 : 1);
    const digits = cents ? 2 : 0;
    const text = dollars.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    if (units < 0) return `−$${text}`;
    if (units > 0 && sign === "always") return `+$${text}`;
    return `$${text}`;
}

function splitYearMonth(yearMonth: string): [number, number] {
    const [year, month] = yearMonth.split("-").map(Number);
    return [year, month];
}

/** Format YYYY-MM as the short month name and the year, such as "Nov 2026". */
export function formatMonthShort(yearMonth: string): string {
    const [year, month] = splitYearMonth(yearMonth);
    return `${MONTH_NAMES[month - 1].slice(0, 3)} ${year}`;
}

/** Format YYYY-MM as the full month name with no year, such as "November". */
export function formatMonthName(yearMonth: string): string {
    return MONTH_NAMES[splitYearMonth(yearMonth)[1] - 1];
}

/** Format YYYY-MM-DD as the short month name and the day, such as "Nov 7". */
export function formatDayShort(date: string): string {
    const [, month, day] = date.split("-").map(Number);
    return `${MONTH_NAMES[month - 1].slice(0, 3)} ${day}`;
}

/** Add a number of months to YYYY-MM. A negative number goes back. */
export function addMonths(yearMonth: string, count: number): string {
    const [year, month] = splitYearMonth(yearMonth);
    const ordinal = year * 12 + (month - 1) + count;
    return `${Math.floor(ordinal / 12)}-${String((ordinal % 12) + 1).padStart(2, "0")}`;
}
