import type { AnalyzedEntry, ReceiptLimits } from "../../types";
import { type EditableField, fieldProblem, type RowRules } from "../ledger/ledger.logic";

/** An entry of the review. `key` stays the same while the entry is on the page. */
export type ReviewEntry = AnalyzedEntry & { key: string };

export type EntryField = keyof AnalyzedEntry & EditableField;

export interface EntryColumn {
    field: EntryField;
    label: string;
    kind: "date" | "text" | "money" | "patient" | "category";
}

export const ENTRY_COLUMNS: readonly EntryColumn[] = [
    { field: "serviceDate", label: "Service date", kind: "date" },
    { field: "paymentDate", label: "Payment date", kind: "date" },
    { field: "provider", label: "Provider", kind: "text" },
    { field: "patient", label: "Patient", kind: "patient" },
    { field: "category", label: "Category", kind: "category" },
    { field: "description", label: "Description", kind: "text" },
    { field: "amount", label: "Amount", kind: "money" },
];

export function toReviewEntries(entries: readonly AnalyzedEntry[]): ReviewEntry[] {
    return entries.map((entry, index) => ({ ...entry, key: `entry-${index}` }));
}

/**
 * Return the problem of one field of an entry, or null. These are the rules of the commit route on the server: the
 * rules of each ledger field, a provider, an amount, a date, and a date that is not before the HSA account opened.
 * The problem of a missing date goes on the service date.
 */
export function entryProblem(
    entry: AnalyzedEntry,
    field: EntryField,
    rules: RowRules,
    earliestEligibleDate: string,
): string | null {
    const value = entry[field].trim();
    const formatProblem = fieldProblem(field, value, rules);
    if (formatProblem) return formatProblem;
    if (field === "provider" && !value) return "Enter the provider";
    if (field === "amount" && !value) return "Enter the amount";
    if (field === "serviceDate") {
        const effective = entry.serviceDate.trim() || entry.paymentDate.trim();
        if (!effective) return "Enter the service date or the payment date";
        if (fieldProblem("serviceDate", effective, rules) === null && effective < earliestEligibleDate) {
            return `The date is before the HSA account opened (${earliestEligibleDate})`;
        }
    }
    return null;
}

const _TYPE_NAMES: Record<string, string> = {
    "application/pdf": "PDF",
    "image/jpeg": "JPEG",
    "image/png": "PNG",
    "image/gif": "GIF",
    "image/webp": "WebP",
};

/** The file types and the size limit, for the drop area, such as "PDF, JPEG, or PNG, up to 10 MB". */
export function acceptText(limits: ReceiptLimits): string {
    const names = limits.contentTypes.map((type) => _TYPE_NAMES[type] ?? type);
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}` : names.join("");
    return `${list}, up to ${formatBytes(limits.maxReceiptBytes)}`;
}

/** The problem of a chosen file, or null. The server checks the same type and size. */
export function fileProblem(file: { type: string; size: number }, limits: ReceiptLimits): string | null {
    if (!limits.contentTypes.includes(file.type)) return `The app accepts only ${acceptText(limits)}.`;
    if (file.size < 1) return "The file is empty.";
    if (file.size > limits.maxReceiptBytes) return `The file is larger than ${formatBytes(limits.maxReceiptBytes)}.`;
    return null;
}

/** A file size for the page, such as "184 KB" or "2.4 MB". */
export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    const megabytes = bytes / (1024 * 1024);
    return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(1)} MB`;
}

/** The count of the save bar, such as "2 entries to add". */
export function entryCountText(count: number): string {
    return count === 1 ? "1 entry to add" : `${count} entries to add`;
}
