import { describe, expect, it } from "vitest";
import { ledgerRowBody, parseAnalyzeResult, parseFieldErrors, parseLedger } from "./parsers";

const ROW = {
    id: 3,
    service_date: "2026-01-10",
    payment_date: "",
    provider: "Dr Smith",
    patient: "ALEX",
    category: "Medical",
    description: "Visit",
    amount: "25.00",
    receipt_s3_uri: "s3://bucket/receipts/2026/a.pdf",
    reimbursed: "No",
    created: "2026-01-11",
    notes: "",
    dup: "",
};

const LEDGER = {
    etag: '"abc"',
    rows: [ROW],
    reimbursable_total: "25.00",
    patients: ["ALEX"],
    categories: ["Medical"],
    reimbursed_values: ["No", "Yes"],
    limits: { max_receipt_bytes: 10485760, content_types: ["application/pdf"], earliest_eligible_date: "2024-01-01" },
    receipt_uri_prefix: "s3://bucket/receipts/",
    max_text_lengths: { provider: 200, description: 500, notes: 1000 },
};

describe("parseLedger", () => {
    it("reads the snake_case fields of the API into camelCase", () => {
        const ledger = parseLedger(LEDGER);

        expect(ledger.rows[0].serviceDate).toBe("2026-01-10");
        expect(ledger.rows[0].receiptS3Uri).toBe("s3://bucket/receipts/2026/a.pdf");
        expect(ledger.reimbursableTotal).toBe("25.00");
        expect(ledger.limits.maxReceiptBytes).toBe(10485760);
    });

    it("accepts a null etag for a ledger that does not exist yet", () => {
        expect(parseLedger({ ...LEDGER, etag: null, rows: [] }).etag).toBeNull();
    });

    it("refuses a row with a missing field", () => {
        expect(() => parseLedger({ ...LEDGER, rows: [{ ...ROW, amount: undefined }] })).toThrow();
    });
});

describe("ledgerRowBody", () => {
    it("writes the field names of the API, with no dup", () => {
        const row = parseLedger(LEDGER).rows[0];

        const body = ledgerRowBody({ ...row, id: null });

        expect(body.id).toBeNull();
        expect(body.service_date).toBe("2026-01-10");
        expect("dup" in body).toBe(false);
    });
});

describe("parseAnalyzeResult", () => {
    it("reads a stored receipt", () => {
        expect(parseAnalyzeResult({ receipt_s3_uri: "s3://bucket/receipts/x.pdf" })).toEqual({
            kind: "stored",
            receiptS3Uri: "s3://bucket/receipts/x.pdf",
        });
    });

    it("reads the entries for the review", () => {
        const result = parseAnalyzeResult({
            upload_id: "0".repeat(32),
            entries: [{ ...ROW }],
            rejections: [{ filename: "a.pdf", description: "Toothpaste", reasoning: "Not medical" }],
        });

        expect(result.kind).toBe("review");
        if (result.kind === "review") {
            expect(result.entries[0].provider).toBe("Dr Smith");
            expect(result.rejections[0].reasoning).toBe("Not medical");
        }
    });
});

describe("parseFieldErrors", () => {
    it("reads the problems of a 400", () => {
        const body = JSON.stringify({ errors: [{ row: 0, id: 3, field: "amount", message: "Enter the amount" }] });

        expect(parseFieldErrors(body)).toEqual([{ row: 0, id: 3, field: "amount", message: "Enter the amount" }]);
    });

    it("returns null for a body of another shape", () => {
        expect(parseFieldErrors("No access to this app")).toBeNull();
        expect(parseFieldErrors(JSON.stringify({ error: "changed" }))).toBeNull();
    });
});
