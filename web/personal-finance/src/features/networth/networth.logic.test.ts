import { describe, expect, it } from "vitest";
import type { Account, NetWorthHistory, NetWorthMonth } from "../../types";
import {
    abbrev,
    assetsByClass,
    axisFor,
    balanceRows,
    changeThisYear,
    classColor,
    columnLabel,
    invested,
    monthsInRange,
    percentText,
    pieSlices,
    slicePath,
    xLabels,
} from "./networth.logic";

const M = 1_000_000;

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

const ACCOUNTS = [
    account("broker"),
    account("house", { accountType: "real_estate", assetClasses: ["real_estate"] }),
    account("cabin", { accountType: "real_estate", assetClasses: ["real_estate"], excludedFromNetWorth: true }),
    account("car", { accountType: "vehicle", assetClasses: ["other"] }),
    account("loan", { accountType: "mortgage", assetClasses: ["debt"], liability: true }),
];

function history(netWorth: Record<string, number>): NetWorthHistory {
    const months = Object.keys(netWorth).sort();
    return {
        accounts: ACCOUNTS,
        months,
        values: {},
        notes: {},
        totals: Object.fromEntries(
            months.map((m) => [m, { assets: netWorth[m], liabilities: 0, netWorth: netWorth[m] }]),
        ),
    };
}

describe("invested", () => {
    it("takes the counted real estate accounts out of the total assets, and keeps a vehicle", () => {
        const h: NetWorthHistory = {
            accounts: ACCOUNTS,
            months: ["2026-10"],
            values: { "2026-10": { broker: 100 * M, house: 400 * M, cabin: 50 * M, car: 20 * M, loan: 300 * M } },
            notes: {},
            // The server leaves the excluded cabin out of the totals.
            totals: { "2026-10": { assets: 520 * M, liabilities: 300 * M, netWorth: 220 * M } },
        };
        expect(invested(h, "2026-10")).toBe(120 * M);
    });
});

describe("changeThisYear", () => {
    it("compares with December of the year before", () => {
        expect(changeThisYear(history({ "2025-12": 100, "2026-01": 120, "2026-10": 150 }))).toEqual({
            value: 50,
            since: "2025-12",
        });
    });

    it("compares with the first month of the year when December is not there", () => {
        expect(changeThisYear(history({ "2025-06": 90, "2026-03": 110, "2026-10": 150 }))).toEqual({
            value: 40,
            since: "2026-03",
        });
    });

    it("has no value for an empty history", () => {
        expect(changeThisYear(history({}))).toBeNull();
    });
});

describe("ranges and labels", () => {
    const months = ["2023-06", "2024-01", "2025-11", "2025-12", "2026-01", "2026-06", "2026-10"];

    it("counts back from the newest month", () => {
        expect(monthsInRange(months, "12M")).toEqual(["2025-11", "2025-12", "2026-01", "2026-06", "2026-10"]);
        expect(monthsInRange(months, "3Y")).toEqual(months.slice(1));
        expect(monthsInRange(months, "All")).toEqual(months);
    });

    it("labels each two months back from the newest for 12M, and each January for a longer range", () => {
        const twelve = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10"];
        expect(xLabels(twelve, "12M")).toEqual([
            { index: 0, label: "Jun" },
            { index: 2, label: "Aug" },
            { index: 4, label: "Oct" },
        ]);
        expect(xLabels(months, "All")).toEqual([
            { index: 1, label: "2024" },
            { index: 4, label: "2026" },
        ]);
    });

    it("writes a short column head", () => {
        expect(columnLabel("2026-10")).toBe("Oct ’26");
    });
});

describe("axisFor", () => {
    it("uses a round step and does not include zero", () => {
        expect(axisFor([512 * 1000 * M, 590 * 1000 * M])).toEqual({
            lo: 500 * 1000 * M,
            hi: 600 * 1000 * M,
            ticks: [500, 520, 540, 560, 580, 600].map((k) => k * 1000 * M),
        });
    });

    it("uses a step of 2.5 when 2 is too small", () => {
        const axis = axisFor([0, 9 * M]);
        expect(axis.ticks).toEqual([0, 2.5 * M, 5 * M, 7.5 * M, 10 * M]);
    });

    it("gives a flat line some space", () => {
        const axis = axisFor([100 * M]);
        expect(axis.lo).toBeLessThan(100 * M);
        expect(axis.hi).toBeGreaterThan(100 * M);
    });
});

