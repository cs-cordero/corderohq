import { describe, expect, it } from "vitest";
import type { AuditEntry } from "../../types";
import { changesText, describeAuditValue, incomeLabelOf, parseLimit, userLabel } from "./auditLog.logic";

const M = 1_000_000;

function auditEntry(fields: Partial<AuditEntry>): AuditEntry {
    return {
        sortId: "s1",
        changedAt: "2026-11-01T12:00:00Z",
        effectiveYearMonth: "2026-11",
        action: "UPDATE",
        explanation: "",
        user: { sub: "sub1", email: "", username: "" },
        override: false,
        changes: {},
        ...fields,
    };
}

describe("parseLimit", () => {
    it("reads a number, and keeps it in the range", () => {
        expect(parseLimit("25")).toBe(25);
        expect(parseLimit("0")).toBe(1);
        expect(parseLimit("999")).toBe(200);
        expect(parseLimit("abc")).toBeNull();
    });
});

describe("describeAuditValue", () => {
    it("shows an amount, an income, or none", () => {
        expect(describeAuditValue(12 * M)).toBe("$12.00");
        expect(
            describeAuditValue({
                label: "Salary",
                gross: 5000 * M,
                deductions: [{ amount: 1000 * M }],
                endMonth: "2027-01",
            }),
        ).toBe("Salary, $4,000.00 net per payment, ends 2027-01");
        expect(describeAuditValue(null)).toBe("none");
    });
});

describe("changesText", () => {
    it("shows each {before, after} pair", () => {
        const entry = auditEntry({ changes: { carriedAmount: { before: 10 * M, after: 12 * M } } });
        expect(changesText(entry)).toBe("carriedAmount: $10.00 → $12.00");
    });

    it("shows the counts of a hard delete", () => {
        const entry = auditEntry({
            action: "CATEGORY_HARD_DELETE",
            changes: { budgetRowsDeleted: 3, transactionsDeleted: 7, name: "Old" },
        });
        expect(changesText(entry)).toBe("budget rows: 3, transactions: 7");
    });
});

describe("labels", () => {
    it("finds the label of an income, after the change first", () => {
        const entry = auditEntry({
            changes: { recurringIncome: { before: { label: "Old pay" }, after: { label: "New pay" } } },
        });
        expect(incomeLabelOf(entry)).toBe("New pay");
        expect(incomeLabelOf(auditEntry({}))).toBeNull();
    });

    it("names the user", () => {
        expect(userLabel({ sub: "s", email: "you@example.com", username: "u" })).toBe("you@example.com");
        expect(userLabel({ sub: "s", email: "", username: "" })).toBe("s");
    });
});
