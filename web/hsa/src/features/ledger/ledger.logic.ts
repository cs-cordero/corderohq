import type { FieldError, Ledger, LedgerRow, LedgerRowEdit } from "../../types";

/** The fields of a row that the page can change. The server sets `id` and `dup`. */
export type EditableField =
    | "serviceDate"
    | "paymentDate"
    | "provider"
    | "patient"
    | "category"
    | "description"
    | "amount"
    | "receiptS3Uri"
    | "reimbursed"
    | "created"
    | "notes";

export const EDITABLE_FIELDS: readonly EditableField[] = [
    "serviceDate",
    "paymentDate",
    "provider",
    "patient",
    "category",
    "description",
    "amount",
    "receiptS3Uri",
    "reimbursed",
    "created",
    "notes",
];

export function isEditableField(key: string): key is EditableField {
    return (EDITABLE_FIELDS as readonly string[]).includes(key);
}

// The name of each field in the API and in a problem of a save.
const _API_FIELD: Record<EditableField, string> = {
    serviceDate: "service_date",
    paymentDate: "payment_date",
    provider: "provider",
    patient: "patient",
    category: "category",
    description: "description",
    amount: "amount",
    receiptS3Uri: "receipt_s3_uri",
    reimbursed: "reimbursed",
    created: "created",
    notes: "notes",
};

/** A row of the page. `key` stays the same while the row is on the page. A new row has no id yet. */
export type WorkRow = LedgerRowEdit & { key: string; dup: string };

export type ColumnKind =
    "id" | "derived" | "date" | "text" | "money" | "patient" | "category" | "reimbursed" | "link" | "dup";

export type ColumnKey = EditableField | "id" | "sortDate" | "receipt" | "dup";

export interface Column {
    key: ColumnKey;
    label: string;
    kind: ColumnKind;
    /** The width in pixels. */
    width: number;
}

// The columns of the table, in the order of the CSV, with the derived Sort date and the receipt link added.
export const COLUMNS: readonly Column[] = [
    { key: "id", label: "Id", kind: "id", width: 64 },
    { key: "sortDate", label: "Sort date", kind: "derived", width: 112 },
    { key: "serviceDate", label: "Service date", kind: "date", width: 128 },
    { key: "paymentDate", label: "Payment date", kind: "date", width: 128 },
    { key: "provider", label: "Vendor/Provider", kind: "text", width: 210 },
    { key: "patient", label: "Patient/For", kind: "patient", width: 124 },
    { key: "category", label: "Category", kind: "category", width: 140 },
    { key: "description", label: "Description", kind: "text", width: 280 },
    { key: "amount", label: "Amount", kind: "money", width: 116 },
    { key: "receiptS3Uri", label: "Receipt S3 URI", kind: "text", width: 320 },
    { key: "receipt", label: "Receipt", kind: "link", width: 84 },
    { key: "reimbursed", label: "Reimbursed", kind: "reimbursed", width: 112 },
    { key: "created", label: "Created", kind: "date", width: 120 },
    { key: "notes", label: "Notes", kind: "text", width: 220 },
    { key: "dup", label: "Dup. %", kind: "dup", width: 84 },
];

/** The kinds that the page edits with a select, and that a filter matches exactly. */
export function isSelectKind(kind: ColumnKind): kind is "patient" | "category" | "reimbursed" {
    return kind === "patient" || kind === "category" || kind === "reimbursed";
}

export function isNumberKind(kind: ColumnKind): boolean {
    return kind === "money" || kind === "id" || kind === "dup";
}

/** The values that a field can have. They come from the server, which checks the same rules on a save. */
export interface RowRules {
    patients: readonly string[];
    categories: readonly string[];
    reimbursedValues: readonly string[];
    receiptUriPrefix: string;
    maxTextLengths: Readonly<Record<string, number>>;
}

export function rulesOf(ledger: Ledger): RowRules {
    return {
        patients: ledger.patients,
        categories: ledger.categories,
        reimbursedValues: ledger.reimbursedValues,
        receiptUriPrefix: ledger.receiptUriPrefix,
        maxTextLengths: ledger.maxTextLengths,
    };
}

const _DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const _AMOUNT_PATTERN = /^-?\d+(\.\d{1,2})?$/;

function hasControlCharacter(value: string): boolean {
    for (const character of value) {
        const code = character.charCodeAt(0);
        if (code < 0x20 || code === 0x7f) return true;
    }
    return false;
}

