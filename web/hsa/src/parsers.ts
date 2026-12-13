import {
    arrayOf,
    isObject,
    requireNumber,
    requireObject,
    requireString,
    stringArray,
} from "@corderohq/shared/validate";
import type {
    AnalyzedEntry,
    AnalyzeResult,
    CommitResult,
    DriftReport,
    FieldError,
    Ledger,
    LedgerRow,
    LedgerRowEdit,
    ReceiptLimits,
    Rejection,
    UploadTarget,
} from "./types";

// The API sends the fields of the ledger CSV in snake_case. The app uses camelCase.

export function parseLedgerRow(raw: unknown): LedgerRow {
    const obj = requireObject(raw, "LedgerRow");
    return {
        id: requireNumber(obj, "id", "LedgerRow"),
        serviceDate: requireString(obj, "service_date", "LedgerRow"),
        paymentDate: requireString(obj, "payment_date", "LedgerRow"),
        provider: requireString(obj, "provider", "LedgerRow"),
        patient: requireString(obj, "patient", "LedgerRow"),
        category: requireString(obj, "category", "LedgerRow"),
        description: requireString(obj, "description", "LedgerRow"),
        amount: requireString(obj, "amount", "LedgerRow"),
        receiptS3Uri: requireString(obj, "receipt_s3_uri", "LedgerRow"),
        reimbursed: requireString(obj, "reimbursed", "LedgerRow"),
        created: requireString(obj, "created", "LedgerRow"),
        notes: requireString(obj, "notes", "LedgerRow"),
        dup: requireString(obj, "dup", "LedgerRow"),
    };
}

/** The body of a row in a save of the ledger, in the field names of the API. */
export function ledgerRowBody(row: LedgerRowEdit): Record<string, string | number | null> {
    return {
        id: row.id,
        service_date: row.serviceDate,
        payment_date: row.paymentDate,
        provider: row.provider,
        patient: row.patient,
        category: row.category,
        description: row.description,
        amount: row.amount,
        receipt_s3_uri: row.receiptS3Uri,
        reimbursed: row.reimbursed,
        created: row.created,
        notes: row.notes,
    };
}

function parseLimits(raw: unknown): ReceiptLimits {
    const obj = requireObject(raw, "Ledger.limits");
    return {
        maxReceiptBytes: requireNumber(obj, "max_receipt_bytes", "Ledger.limits"),
        contentTypes: stringArray(obj.content_types, "Ledger.limits.content_types"),
        earliestEligibleDate: requireString(obj, "earliest_eligible_date", "Ledger.limits"),
    };
}

export function parseLedger(raw: unknown): Ledger {
    const obj = requireObject(raw, "Ledger");
    if (obj.etag !== null && typeof obj.etag !== "string") throw new Error("Ledger.etag must be a string or null");
    return {
        etag: obj.etag,
        rows: arrayOf(obj.rows, parseLedgerRow, "Ledger.rows"),
        reimbursableTotal: requireString(obj, "reimbursable_total", "Ledger"),
        patients: stringArray(obj.patients, "Ledger.patients"),
        categories: stringArray(obj.categories, "Ledger.categories"),
        reimbursedValues: stringArray(obj.reimbursed_values, "Ledger.reimbursed_values"),
        limits: parseLimits(obj.limits),
        receiptUriPrefix: requireString(obj, "receipt_uri_prefix", "Ledger"),
        maxTextLengths: parseNumberMap(obj.max_text_lengths, "Ledger.max_text_lengths"),
    };
}

function parseNumberMap(raw: unknown, label: string): Record<string, number> {
    const obj = requireObject(raw, label);
    const numbers: Record<string, number> = {};
    for (const [name, value] of Object.entries(obj)) {
        if (typeof value !== "number") throw new Error(`${label}.${name} must be a number`);
        numbers[name] = value;
    }
    return numbers;
}

function parseFieldError(raw: unknown): FieldError {
    const obj = requireObject(raw, "FieldError");
    if (obj.id !== null && typeof obj.id !== "number") throw new Error("FieldError.id must be a number or null");
    return {
        row: requireNumber(obj, "row", "FieldError"),
        id: obj.id,
        field: requireString(obj, "field", "FieldError"),
        message: requireString(obj, "message", "FieldError"),
    };
}

