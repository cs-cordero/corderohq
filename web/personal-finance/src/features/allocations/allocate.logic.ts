import type { BudgetReplaceTarget, BudgetUpdateTarget } from "../../api";
import type { BudgetTarget, Category, ChangeScope, LaterBudgetChange } from "../../types";

// The rules of the Allocate mode: which categories a month lists, the totals with the drafts, and the
// save steps. A save step is one API request. Nothing here calls the API.

/**
 * "past" is a month before the current month: a month in its grace period, or a locked month with the
 * override. "current" is the current month. Both are dense: the server stores a row for each category
 * of the month, and a save writes the whole month. "future" is sparse: it stores only the changes.
 */
export type MonthKind = "past" | "current" | "future";

export const INITIAL_ALLOCATION = "Initial allocation";

export function monthKind(month: string, currentMonth: string): MonthKind {
    if (month > currentMonth) return "future";
    return month === currentMonth ? "current" : "past";
}

/** One category of the month. */
export interface AllocRow {
    categoryId: string;
    name: string;
    active: boolean;
    /**
     * False for a category with a budget transaction in a dense month and no stored row. Its Budgeted
     * shows "—", and a save sends it with $0.
     */
    hasRow: boolean;
    /** The carried amount, which later months copy. 0 when the month stores none. */
    carried: number;
    /** The amount for this month only, if the month has one. */
    pinned?: number;
    /** For a future month: false when the month holds its own carried amount. */
    inherited?: boolean;
}

/** A pending change of one row: a new amount, or the undo of the change of this month. */
export type AllocDraft =
    | {
          kind: "amount";
          amount: number;
          scope: ChangeScope;
          explanation: string;
          /** For "From this month on": true to clear the own amounts of the later months too. */
          clearLater: boolean;
      }
    | { kind: "undo"; explanation: string };

/**
 * The categories that a month lists.
 * - A future month lists each active category. A category with no stored value shows $0.
 * - A dense month lists each category with a stored row, and each category with a budget transaction in
 *   the month and no row (`spentCategoryIds`, from the summary of the month). A category that the user
 *   made after the month has neither, so the month does not list it.
 */
export function buildRows(
    kind: MonthKind,
    categories: readonly Category[],
    targets: readonly BudgetTarget[],
    spentCategoryIds: readonly string[],
): AllocRow[] {
    const categoryById = new Map(categories.map((c) => [c.categoryId, c]));
    const fromTarget = (categoryId: string, target: BudgetTarget | undefined): AllocRow => {
        const category = categoryById.get(categoryId);
        return {
            categoryId,
            name: category?.name ?? categoryId,
            active: category?.active ?? false,
            hasRow: true,
            carried: target?.carriedAmount ?? 0,
            pinned: target?.pinnedAmount,
            inherited: target?.inherited,
        };
    };

    const targetById = new Map(targets.map((t) => [t.categoryId, t]));
    if (kind === "future") {
        return categories.filter((c) => c.active).map((c) => fromTarget(c.categoryId, targetById.get(c.categoryId)));
    }
    const stored = targets.map((t) => fromTarget(t.categoryId, t));
    const spentNoRow = spentCategoryIds
        .filter((id) => !targetById.has(id))
        .map((id) => ({ ...fromTarget(id, undefined), hasRow: false }));
    return [...stored, ...spentNoRow];
}

/** The amount that the month shows now, or null for a category with no row. */
export function currentAmount(row: AllocRow): number | null {
    if (!row.hasRow) return null;
    return row.pinned ?? row.carried;
}

/** True if the draft changes the row. A new amount equal to the current amount is no change. */
export function isChange(row: AllocRow, draft: AllocDraft | undefined): draft is AllocDraft {
    if (draft === undefined) return false;
    if (draft.kind === "undo") return true;
    return draft.amount !== (currentAmount(row) ?? 0);
}

/**
 * The amount that the row has after the save. The undo of the own carried amount of a future month
 * goes back to the amount of an earlier month, which the page does not know. It counts as the current
 * amount until the save.
 */
export function newAmount(row: AllocRow, draft: AllocDraft | undefined): number {
    if (isChange(row, draft)) {
        if (draft.kind === "amount") return draft.amount;
        if (row.pinned !== undefined) return row.carried;
    }
    return currentAmount(row) ?? 0;
}

/** The undo that a row with no edit offers, or null. */
export function undoKind(row: AllocRow, kind: MonthKind): "pin" | "carried" | null {
    if (!row.active || !row.hasRow) return null;
    if (row.pinned !== undefined) return "pin";
    // `/replace` cannot remove a carried amount, so only a future month can undo it.
    if (kind === "future" && row.inherited === false) return "carried";
    return null;
}

export interface Totals {
    now: number;
    next: number;
}

/** The total of the active rows, now and after the save. An inactive category does not count. */
export function totals(rows: readonly AllocRow[], drafts: ReadonlyMap<string, AllocDraft>): Totals {
    return rows
        .filter((row) => row.active)
        .reduce(
            (sum, row) => ({
                now: sum.now + (currentAmount(row) ?? 0),
                next: sum.next + newAmount(row, drafts.get(row.categoryId)),
            }),
            { now: 0, next: 0 },
        );
}

