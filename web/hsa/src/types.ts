/** One row of the ledger. Every value except the id stays a string, as it is in the CSV. */
export interface LedgerRow {
    id: number;
    serviceDate: string;
    paymentDate: string;
    provider: string;
    patient: string;
    category: string;
    description: string;
    amount: string;
    receiptS3Uri: string;
    reimbursed: string;
    created: string;
    notes: string;
    /** The duplicate score of the server. The page cannot change it. */
    dup: string;
}

/** A row in a save of the ledger. A row with a null id is a new row. The server sets `dup`. */
export type LedgerRowEdit = Omit<LedgerRow, "id" | "dup"> & { id: number | null };

/** The limits of a receipt file. The server checks the same limits. */
export interface ReceiptLimits {
    maxReceiptBytes: number;
    contentTypes: string[];
    /** The first date that the HSA covers, as YYYY-MM-DD. */
    earliestEligibleDate: string;
}

/** The ledger and the values that its fields can have. */
export interface Ledger {
    /** The version of the ledger file. A save sends it back, and the server refuses a save of an old version. */
    etag: string | null;
    rows: LedgerRow[];
    /** The sum of the amounts that are not reimbursed yet, with two decimals. */
    reimbursableTotal: string;
    patients: string[];
    categories: string[];
    reimbursedValues: string[];
    limits: ReceiptLimits;
    /** A receipt URI must start with this prefix: the receipts folder of the bucket of this stage. */
    receiptUriPrefix: string;
    /** The longest value of each free-text field, by the field name of the API. */
    maxTextLengths: Record<string, number>;
}

/** One problem of a save. `row` is the index of the row in the request. */
export interface FieldError {
    row: number;
    id: number | null;
    field: string;
    message: string;
}

/** The presigned POST for one upload to S3. */
export interface UploadTarget {
    key: string;
    url: string;
    fields: Record<string, string>;
}

/** One ledger entry that the analysis found in a receipt. The user reviews it before the save. */
export interface AnalyzedEntry {
    serviceDate: string;
    paymentDate: string;
    provider: string;
    patient: string;
    category: string;
    description: string;
    amount: string;
}

/** A part of a receipt that the analysis found not eligible. */
export interface Rejection {
    filename: string;
    description: string;
    reasoning: string;
}

/**
 * The result of the analysis of an upload. "review": the entries wait in pending/ for the review. "stored": the
 * receipt went to receipts/ with no analysis.
 */
export type AnalyzeResult =
    | { kind: "review"; uploadId: string; entries: AnalyzedEntry[]; rejections: Rejection[] }
    | { kind: "stored"; receiptS3Uri: string };

export interface CommitResult {
    added: number;
    receiptS3Uri: string;
}

/** The result of the drift detector: the receipts with no row, and the rows with no receipt. */
export interface DriftReport {
    receiptCount: number;
    rowCount: number;
    orphaned: string[];
    broken: LedgerRow[];
}
