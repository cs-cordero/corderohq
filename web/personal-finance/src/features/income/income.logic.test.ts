import { describe, expect, it } from "vitest";
import type { IncomeMonth, IncomeMonthRecurring, IncomeSource, RecurringIncome } from "../../types";
import { ownersText } from "../shared/ownersText";
import {
    countProblems,
    endedBefore,
    isChange,
    monthTotals,
    moveSource,
    NEW_KEY_PREFIX,
    planSave,
    type RecurringDraft,
    sourcesWithCards,
    sourcesWithChanges,
    splitDrafts,
    startEdit,
    startNew,
    undoKind,
} from "./income.logic";

const SALARY: RecurringIncome = {
    incomeSourceId: "acme",
    label: "Salary",
    frequency: "biweekly",
    gross: 4_000_000_000,
    deductions: [{ label: "Federal income tax", kind: "TAX", amount: 500_000_000 }],
};

function recurring(id: string, fields: Partial<IncomeMonthRecurring> = {}): IncomeMonthRecurring {
    return {
        ...SALARY,
        plannedIncomeId: id,
        sourceLabel: "Acme Corp",
        owners: ["you"],
        sourceSortOrder: 0,
        net: 3_500_000_000,
        monthlyNet: 7_000_000_000,
        carriedRecurringIncome: SALARY,
        hasPinnedRecurringIncome: false,
        ...fields,
    };
}

function month(items: IncomeMonthRecurring[], oneTimeGross = 0): IncomeMonth {
    return {
        yearMonth: "2026-12",
        state: "EDITABLE",
        recurring: items,
        oneTime:
            oneTimeGross === 0
                ? []
                : [
                      {
                          plannedIncomeId: "ONE#b",
                          label: "Bonus",
                          gross: oneTimeGross,
                          deductions: [],
                          net: oneTimeGross,
                      },
                  ],
        plannedNetIncome: 0,
    };
}

function edit(
    income: IncomeMonthRecurring,
    change: Partial<Extract<RecurringDraft, { kind: "edit" }>>,
): RecurringDraft {
    return { ...startEdit(income), explanation: "Raise", ...change };
}

describe("drafts", () => {
    it("treats an open edit with no new value as no change", () => {
        const income = recurring("REC#a");
        expect(isChange(startEdit(income), income)).toBe(false);
        expect(isChange(edit(income, { gross: 4_200_000_000 }), income)).toBe(true);
    });

    it("opens the edit of a pinned value with 'This month only'", () => {
        const draft = startEdit(recurring("REC#a", { hasPinnedRecurringIncome: true }));
        expect(draft.scope).toBe("THIS_MONTH");
    });

    it("counts a missing explanation and a field problem", () => {
        const income = recurring("REC#a");
        const drafts = new Map<string, RecurringDraft>([
            ["REC#a", edit(income, { gross: 100, explanation: "" })],
            [`${NEW_KEY_PREFIX}1`, { ...startNew("acme"), explanation: "New job" }],
        ]);
        const { changes } = splitDrafts(drafts, [income]);
        // The edit has deductions above the gross amount, and the new income has no label.
        expect(countProblems(changes)).toEqual({ missing: 1, invalid: 2 });
    });

    it("blocks the deactivation of a source with a pending change", () => {
        const income = recurring("REC#a");
        const drafts = new Map<string, RecurringDraft>([
            ["REC#a", edit(income, { gross: 4_200_000_000 })],
            [`${NEW_KEY_PREFIX}1`, startNew("northwind")],
        ]);
        expect(sourcesWithChanges(splitDrafts(drafts, [income]).changes)).toEqual(new Set(["acme", "northwind"]));
    });
});

