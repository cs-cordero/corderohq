import { describe, expect, it } from "vitest";
import type { Account, NetWorthClassEntry, NetWorthHistory, NetWorthMonth } from "../../types";
import {
    cellState,
    type Drafts,
    isRecorded,
    monthState,
    NO_DRAFTS,
    placeholderText,
    previousMonth,
    saveRows,
    valueKey,
} from "./recordMonth.logic";

const M = 1_000_000;

function entry(assetClass: string, value: number | null, carried: number | null): NetWorthClassEntry {
    return {
        assetClass,
        value,
        prefill: carried === null ? null : { value: carried, fromYearMonth: "2026-09" },
    };
}

function account(accountId: string, fields: Partial<Account> = {}): Account {
    return {
        accountId,
        name: accountId,
        accountType: "brokerage",
        assetClasses: ["bonds"],
        liability: false,
        active: true,
        sortOrder: 0,
        owners: ["p1"],
        excludedFromNetWorth: false,
        createdAt: "",
        updatedAt: "",
        ...fields,
    };
}

function drafts(values: [string, number | null][], notes: [string, string][] = []): Drafts {
    return { values: new Map(values), notes: new Map(notes) };
}

// a1 has a stored value, a carried value, and a class with no value at all. l1 is a debt. x1 does not count.
const VIEW: NetWorthMonth = {
    yearMonth: "2026-10",
    rows: [
        {
            accountId: "a1",
            note: "old note",
            classes: [entry("bonds", 100 * M, 90 * M), entry("cash", null, 40 * M), entry("intl_equity", null, null)],
        },
        { accountId: "l1", note: null, classes: [entry("debt", null, 300 * M)] },
        { accountId: "x1", note: null, classes: [entry("bonds", 7 * M, null)] },
    ],
};

const ACCOUNTS = [
    account("a1"),
    account("l1", { accountType: "mortgage", liability: true }),
    account("x1", { excludedFromNetWorth: true }),
];

describe("cellState", () => {
    it("shows a stored value in the input", () => {
        expect(cellState(entry("bonds", 100 * M, 90 * M), undefined)).toMatchObject({
            value: 100 * M,
            effective: 100 * M,
            send: 100 * M,
            typed: false,
            changed: false,
        });
    });

    it("sends a typed value", () => {
        expect(cellState(entry("bonds", 100 * M, 90 * M), 120 * M)).toMatchObject({
            value: 120 * M,
            effective: 120 * M,
            send: 120 * M,
            typed: true,
            changed: true,
        });
    });

    it("sends the carried value of a blank field, and shows it as the placeholder", () => {
        expect(cellState(entry("cash", null, 40 * M), undefined)).toMatchObject({
            value: null,
            placeholder: "40.00",
            carriedFrom: "2026-09",
            effective: 40 * M,
            send: 40 * M,
            changed: false,
        });
    });

    it("treats an emptied stored value as a blank field with its carried value", () => {
        expect(cellState(entry("bonds", 100 * M, 90 * M), null)).toMatchObject({
            value: null,
            effective: 90 * M,
            send: 90 * M,
            carriedFrom: "2026-09",
            changed: true,
        });
    });

    it("leaves out a class with no value at all", () => {
        expect(cellState(entry("intl_equity", null, null), undefined)).toMatchObject({
            placeholder: "0.00",
            carriedFrom: null,
            effective: 0,
            send: null,
        });
    });

    it("writes the placeholder with commas and cents", () => {
        expect(placeholderText(1_234_560_000)).toBe("1,234.56");
    });
});

describe("saveRows", () => {
    it("sends the stored, the carried, and the typed values, and leaves out a class with no value", () => {
        expect(saveRows(VIEW, drafts([[valueKey("l1", "debt"), 295 * M]]))).toEqual([
            {
                accountId: "a1",
                classes: [
                    { assetClass: "bonds", value: 100 * M },
                    { assetClass: "cash", value: 40 * M },
                ],
            },
            { accountId: "l1", classes: [{ assetClass: "debt", value: 295 * M }] },
            { accountId: "x1", classes: [{ assetClass: "bonds", value: 7 * M }] },
        ]);
    });

    it("sends a changed note, and null for a note that the user cleared", () => {
        expect(saveRows(VIEW, drafts([], [["a1", "  new note "]]))[0].note).toBe("new note");
        expect(saveRows(VIEW, drafts([], [["a1", "  "]]))[0].note).toBeNull();
        expect("note" in saveRows(VIEW, NO_DRAFTS)[0]).toBe(false);
    });

    it("sends a row with only a changed note", () => {
        const view: NetWorthMonth = { yearMonth: "2026-10", rows: [{ accountId: "a9", note: null, classes: [] }] };
        expect(saveRows(view, drafts([], [["a9", "closed"]]))).toEqual([
            { accountId: "a9", note: "closed", classes: [] },
        ]);
        expect(saveRows(view, NO_DRAFTS)).toEqual([]);
    });
});

describe("monthState", () => {
    it("counts the typed, the carried, and the changed values, and leaves an excluded account out of the totals", () => {
        const changed = drafts(
            [
                [valueKey("a1", "bonds"), null],
                [valueKey("l1", "debt"), 295 * M],
            ],
            [["a1", "new"]],
        );
        expect(monthState(VIEW, ACCOUNTS, changed)).toEqual({
            entered: 1,
            // The emptied bonds value and the cash value carry.
            carried: 2,
            // The emptied value, the typed debt, and the note.
            changes: 3,
            assets: 90 * M + 40 * M,
            liabilities: 295 * M,
        });
    });

    it("has no change for an untouched month", () => {
        expect(monthState(VIEW, ACCOUNTS, NO_DRAFTS).changes).toBe(0);
    });
});

describe("month facts", () => {
    it("knows when the month is recorded", () => {
        expect(isRecorded(VIEW)).toBe(true);
        const carriedOnly: NetWorthMonth = {
            yearMonth: "2026-10",
            rows: [{ accountId: "a", note: null, classes: [entry("cash", null, 5)] }],
        };
        expect(isRecorded(carriedOnly)).toBe(false);
    });

    it("finds the month before in the history", () => {
        const history = { months: ["2026-07", "2026-09", "2026-11"] } as NetWorthHistory;
        expect(previousMonth(history, "2026-10")).toBe("2026-09");
        expect(previousMonth(history, "2026-07")).toBeNull();
    });
});
