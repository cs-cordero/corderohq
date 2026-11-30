import type { CarryMarkerKind } from "../../components/CarryMarker";
import type { BudgetTarget, SummaryCategory } from "../../types";

/**
 * The marker of a category in a month. The API has no flag that tells if a month is dense, so the rule
 * uses the target of the month before:
 * - a pinned amount: the pin;
 * - a future month that holds its own carried amount: the arrow;
 * - a past or current month whose carried amount differs from the month before: the arrow;
 * - else no marker.
 */
export function carryMarker(
    target: BudgetTarget | undefined,
    previous: BudgetTarget | undefined,
    future: boolean,
): CarryMarkerKind | null {
    if (target === undefined) return null;
    if (target.pinnedAmount !== undefined) return "pin";
    if (future) return target.inherited === false ? "arrow" : null;
    if (previous !== undefined && previous.carriedAmount !== target.carriedAmount) return "arrow";
    return null;
}

/** The spent part of the budget in whole percent. It can be more than 100, or less than 0 after refunds. */
export function spentPercent(budgeted: number, actual: number): number {
    return budgeted === 0 ? 0 : Math.round((actual / budgeted) * 100);
}

export interface Totals {
    budgeted: number;
    actual: number;
    delta: number;
}

/** The sums of the rows of a group, for the group header row. */
export function sumRows(rows: readonly SummaryCategory[]): Totals {
    return rows.reduce(
        (sum, row) => ({
            budgeted: sum.budgeted + row.budgeted,
            actual: sum.actual + row.actual,
            delta: sum.delta + row.delta,
        }),
        { budgeted: 0, actual: 0, delta: 0 },
    );
}
