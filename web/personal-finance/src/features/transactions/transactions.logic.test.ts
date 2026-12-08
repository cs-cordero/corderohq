import { describe, expect, it } from "vitest";
import type { Transaction } from "../../types";
import {
    addFormDirty,
    changedFields,
    createBody,
    emptyForm,
    filterRows,
    filtersSet,
    formOf,
    formProblems,
    matchesSearch,
    monthOptions,
    NO_FILTERS,
    skipHiddenMatches,
    sortRows,
} from "./transactions.logic";

function tx(sortId: string, fields: Partial<Transaction> = {}): Transaction {
    return {
        yearMonth: "2026-11",
        sortId,
        transactionDate: "2026-11-08",
        description: "Farmers market",
        amount: 12_500_000,
        budgetTreatment: "BUDGET_IMPACTING",
        categoryId: "groceries",
        accountId: "card",
        createdAt: "",
        ...fields,
    };
}

const ROWS = [
    tx("a"),
    tx("b", { budgetTreatment: "OFF_BUDGET", categoryId: undefined, description: "Work trip", amount: 300_000_000 }),
    tx("c", { budgetTreatment: "SKIP", categoryId: undefined, description: "Payroll", accountId: "bills" }),
    tx("d", { description: "Pet food", note: "for the dog", categoryId: "pets", accountId: undefined }),
];

const ids = (rows: Transaction[]) => rows.map((t) => t.sortId);

describe("monthOptions", () => {
    it("lists 12 months ahead and 23 back, newest first", () => {
        const months = monthOptions("2026-11", "2026-11");
        expect(months).toHaveLength(36);
        expect(months[0]).toBe("2027-11");
        expect(months.at(-1)).toBe("2024-12");
    });

    it("always holds the selected month", () => {
        expect(monthOptions("2026-11", "2020-01").at(-1)).toBe("2020-01");
    });
});

describe("filters", () => {
    it("hides Skip rows until 'Show Skip' is on, and then shows them for each type", () => {
        expect(ids(filterRows(ROWS, NO_FILTERS))).toEqual(["a", "b", "d"]);
        expect(ids(filterRows(ROWS, { ...NO_FILTERS, showSkip: true }))).toEqual(["a", "b", "c", "d"]);
        expect(ids(filterRows(ROWS, { ...NO_FILTERS, type: "OFF_BUDGET", showSkip: true }))).toEqual(["b", "c"]);
    });

    it("filters by account and by category", () => {
        expect(ids(filterRows(ROWS, { ...NO_FILTERS, accountId: "card" }))).toEqual(["a", "b"]);
        expect(ids(filterRows(ROWS, { ...NO_FILTERS, categoryId: "pets" }))).toEqual(["d"]);
    });

    it("searches the description, the note, and the amount", () => {
        expect(matchesSearch(ROWS[3], "DOG")).toBe(true);
        expect(matchesSearch(ROWS[0], "12.5")).toBe(true);
        expect(matchesSearch(ROWS[0], "$12.50")).toBe(true);
        expect(matchesSearch(ROWS[0], "99")).toBe(false);
    });

    it("tells when a hidden Skip row matches", () => {
        expect(skipHiddenMatches(ROWS, { ...NO_FILTERS, search: "payroll" })).toBe(true);
        expect(skipHiddenMatches(ROWS, { ...NO_FILTERS, search: "market" })).toBe(false);
        expect(filtersSet(NO_FILTERS)).toBe(false);
        expect(filtersSet({ ...NO_FILTERS, type: "OFF_BUDGET" })).toBe(true);
    });
});

describe("sortRows", () => {
    it("sorts by date or by amount, with the id as the tie break", () => {
        const rows = [
            tx("b", { transactionDate: "2026-11-02" }),
            tx("a", { transactionDate: "2026-11-09", amount: 1 }),
            tx("c"),
        ];
        expect(ids(sortRows(rows, "date", "desc"))).toEqual(["a", "c", "b"]);
        expect(ids(sortRows(rows, "amount", "asc"))).toEqual(["a", "b", "c"]);
    });
});

describe("the form", () => {
    it("needs a date, a description, an amount, and a category for a Budget row", () => {
        expect(formProblems(emptyForm(""))).toEqual([
            "Enter a date.",
            "Enter a description.",
            "Enter the amount.",
            "A Budget transaction needs a category.",
        ]);
        expect(formProblems({ ...emptyForm("2026-11-08"), description: "x", amount: 5, type: "SKIP" })).toEqual([]);
    });

    it("sends no category for a Skip row, and leaves out the empty fields", () => {
        const form = {
            ...emptyForm("2026-11-08"),
            description: " Payroll ",
            amount: -5,
            type: "SKIP" as const,
            categoryId: "x",
        };
        expect(createBody(form)).toEqual({
            transactionDate: "2026-11-08",
            description: "Payroll",
            amount: -5,
            budgetTreatment: "SKIP",
        });
    });

    it("sends only the fields that changed, with an empty string to remove a value", () => {
        const row = ROWS[3];
        const form = { ...formOf(row), date: "2026-12-01", note: "", accountId: "card" };
        expect(changedFields(form, row)).toEqual({ transactionDate: "2026-12-01", note: "", accountId: "card" });
        expect(changedFields(formOf(row), row)).toEqual({});
        expect(changedFields({ ...formOf(row), type: "SKIP" }, row)).toEqual({
            budgetTreatment: "SKIP",
            categoryId: "",
        });
    });

    it("tells when the add form holds text", () => {
        expect(addFormDirty(emptyForm("2026-11-08"))).toBe(false);
        expect(addFormDirty({ ...emptyForm("2026-11-08"), note: "x" })).toBe(true);
    });
});