describe("planSave", () => {
    const pinned = recurring("REC#p", {
        hasPinnedRecurringIncome: true,
        carriedRecurringIncome: { ...SALARY, endMonth: "2027-06" },
    });
    const other = recurring("REC#o", { carriedRecurringIncome: { ...SALARY, label: "Rent" } });

    function plan(drafts: Map<string, RecurringDraft>, future: boolean, items = [pinned, other]) {
        return planSave("2026-12", future, month(items), splitDrafts(drafts, items).changes, false);
    }

    it("sends nothing when nothing changes", () => {
        expect(plan(new Map([["REC#o", startEdit(other)]]), true)).toBeNull();
    });

    it("sends only the changes of the user in a future month", () => {
        const request = plan(new Map([["REC#o", edit(other, { gross: 4_200_000_000 })]]), true);
        expect(request).toEqual({
            kind: "update",
            month: "2026-12",
            override: false,
            changes: [
                {
                    action: "SET",
                    plannedIncomeId: "REC#o",
                    recurringIncome: { ...SALARY, gross: 4_200_000_000 },
                    explanation: "Raise",
                },
            ],
        });
    });

    it("sends each other income again in a dense month, with no explanation", () => {
        const request = plan(new Map([["REC#o", edit(other, { gross: 4_200_000_000 })]]), false);
        expect(request?.kind).toBe("replace");
        expect(request?.changes).toEqual([
            { action: "SET", plannedIncomeId: "REC#p", recurringIncome: pinned.carriedRecurringIncome },
            {
                action: "SET",
                plannedIncomeId: "REC#o",
                recurringIncome: { ...SALARY, gross: 4_200_000_000 },
                explanation: "Raise",
            },
        ]);
    });

    it("sets the carried value and clears the pin for 'From this month on'", () => {
        const request = plan(new Map([["REC#p", edit(pinned, { scope: "FORWARD", gross: 4_100_000_000 })]]), true);
        expect(request?.changes).toEqual([
            {
                action: "SET",
                plannedIncomeId: "REC#p",
                recurringIncome: { ...SALARY, gross: 4_100_000_000, endMonth: "2027-06" },
                explanation: "Raise",
            },
            { action: "CLEAR_PIN", plannedIncomeId: "REC#p", explanation: "Raise" },
        ]);
    });

    it("pins the value for 'This month only', and keeps the end month of the carried value", () => {
        const request = plan(new Map([["REC#p", edit(pinned, { gross: 3_900_000_000, endMonth: "" })]]), true);
        expect(request?.changes).toEqual([
            {
                action: "SET_PIN",
                plannedIncomeId: "REC#p",
                recurringIncome: { ...SALARY, gross: 3_900_000_000, endMonth: "2027-06" },
                explanation: "Raise",
            },
        ]);
    });

    it("undoes a pinned value, and the own value of a future month", () => {
        const own = recurring("REC#f", { inherited: false });
        const undo: RecurringDraft = { kind: "undo", explanation: "Undo the change of Salary" };
        const request = plan(
            new Map([
                ["REC#p", undo],
                ["REC#f", undo],
            ]),
            true,
            [pinned, own],
        );
        expect(request?.changes).toEqual([
            { action: "CLEAR_PIN", plannedIncomeId: "REC#p", explanation: "Undo the change of Salary" },
            { action: "CLEAR", plannedIncomeId: "REC#f", explanation: "Undo the change of Salary" },
        ]);
    });

    it("creates a new income with no id", () => {
        const draft: RecurringDraft = {
            ...startNew("acme"),
            label: "Rent",
            gross: 2_000_000_000,
            explanation: "New tenant",
        };
        const request = plan(new Map([[`${NEW_KEY_PREFIX}1`, draft]]), true, []);
        expect(request?.changes).toEqual([
            {
                action: "SET",
                recurringIncome: {
                    incomeSourceId: "acme",
                    label: "Rent",
                    frequency: "biweekly",
                    gross: 2_000_000_000,
                    deductions: [],
                },
                explanation: "New tenant",
            },
        ]);
    });
});

describe("rules of an income", () => {
    it("offers the undo of a pin in any month, and of an own value only in a future month", () => {
        expect(undoKind(recurring("a", { hasPinnedRecurringIncome: true }), false)).toBe("pin");
        expect(undoKind(recurring("a", { inherited: false }), true)).toBe("carried");
        expect(undoKind(recurring("a", { inherited: false }), false)).toBeNull();
    });

    it("finds an income that ended before the current month", () => {
        expect(
            endedBefore(recurring("a", { carriedRecurringIncome: { ...SALARY, endMonth: "2026-10" } }), "2026-12"),
        ).toBe(true);
        expect(endedBefore(recurring("a"), "2026-12")).toBe(false);
    });
});

describe("totals", () => {
    it("adds each income for the month, with the drafts and the one-time incomes", () => {
        const income = recurring("REC#a");
        const drafts = new Map<string, RecurringDraft>([["REC#a", edit(income, { gross: 4_500_000_000 })]]);
        // Two payments: gross 9,000, deductions 1,000. One-time: 1,000.
        expect(monthTotals(month([income], 1_000_000_000), drafts)).toEqual({
            gross: 10_000_000_000,
            deductions: 1_000_000_000,
            net: 9_000_000_000,
        });
    });
});

describe("sources", () => {
    const source = (id: string, sortOrder: number, active = true): IncomeSource => ({
        incomeSourceId: id,
        owners: ["you"],
        label: id,
        active,
        sortOrder,
    });
    const SOURCES = [source("b", 1), source("old", 2, false), source("a", 0), source("gone", 3, false)];

    it("gives a card to each active source, and to a deactivated source with an income or a change", () => {
        const items = [recurring("REC#x", { incomeSourceId: "old" })];
        expect(sourcesWithCards(SOURCES, month(items), new Set()).map((s) => s.incomeSourceId)).toEqual([
            "a",
            "b",
            "old",
        ]);
        expect(sourcesWithCards(SOURCES, month([]), new Set(["gone"])).map((s) => s.incomeSourceId)).toEqual([
            "a",
            "b",
            "gone",
        ]);
    });

    it("moves a card past a hidden source, and keeps each source in the list", () => {
        expect(moveSource(SOURCES, ["a", "b", "gone"], "gone", -1)).toEqual(["a", "gone", "old", "b"]);
        expect(moveSource(SOURCES, ["a", "b"], "a", -1)).toEqual(["a", "b", "old", "gone"]);
    });
});

describe("ownersText", () => {
    const people = [
        { personId: "you", name: "You", birthYearMonth: "1990-01", createdAt: "", updatedAt: "" },
        { personId: "spouse", name: "Spouse", birthYearMonth: "1990-01", createdAt: "", updatedAt: "" },
    ];

    it("shows one name, or Joint for both people of a two-person household", () => {
        expect(ownersText(["you"], people)).toBe("You");
        expect(ownersText(["you", "spouse"], people)).toBe("Joint");
    });

    it("shows two names and +n in a larger household", () => {
        const more = [...people, { ...people[0], personId: "kid", name: "Kid" }];
        expect(ownersText(["you", "spouse", "kid"], more)).toBe("You, Spouse, +1");
        expect(ownersText(["you", "spouse"], more)).toBe("You, Spouse");
    });
});