/** Read the problems from the body of a 400 of a save. Return null for a body of another shape. */
export function parseFieldErrors(body: string): FieldError[] | null {
    try {
        const raw: unknown = JSON.parse(body);
        if (!isObject(raw)) return null;
        return arrayOf(raw.errors, parseFieldError, "errors");
    } catch {
        return null;
    }
}

export function parseReceiptUrl(raw: unknown): string {
    return requireString(requireObject(raw, "ReceiptUrl"), "url", "ReceiptUrl");
}

export function parseDeleted(raw: unknown): string {
    return requireString(requireObject(raw, "Deleted"), "deleted", "Deleted");
}

export function parseUploadTarget(raw: unknown): UploadTarget {
    const obj = requireObject(raw, "UploadTarget");
    const fields = requireObject(obj.fields, "UploadTarget.fields");
    const strings: Record<string, string> = {};
    for (const [name, value] of Object.entries(fields)) {
        if (typeof value !== "string") throw new Error(`UploadTarget.fields.${name} must be a string`);
        strings[name] = value;
    }
    return {
        key: requireString(obj, "key", "UploadTarget"),
        url: requireString(obj, "url", "UploadTarget"),
        fields: strings,
    };
}

function parseAnalyzedEntry(raw: unknown): AnalyzedEntry {
    const obj = requireObject(raw, "AnalyzedEntry");
    return {
        serviceDate: requireString(obj, "service_date", "AnalyzedEntry"),
        paymentDate: requireString(obj, "payment_date", "AnalyzedEntry"),
        provider: requireString(obj, "provider", "AnalyzedEntry"),
        patient: requireString(obj, "patient", "AnalyzedEntry"),
        category: requireString(obj, "category", "AnalyzedEntry"),
        description: requireString(obj, "description", "AnalyzedEntry"),
        amount: requireString(obj, "amount", "AnalyzedEntry"),
    };
}

/** The body of an entry in a save from the upload review, in the field names of the API. */
export function analyzedEntryBody(entry: AnalyzedEntry): Record<string, string> {
    return {
        service_date: entry.serviceDate,
        payment_date: entry.paymentDate,
        provider: entry.provider,
        patient: entry.patient,
        category: entry.category,
        description: entry.description,
        amount: entry.amount,
    };
}

function parseRejection(raw: unknown): Rejection {
    const obj = requireObject(raw, "Rejection");
    return {
        filename: requireString(obj, "filename", "Rejection"),
        description: requireString(obj, "description", "Rejection"),
        reasoning: requireString(obj, "reasoning", "Rejection"),
    };
}

export function parseAnalyzeResult(raw: unknown): AnalyzeResult {
    const obj = requireObject(raw, "AnalyzeResult");
    if (typeof obj.receipt_s3_uri === "string") return { kind: "stored", receiptS3Uri: obj.receipt_s3_uri };
    return {
        kind: "review",
        uploadId: requireString(obj, "upload_id", "AnalyzeResult"),
        entries: arrayOf(obj.entries, parseAnalyzedEntry, "AnalyzeResult.entries"),
        rejections: arrayOf(obj.rejections, parseRejection, "AnalyzeResult.rejections"),
    };
}

export function parseCommitResult(raw: unknown): CommitResult {
    const obj = requireObject(raw, "CommitResult");
    return {
        added: requireNumber(obj, "added", "CommitResult"),
        receiptS3Uri: requireString(obj, "receipt_s3_uri", "CommitResult"),
    };
}

export function parseDriftReport(raw: unknown): DriftReport {
    const obj = requireObject(raw, "DriftReport");
    return {
        receiptCount: requireNumber(obj, "receipt_count", "DriftReport"),
        rowCount: requireNumber(obj, "row_count", "DriftReport"),
        orphaned: stringArray(obj.orphaned, "DriftReport.orphaned"),
        broken: arrayOf(obj.broken, parseLedgerRow, "DriftReport.broken"),
    };
}
