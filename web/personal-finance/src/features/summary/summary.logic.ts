import type { SummaryCategory } from "../../types";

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
