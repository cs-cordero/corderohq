import { formatMoney } from "../../format";
import type { AuditEntry, AuditUser } from "../../types";

/** The number of entries that the page loads first. */
export const DEFAULT_LIMIT = 10;
/** The largest number of entries that the server returns. */
export const MAX_LIMIT = 200;

/**
 * Read the "Show the last" field. Return a whole number from 1 to MAX_LIMIT, or null when the text is not a
 * number. A number out of the range goes to the nearest end of the range.
 */
export function parseLimit(text: string): number | null {
    const parsed = parseInt(text, 10);
    if (Number.isNaN(parsed)) return null;
    return Math.max(1, Math.min(MAX_LIMIT, parsed));
}

/**
 * One side of a {before, after} pair: an amount, or an income as its label and the net amount of one
 * payment. A recurring income also shows its end month.
 */
export function describeAuditValue(value: unknown): string {
    if (typeof value === "number") return formatMoney(value);
    if (typeof value !== "object" || value === null) return "none";
    const obj = value as Record<string, unknown>;
    if (typeof obj.gross === "number" && Array.isArray(obj.deductions)) {
        let deductions = 0;
        for (const d of obj.deductions) {
            const amount: unknown = typeof d === "object" && d !== null ? (d as { amount?: unknown }).amount : null;
            if (typeof amount === "number") deductions += amount;
        }
        const label = typeof obj.label === "string" ? `${obj.label}, ` : "";
        const end = typeof obj.endMonth === "string" ? `, ends ${obj.endMonth}` : "";
        return `${label}${formatMoney(obj.gross - deductions)} net per payment${end}`;
    }
    return "none";
}

/** The label of the income of an income entry: from the value after the change, else from the value before it. */
export function incomeLabelOf(entry: AuditEntry): string | null {
    for (const field of ["recurringIncome", "pinnedRecurringIncome", "oneTimeIncome"]) {
        const pair = entry.changes[field];
        if (typeof pair !== "object" || pair === null) continue;
        const { before, after } = pair as { before?: { label?: unknown }; after?: { label?: unknown } };
        const label = after?.label ?? before?.label;
        if (typeof label === "string") return label;
    }
    return null;
}

/** The changes of an entry as one line, such as "carriedAmount: $10.00 → $12.00". */
export function changesText(entry: AuditEntry): string {
    // A CATEGORY_HARD_DELETE entry has counts, not {before, after} pairs.
    if (entry.action === "CATEGORY_HARD_DELETE") {
        const c = entry.changes;
        const bits: string[] = [];
        if (typeof c.budgetRowsDeleted === "number") bits.push(`budget rows: ${c.budgetRowsDeleted}`);
        if (typeof c.transactionsDeleted === "number") bits.push(`transactions: ${c.transactionsDeleted}`);
        return bits.join(", ");
    }
    return Object.entries(entry.changes)
        .map(([field, value]) => {
            if (typeof value !== "object" || value === null) return `${field}: ${String(value)}`;
            const v = value as { before?: unknown; after?: unknown };
            return `${field}: ${describeAuditValue(v.before)} → ${describeAuditValue(v.after)}`;
        })
        .join(", ");
}

/** The user of an entry: the email, else the user name, else the sub. */
export function userLabel(user: AuditUser): string {
    return user.email || user.username || user.sub || "unknown";
}
