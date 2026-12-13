import { describe, expect, it } from "vitest";
import type { LedgerRow } from "../../types";
import {
    changeCount,
    csvFilename,
    fieldProblem,
    formatAmount,
    newRow,
    placeServerErrors,
    receiptKey,
    reimbursableTotal,
    type RowRules,
    toCsv,
    toWorkRows,
    visibleRows,
} from "./ledger.logic";

const RULES: RowRules = {
    patients: ["ALEX", "SAM", "UNKNOWN"],
    categories: ["Medical", "Dental"],
    reimbursedValues: ["Yes", "No"],
    receiptUriPrefix: "s3://bucket/receipts/",
    maxTextLengths: { provider: 200, description: 500, notes: 10 },
};

function row(id: number, fields: Partial<LedgerRow> = {}): LedgerRow {
    return {
        id,
        serviceDate: "2026-01-10",
        paymentDate: "",
        provider: "Dr Smith",
        patient: "ALEX",
        category: "Medical",
        description: "Visit",
        amount: "25.00",
        receiptS3Uri: "s3://bucket/receipts/2026/a.pdf",
        reimbursed: "No",
        created: "2026-01-11",
        notes: "",
        dup: "",
        ...fields,
    };
}

describe("fieldProblem", () => {
    it("accepts an empty date and a real date, and refuses a false date", () => {
        expect(fieldProblem("serviceDate", "", RULES)).toBeNull();
        expect(fieldProblem("serviceDate", "2026-02-28", RULES)).toBeNull();
        expect(fieldProblem("serviceDate", "2026-02-30", RULES)).not.toBeNull();
        expect(fieldProblem("created", "2/3/2026", RULES)).not.toBeNull();
    });

    it("accepts an amount with at most 2 decimals", () => {
        expect(fieldProblem("amount", "-12.5", RULES)).toBeNull();
        expect(fieldProblem("amount", "12.345", RULES)).not.toBeNull();
        expect(fieldProblem("amount", "$12", RULES)).not.toBeNull();
    });

    it("accepts only the values of the lists", () => {
        expect(fieldProblem("patient", "SAM", RULES)).toBeNull();
        expect(fieldProblem("patient", "", RULES)).not.toBeNull();
        expect(fieldProblem("category", "", RULES)).toBeNull();
        expect(fieldProblem("category", "Vision", RULES)).not.toBeNull();
        expect(fieldProblem("reimbursed", "Maybe", RULES)).not.toBeNull();
    });

    it("accepts only a receipt URI of this bucket", () => {
        expect(fieldProblem("receiptS3Uri", "s3://bucket/receipts/2026/a.pdf", RULES)).toBeNull();
        expect(fieldProblem("receiptS3Uri", "s3://other/receipts/a.pdf", RULES)).not.toBeNull();
        expect(fieldProblem("receiptS3Uri", "s3://bucket/receipts/../ledger/x.csv", RULES)).not.toBeNull();
    });

    it("counts the text limit in code points, as the server does", () => {
        expect(fieldProblem("notes", "😀".repeat(10), RULES)).toBeNull();
        expect(fieldProblem("notes", "a".repeat(11), RULES)).not.toBeNull();
    });

    it("refuses a line break", () => {
        expect(fieldProblem("description", "two\nlines", RULES)).not.toBeNull();
    });
});

describe("changeCount", () => {
    it("counts each changed cell, each new row, and each deleted row", () => {
        const saved = [row(1), row(2), row(3)];
        const work = toWorkRows(saved).filter((r) => r.id !== 3);
        work[0] = { ...work[0], amount: "30.00", notes: "Paid" };
        work.unshift(newRow("new-0", RULES));

        expect(changeCount(saved, work)).toBe(4);
    });

    it("is zero when an edit goes back to the saved value", () => {
        const saved = [row(1)];
        const work = toWorkRows(saved).map((r) => ({ ...r, amount: "25.00" }));

        expect(changeCount(saved, work)).toBe(0);
    });
});

describe("visibleRows", () => {
    const rows = toWorkRows([
        row(1, { serviceDate: "2026-03-01", provider: "Zeta" }),
        row(2, { serviceDate: "", paymentDate: "2026-05-01", provider: "Alpha", patient: "SAM" }),
        row(3, { serviceDate: "2026-04-01", provider: "Mid", notes: "follow up" }),
    ]);

    it("sorts by the sort date: the service date, else the payment date", () => {
        const shown = visibleRows(rows, {}, "", { key: "sortDate", direction: "desc" });

        expect(shown.map((r) => r.id)).toEqual([2, 3, 1]);
    });

    it("matches a select filter exactly and a text filter in part", () => {
        expect(visibleRows(rows, { patient: "SAM" }, "", { key: "id", direction: "asc" }).map((r) => r.id)).toEqual([
            2,
        ]);
        expect(visibleRows(rows, { provider: "ze" }, "", { key: "id", direction: "asc" }).map((r) => r.id)).toEqual([
            1,
        ]);
    });

    it("searches the notes too", () => {
        expect(visibleRows(rows, {}, "FOLLOW", { key: "id", direction: "asc" }).map((r) => r.id)).toEqual([3]);
    });

    it("keeps a new row at the top, whatever the filters", () => {
        const shown = visibleRows([...rows, newRow("new-0", RULES)], { provider: "nothing" }, "", {
            key: "id",
            direction: "asc",
        });

        expect(shown.map((r) => r.key)).toEqual(["new-0"]);
    });
});

describe("reimbursableTotal and formatAmount", () => {
    it("adds the amounts that are not reimbursed, in cents", () => {
        const rows = [
            row(1, { amount: "0.10" }),
            row(2, { amount: "0.20" }),
            row(3, { amount: "5", reimbursed: "Yes" }),
        ];

        expect(reimbursableTotal(rows)).toBe("$0.30");
    });

    it("formats a negative amount and a large amount", () => {
        expect(formatAmount("-12.5")).toBe("−$12.50");
        expect(formatAmount("1234")).toBe("$1,234.00");
        expect(formatAmount("abc")).toBe("");
    });
});

describe("toCsv", () => {
    it("writes the headers of the S3 file and quotes a cell with a comma", () => {
        const csv = toCsv([row(1, { description: 'Crown, "gold"' })]);
        const [header, line] = csv.split("\r\n");

        expect(header.startsWith("Id,Service Date,Payment Date,Vendor/Provider")).toBe(true);
        expect(line).toContain('"Crown, ""gold"""');
    });
});

describe("csvFilename", () => {
    it("adds the local date and time to the name", () => {
        expect(csvFilename(new Date(2026, 0, 5, 9, 7))).toBe("hsa-ledger-2026-01-05-0907.csv");
    });
});

describe("placeServerErrors", () => {
    it("puts each problem on the cell of the row that was sent", () => {
        const sent = toWorkRows([row(1), row(2)]);
        const errors = [
            { row: 1, id: 2, field: "amount", message: "Use a number" },
            { row: 0, id: 1, field: "id", message: "No ledger row has this ID. Reload the ledger." },
        ];

        const { cells, general } = placeServerErrors(errors, sent);

        expect(cells.get("2:amount")).toBe("Use a number");
        expect(general).toEqual(["No ledger row has this ID. Reload the ledger."]);
    });
});

describe("receiptKey", () => {
    it("returns the key after the bucket", () => {
        expect(receiptKey("s3://bucket/receipts/2026/a.pdf", RULES)).toBe("receipts/2026/a.pdf");
    });
});
