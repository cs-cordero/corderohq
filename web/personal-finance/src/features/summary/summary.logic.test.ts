import { describe, expect, it } from "vitest";
import type { BudgetTarget, SummaryCategory } from "../../types";
import { carryMarker, spentPercent, sumRows } from "./summary.logic";

function target(fields: Partial<BudgetTarget>): BudgetTarget {
    return { yearMonth: "2026-11", categoryId: "groceries", carriedAmount: 0, ...fields };
}

describe("carryMarker", () => {
    it("shows the pin for a pinned amount, also in a future month", () => {
        expect(carryMarker(target({ pinnedAmount: 5 }), undefined, false)).toBe("pin");
        expect(carryMarker(target({ pinnedAmount: 5, inherited: false }), undefined, true)).toBe("pin");
    });

    it("shows the arrow for a future month that holds its own carried amount", () => {
        expect(carryMarker(target({ inherited: false }), undefined, true)).toBe("arrow");
        expect(carryMarker(target({ inherited: true }), undefined, true)).toBeNull();
    });

    it("shows the arrow for a past month whose carried amount differs from the month before", () => {
        const previous = target({ yearMonth: "2026-10", carriedAmount: 100 });
        expect(carryMarker(target({ carriedAmount: 200 }), previous, false)).toBe("arrow");
        expect(carryMarker(target({ carriedAmount: 100 }), previous, false)).toBeNull();
    });

    it("shows no marker when the month before has no row, or the month has no target", () => {
        expect(carryMarker(target({ carriedAmount: 200 }), undefined, false)).toBeNull();
        expect(carryMarker(undefined, undefined, false)).toBeNull();
    });
});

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