/** The changes that are pending, in the order of the rows. */
export function pendingChanges(
    rows: readonly AllocRow[],
    drafts: ReadonlyMap<string, AllocDraft>,
): { row: AllocRow; draft: AllocDraft }[] {
    return rows.flatMap((row) => {
        const draft = drafts.get(row.categoryId);
        return isChange(row, draft) ? [{ row, draft }] : [];
    });
}

/** The first later month that holds its own carried amount for the category, if there is one. */
export function firstLaterChange(
    later: readonly LaterBudgetChange[],
    categoryId: string,
): LaterBudgetChange | undefined {
    return later.filter((c) => c.categoryId === categoryId).sort((a, b) => a.yearMonth.localeCompare(b.yearMonth))[0];
}

export type SaveStep =
    | { kind: "replace"; month: string; targets: BudgetReplaceTarget[]; override: boolean; settles: string[] }
    | { kind: "update"; month: string; targets: BudgetUpdateTarget[]; settles: string[] };

interface SaveInput {
    month: string;
    kind: MonthKind;
    rows: readonly AllocRow[];
    drafts: ReadonlyMap<string, AllocDraft>;
    /** True when an admin user saves a locked month with the override. */
    override: boolean;
    /** The later months with their own carried amount, from the later-changes route. */
    later: readonly LaterBudgetChange[];
}

/**
 * Turn the drafts into save steps.
 * - A dense month: one `/replace` request with each row of the month. A changed row has its
 *   explanation. A category with a transaction and no row goes in with $0 and "Initial allocation",
 *   because the server requires it.
 * - A future month: one `/update` request with only the changed rows.
 * - "From this month on" sets the carried amount and clears the pinned amount. "This month only" sets
 *   only the pinned amount.
 * - Then, for each change that clears the later months, one `/update` request for each later month.
 *
 * `settles` lists the categories whose drafts end when the step passes. A category with clear steps
 * ends with its last clear step.
 */
export function planSave({ month, kind, rows, drafts, override, later }: SaveInput): SaveStep[] {
    const changes = pendingChanges(rows, drafts);
    if (changes.length === 0) return [];
    const changeById = new Map(changes.map((c) => [c.row.categoryId, c.draft]));

    const clears = changes.flatMap(({ row, draft }) =>
        kind !== "past" && draft.kind === "amount" && draft.scope === "FORWARD" && draft.clearLater
            ? later
                  .filter((c) => c.categoryId === row.categoryId)
                  .sort((a, b) => a.yearMonth.localeCompare(b.yearMonth))
                  .map((c) => ({ categoryId: row.categoryId, laterMonth: c.yearMonth, explanation: draft.explanation }))
            : [],
    );
    const clearedIds = new Set(clears.map((c) => c.categoryId));
    const mainSettles = changes.map((c) => c.row.categoryId).filter((id) => !clearedIds.has(id));

    let main: SaveStep;
    if (kind === "future") {
        main = {
            kind: "update",
            month,
            settles: mainSettles,
            targets: changes.map(({ row, draft }): BudgetUpdateTarget => {
                const { categoryId } = row;
                const explanation = draft.explanation.trim();
                if (draft.kind === "undo") {
                    return row.pinned !== undefined
                        ? { categoryId, pinnedAmount: null, explanation }
                        : { categoryId, carriedAmount: null, explanation };
                }
                return draft.scope === "FORWARD"
                    ? { categoryId, carriedAmount: draft.amount, pinnedAmount: null, explanation }
                    : { categoryId, pinnedAmount: draft.amount, explanation };
            }),
        };
    } else {
        main = {
            kind: "replace",
            month,
            override,
            settles: mainSettles,
            targets: rows.map((row): BudgetReplaceTarget => {
                const { categoryId, carried } = row;
                const draft = changeById.get(categoryId);
                if (draft?.kind === "amount") {
                    const explanation = draft.explanation.trim();
                    return draft.scope === "FORWARD"
                        ? { categoryId, carriedAmount: draft.amount, pinnedAmount: null, explanation }
                        : { categoryId, carriedAmount: carried, pinnedAmount: draft.amount, explanation };
                }
                if (draft?.kind === "undo") {
                    return {
                        categoryId,
                        carriedAmount: carried,
                        pinnedAmount: null,
                        explanation: draft.explanation.trim(),
                    };
                }
                if (!row.hasRow) return { categoryId, carriedAmount: 0, explanation: INITIAL_ALLOCATION };
                return { categoryId, carriedAmount: carried };
            }),
        };
    }

    const clearSteps = clears.map((clear, index): SaveStep => {
        const last = !clears.slice(index + 1).some((c) => c.categoryId === clear.categoryId);
        return {
            kind: "update",
            month: clear.laterMonth,
            settles: last ? [clear.categoryId] : [],
            targets: [{ categoryId: clear.categoryId, carriedAmount: null, explanation: clear.explanation.trim() }],
        };
    });
    return [main, ...clearSteps];
}
