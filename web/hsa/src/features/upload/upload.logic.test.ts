import { describe, expect, it } from "vitest";
import type { AnalyzedEntry, ReceiptLimits } from "../../types";
import type { RowRules } from "../ledger/ledger.logic";
import { acceptText, entryProblem, fileProblem, formatBytes } from "./upload.logic";

const RULES: RowRules = {
    patients: ["ALEX", "UNKNOWN"],
    categories: ["Medical"],
    reimbursedValues: ["Yes", "No"],
    receiptUriPrefix: "s3://bucket/receipts/",
    maxTextLengths: { provider: 200, description: 500, notes: 1000 },
};

const LIMITS: ReceiptLimits = {
    maxReceiptBytes: 10 * 1024 * 1024,
    contentTypes: ["application/pdf", "image/jpeg", "image/png"],
    earliestEligibleDate: "2024-01-01",
};

function entry(fields: Partial<AnalyzedEntry> = {}): AnalyzedEntry {
    return {
        serviceDate: "2026-01-10",
        paymentDate: "",
        provider: "Dr Smith",
        patient: "ALEX",
        category: "Medical",
        description: "Visit",
        amount: "25.00",
        ...fields,
    };
}

describe("entryProblem", () => {
    it("accepts a full entry", () => {
        for (const field of ["serviceDate", "provider", "amount", "patient"] as const) {
            expect(entryProblem(entry(), field, RULES, "2024-01-01")).toBeNull();
        }
    });

    it("needs a provider and an amount", () => {
        expect(entryProblem(entry({ provider: " " }), "provider", RULES, "2024-01-01")).toBe("Enter the provider");
        expect(entryProblem(entry({ amount: "" }), "amount", RULES, "2024-01-01")).toBe("Enter the amount");
    });

    it("needs a service date or a payment date", () => {
        const noDates = entry({ serviceDate: "", paymentDate: "" });
        expect(entryProblem(noDates, "serviceDate", RULES, "2024-01-01")).toBe(
            "Enter the service date or the payment date",
        );
        expect(
            entryProblem(entry({ serviceDate: "", paymentDate: "2026-02-01" }), "serviceDate", RULES, "2024-01-01"),
        ).toBeNull();
    });

    it("refuses a date before the HSA account opened", () => {
        expect(entryProblem(entry({ serviceDate: "2023-12-31" }), "serviceDate", RULES, "2024-01-01")).toContain(
            "before the HSA account opened",
        );
    });

    it("checks the format of each field with the ledger rules", () => {
        expect(entryProblem(entry({ amount: "1.234" }), "amount", RULES, "2024-01-01")).not.toBeNull();
        expect(entryProblem(entry({ patient: "BOB" }), "patient", RULES, "2024-01-01")).not.toBeNull();
    });
});

describe("fileProblem", () => {
    it("accepts a file of an accepted type and size", () => {
        expect(fileProblem({ type: "image/png", size: 1000 }, LIMITS)).toBeNull();
    });

    it("refuses another type, an empty file, and a file over the limit", () => {
        expect(fileProblem({ type: "text/plain", size: 1000 }, LIMITS)).toContain("accepts only");
        expect(fileProblem({ type: "application/pdf", size: 0 }, LIMITS)).toBe("The file is empty.");
        expect(fileProblem({ type: "application/pdf", size: LIMITS.maxReceiptBytes + 1 }, LIMITS)).toContain(
            "larger than 10 MB",
        );
    });
});

describe("acceptText and formatBytes", () => {
    it("lists the types and the limit", () => {
        expect(acceptText(LIMITS)).toBe("PDF, JPEG, or PNG, up to 10 MB");
    });

    it("formats sizes", () => {
        expect(formatBytes(500)).toBe("500 B");
        expect(formatBytes(188_416)).toBe("184 KB");
        expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.5 MB");
    });
});
