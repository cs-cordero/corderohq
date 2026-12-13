import { describe, expect, it } from "vitest";
import { summaryText } from "./drift.logic";

describe("summaryText", () => {
    it("counts the receipts and the rows", () => {
        expect(summaryText({ receiptCount: 1214, rowCount: 1 })).toBe(
            "Checked 1,214 stored receipts against 1 ledger row.",
        );
    });
});