function isRealDate(value: string): boolean {
    if (!_DATE_PATTERN.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** True for the URI of a receipt in the bucket of this stage. */
export function isReceiptUri(value: string, rules: RowRules): boolean {
    return value.startsWith(rules.receiptUriPrefix) && !value.split("/").includes("..");
}

/**
 * Return the problem with one value, or null. These are the rules of `check_field` on the server. The server
 * removes the outer spaces before it checks a value, so this does too.
 */
export function fieldProblem(field: EditableField, raw: string, rules: RowRules): string | null {
    const value = raw.trim();
    if (hasControlCharacter(value)) return "The value has a line break or another control character";
    switch (field) {
        case "serviceDate":
        case "paymentDate":
        case "created":
            return value === "" || isRealDate(value) ? null : "Use a real date in the form YYYY-MM-DD";
        case "amount":
            return value === "" || _AMOUNT_PATTERN.test(value) ? null : "Use a number with at most 2 decimals";
        case "patient":
            return rules.patients.includes(value) ? null : `Use one of: ${rules.patients.join(", ")}`;
        case "category":
            return value === "" || rules.categories.includes(value)
                ? null
                : `Use one of: ${rules.categories.join(", ")}, or leave it empty`;
        case "reimbursed":
            return rules.reimbursedValues.includes(value) ? null : "Use Yes or No";
        case "receiptS3Uri":
            return value === "" || isReceiptUri(value, rules) ? null : "Use a receipt URI of this ledger's bucket";
        case "provider":
        case "description":
        case "notes": {
            const limit = rules.maxTextLengths[_API_FIELD[field]];
            // The server counts code points, so an emoji counts as one character.
            return limit !== undefined && [...value].length > limit ? `Use at most ${limit} characters` : null;
        }
    }
}

export function toWorkRows(rows: readonly LedgerRow[]): WorkRow[] {
    return rows.map((row) => ({ ...row, key: String(row.id) }));
}

/** A new row. The server gives it the next id, and today as the Created date if that date is empty. */
export function newRow(key: string, rules: RowRules): WorkRow {
    return {
        key,
        id: null,
        serviceDate: "",
        paymentDate: "",
        provider: "",
        patient: rules.patients.includes("UNKNOWN") ? "UNKNOWN" : (rules.patients[0] ?? ""),
        category: "",
        description: "",
        amount: "",
        receiptS3Uri: "",
        reimbursed: "No",
        created: "",
        notes: "",
        dup: "",
    };
}

/** The date that the Sort date column shows: the service date, or else the payment date. */
export function sortDate(row: Pick<LedgerRow, "serviceDate" | "paymentDate">): string {
    return row.serviceDate || row.paymentDate;
}

/** True if a field of a saved row differs from its saved value. A new row has no changed cells. */
export function isChanged(saved: ReadonlyMap<number, LedgerRow>, row: WorkRow, field: EditableField): boolean {
    if (row.id === null) return false;
    const old = saved.get(row.id);
    return old !== undefined && old[field] !== row[field];
}

/** The count of the save bar: each changed cell, each new row, and each deleted row. */
export function changeCount(saved: readonly LedgerRow[], rows: readonly WorkRow[]): number {
    const byId = new Map(saved.map((row) => [row.id, row]));
    const kept = new Set<number>();
    let count = 0;
    for (const row of rows) {
        if (row.id === null) {
            count += 1;
            continue;
        }
        kept.add(row.id);
        count += EDITABLE_FIELDS.filter((field) => isChanged(byId, row, field)).length;
    }
    return count + saved.filter((row) => !kept.has(row.id)).length;
}

export type SortDirection = "asc" | "desc";

export interface SortState {
    key: ColumnKey;
    direction: SortDirection;
}

export type Filters = Partial<Record<ColumnKey, string>>;

function columnValue(row: WorkRow, key: ColumnKey): string {
    if (key === "sortDate") return sortDate(row);
    if (key === "receipt") return row.receiptS3Uri;
    if (key === "id") return row.id === null ? "" : String(row.id);
    return row[key];
}

/** True if a row matches every column filter and the search. */
export function matchesRow(row: WorkRow, filters: Filters, query: string): boolean {
    for (const column of COLUMNS) {
        const filter = (filters[column.key] ?? "").trim();
        if (!filter) continue;
        const value = columnValue(row, column.key);
        if (isSelectKind(column.kind) ? value !== filter : !value.toLowerCase().includes(filter.toLowerCase())) {
            return false;
        }
    }
    const search = query.trim().toLowerCase();
    if (!search) return true;
    const text = [row.provider, row.description, row.notes, row.patient, row.category, row.serviceDate, row.paymentDate]
        .join(" ")
        .toLowerCase();
    return text.includes(search);
}

function sortKeyOf(row: WorkRow, sort: SortState): string | number {
    const column = COLUMNS.find((c) => c.key === sort.key);
    const value = columnValue(row, sort.key);
    if (column && isNumberKind(column.kind)) {
        const number = Number.parseFloat(value);
        return Number.isNaN(number) ? 0 : number;
    }
    return value.toLowerCase();
}

/** The rows that the page shows: the new rows first, then the rows that match, in the order of the sort. */
export function visibleRows(rows: readonly WorkRow[], filters: Filters, query: string, sort: SortState): WorkRow[] {
    const factor = sort.direction === "asc" ? 1 : -1;
    const shown = rows.filter((row) => row.id === null || matchesRow(row, filters, query));
    return shown.sort((a, b) => {
        if ((a.id === null) !== (b.id === null)) return a.id === null ? -1 : 1;
        const x = sortKeyOf(a, sort);
        const y = sortKeyOf(b, sort);
        return (x < y ? -1 : x > y ? 1 : 0) * factor;
    });
}

function toCents(amount: string): number | null {
    const value = amount.trim();
    if (!_AMOUNT_PATTERN.test(value)) return null;
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = value.replace("-", "").split(".");
    const cents = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
    return negative ? -cents : cents;
}

/** Format an amount of the ledger as money, such as "$1,234.50". An amount that is not valid gives "". */
export function formatAmount(amount: string): string {
    const cents = toCents(amount);
    if (cents === null) return "";
    const text = (Math.abs(cents) / 100).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    return `${cents < 0 ? "−" : ""}$${text}`;
}

/** The sum of the amounts that are not reimbursed yet, the same rule as the server. */
export function reimbursableTotal(rows: readonly Pick<LedgerRow, "amount" | "reimbursed">[]): string {
    let cents = 0;
    for (const row of rows) {
        const value = toCents(row.amount);
        if (row.reimbursed === "No" && value !== null) cents += value;
    }
    return formatAmount((cents / 100).toFixed(2));
}

// The headers of the ledger CSV on S3.
const _CSV_HEADERS = [
    "Id",
    "Service Date",
    "Payment Date",
    "Vendor/Provider",
    "Patient/For",
    "Category",
    "Description",
    "Amount",
    "Receipt S3 URI",
    "Reimbursed",
    "Creation Date",
    "Notes",
    "Prob. of Duplicate",
];

function csvCell(value: string): string {
    return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The saved ledger as a CSV file, with the columns of the file on S3. */
export function toCsv(rows: readonly LedgerRow[]): string {
    const lines = rows.map((row) =>
        [
            String(row.id),
            row.serviceDate,
            row.paymentDate,
            row.provider,
            row.patient,
            row.category,
            row.description,
            row.amount,
            row.receiptS3Uri,
            row.reimbursed,
            row.created,
            row.notes,
            row.dup,
        ]
            .map(csvCell)
            .join(","),
    );
    return [_CSV_HEADERS.join(","), ...lines].join("\r\n") + "\r\n";
}

/** The name of a downloaded CSV, with the local date and time, such as "hsa-ledger-2026-12-13-1430.csv". */
export function csvFilename(now: Date): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    return `hsa-ledger-${date}-${pad(now.getHours())}${pad(now.getMinutes())}.csv`;
}

/** The key of a cell in a map of problems. */
export function cellKey(rowKey: string, field: EditableField): string {
    return `${rowKey}:${field}`;
}

const _FIELD_OF_API = new Map<string, EditableField>(EDITABLE_FIELDS.map((field) => [_API_FIELD[field], field]));

/**
 * Put the problems of a refused save on their cells. `sent` is the list of rows of the save, in its order. A
 * problem that belongs to no cell, such as a changed id, goes to `general`.
 */
export function placeServerErrors(
    errors: readonly FieldError[],
    sent: readonly WorkRow[],
): { cells: Map<string, string>; general: string[] } {
    const cells = new Map<string, string>();
    const general: string[] = [];
    for (const error of errors) {
        const row = sent[error.row];
        const field = _FIELD_OF_API.get(error.field);
        if (row && field) cells.set(cellKey(row.key, field), error.message);
        else general.push(error.message);
    }
    return { cells, general };
}

/** The receipt key of a receipt URI: the part after the bucket. */
export function receiptKey(uri: string, rules: RowRules): string {
    const bucketPrefix = rules.receiptUriPrefix.slice(0, rules.receiptUriPrefix.length - "receipts/".length);
    return uri.slice(bucketPrefix.length);
}

/** A patient name of the ledger as the page shows it, such as "Alex" for "ALEX". */
export function patientLabel(value: string): string {
    return value ? value.charAt(0) + value.slice(1).toLowerCase() : "";
}
