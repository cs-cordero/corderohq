import { describe, expect, it } from "vitest";
import type { BudgetTarget } from "../../types";
import { carryMarker } from "./carryMarker";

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
