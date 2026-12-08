import { describe, expect, it } from "vitest";
import type { SummaryCategory } from "../../types";
import { spentPercent, sumRows } from "./summary.logic";

describe("spentPercent", () => {
    it("rounds to a whole percent", () => {
        expect(spentPercent(300, 100)).toBe(33);
        expect(spentPercent(100, 150)).toBe(150);
    });

    it("gives 0 for a budget of zero", () => {
        expect(spentPercent(0, 50)).toBe(0);
    });
});

describe("sumRows", () => {
    it("adds the rows of a group", () => {
        const row = (budgeted: number, actual: number): SummaryCategory => ({
            categoryId: "x",
            name: "x",
            historicalName: null,
            budgeted,
            actual,
            delta: budgeted - actual,
        });
        expect(sumRows([row(100, 40), row(50, 70)])).toEqual({ budgeted: 150, actual: 110, delta: 40 });
        expect(sumRows([])).toEqual({ budgeted: 0, actual: 0, delta: 0 });
    });
});