describe("abbrev", () => {
    it("writes thousands and millions", () => {
        expect(abbrev(540_000 * M)).toBe("$540K");
        expect(abbrev(1_250_000 * M)).toBe("$1.25M");
        expect(abbrev(2_000_000 * M)).toBe("$2M");
        expect(abbrev(-12_000 * M)).toBe("−$12K");
    });
});

describe("assetsByClass", () => {
    const view: NetWorthMonth = {
        yearMonth: "2026-10",
        rows: [
            {
                accountId: "broker",
                note: null,
                classes: [
                    { assetClass: "bonds", value: 60 * M, prefill: null },
                    { assetClass: "cash", value: null, prefill: { value: 40 * M, fromYearMonth: "2026-09" } },
                    { assetClass: "intl_equity", value: null, prefill: null },
                ],
            },
            { accountId: "house", note: null, classes: [{ assetClass: "real_estate", value: 300 * M, prefill: null }] },
            { accountId: "cabin", note: null, classes: [{ assetClass: "real_estate", value: 99 * M, prefill: null }] },
            { accountId: "loan", note: null, classes: [{ assetClass: "debt", value: 200 * M, prefill: null }] },
        ],
    };

    it("sums the counted asset accounts by class, with the carried values, largest first", () => {
        const result = assetsByClass(view, ACCOUNTS);
        expect(result.total).toBe(400 * M);
        expect(result.invested).toBe(100 * M);
        expect(result.classes).toEqual([
            { assetClass: "real_estate", value: 300 * M, share: 0.75 },
            { assetClass: "bonds", value: 60 * M, share: 0.15 },
            { assetClass: "cash", value: 40 * M, share: 0.1 },
        ]);
        expect(percentText(0.75)).toBe("75.0%");
    });
});

describe("pie", () => {
    it("starts each slice where the slice before it ends", () => {
        const slices = pieSlices([
            { assetClass: "bonds", value: 3, share: 0.5 },
            { assetClass: "cash", value: 2, share: 0.25 },
            { assetClass: "other", value: 1, share: 0.25 },
        ]);
        expect(slices.map((s) => [s.start, s.end])).toEqual([
            [0, 0.5],
            [0.5, 0.75],
            [0.75, 1],
        ]);
    });

    it("draws a slice from the top, with the large arc past half", () => {
        expect(slicePath(0, 0.25)).toBe("M0 0 L0.0000 -1.0000 A1 1 0 0 1 1.0000 0.0000 Z");
        expect(slicePath(0, 0.75)).toContain("A1 1 0 1 1");
    });

    it("has a fixed colour for each class, and grey for the others", () => {
        expect(classColor("cash")).toBe("var(--class-cash)");
        expect(classColor("other")).toBe("var(--class-real-estate)");
    });
});

describe("balanceRows", () => {
    it("puts the inactive accounts last, and names their state", () => {
        const accounts = [
            account("old", { active: false, deactivatedYearMonth: "2025-03" }),
            account("new"),
            account("gone", { active: false }),
            account("loan", { liability: true, active: false, deactivatedYearMonth: "2024-08" }),
            account("follow", { excludedFromNetWorth: true }),
        ];
        const rows = balanceRows(
            accounts,
            false,
            () => "Brokerage",
            () => "Joint",
        );
        expect(rows.map((r) => [r.account.accountId, r.meta, r.excluded])).toEqual([
            ["new", "Brokerage · Joint", false],
            ["follow", "Brokerage · Joint · not counted", true],
            ["old", "Brokerage · Joint · closed Mar 2025", false],
            ["gone", "Brokerage · Joint · inactive", false],
        ]);
        expect(
            balanceRows(
                accounts,
                true,
                () => "Mortgage",
                () => "You",
            )[0].meta,
        ).toBe("Mortgage · You · paid off Aug 2024");
    });
});
