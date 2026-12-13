import { ApiError } from "@corderohq/shared/apiError";
import { getAccessToken } from "@corderohq/shared/auth";
import {
    analyzedEntryBody,
    ledgerRowBody,
    parseAnalyzeResult,
    parseCommitResult,
    parseDeleted,
    parseDriftReport,
    parseLedger,
    parseReceiptUrl,
    parseUploadTarget,
} from "./parsers";
import type { AnalyzedEntry, LedgerRowEdit, UploadTarget } from "./types";

const API_BASE = "/api";

async function request<T>(path: string, parse: (raw: unknown) => T, options: RequestInit = {}): Promise<T> {
    const token = await getAccessToken();
    const url = `${API_BASE}${path}`;
    const response = await fetch(url, {
        ...options,
        headers: { Authorization: `Bearer ${token}`, ...options.headers },
    });

    const text = await response.text();
    if (!response.ok) {
        throw new ApiError(text || `Request failed: ${response.status}`, response.status, url, text);
    }
    const raw: unknown = text ? JSON.parse(text) : undefined;
    return parse(raw);
}

function jsonBody(data: unknown): RequestInit {
    return { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
}

// The ledger. A save from an old version gets a 409, and a save with problems gets a 400 with the problems of
// every row. See `parseFieldErrors`.
export const fetchLedger = () => request("/ledger", parseLedger);
export const saveLedger = (etag: string | null, rows: LedgerRowEdit[]) =>
    request("/ledger", parseLedger, { method: "PUT", ...jsonBody({ etag, rows: rows.map(ledgerRowBody) }) });

// The stored receipts. The URL is a presigned GET with a short life.
export const fetchReceiptUrl = (key: string) => request(`/receipt?${new URLSearchParams({ key })}`, parseReceiptUrl);
export const deleteReceipt = (key: string) =>
    request(`/receipt?${new URLSearchParams({ key })}`, parseDeleted, { method: "DELETE" });

// The upload. The page asks for a presigned POST, sends the file straight to S3, and then asks for the analysis.
export const createUpload = (filename: string, contentType: string, size: number) =>
    request("/uploads", parseUploadTarget, {
        method: "POST",
        ...jsonBody({ filename, content_type: contentType, size }),
    });

/** Send one file to S3 with its presigned POST. S3 refuses a file of another type or a larger size. */
export async function uploadFile(target: UploadTarget, file: File): Promise<void> {
    const form = new FormData();
    for (const [name, value] of Object.entries(target.fields)) form.append(name, value);
    form.append("file", file);
    const response = await fetch(target.url, { method: "POST", body: form });
    if (!response.ok) {
        const text = await response.text();
        throw new ApiError(`The upload to S3 failed: ${response.status}`, response.status, target.url, text);
    }
}

export const analyzeUpload = (
    upload: { key: string; filename: string; contentType: string },
    mode: { forceStore?: boolean; storeOnly?: boolean } = {},
) =>
    request("/receipts/analyze", parseAnalyzeResult, {
        method: "POST",
        ...jsonBody({
            key: upload.key,
            filename: upload.filename,
            content_type: upload.contentType,
            force_store: mode.forceStore ?? false,
            store_only: mode.storeOnly ?? false,
        }),
    });

export const commitUpload = (uploadId: string, entries: AnalyzedEntry[]) =>
    request("/receipts/commit", parseCommitResult, {
        method: "POST",
        ...jsonBody({ upload_id: uploadId, entries: entries.map(analyzedEntryBody) }),
    });

// The drift detector.
export const fetchDrift = () => request("/drift", parseDriftReport);
