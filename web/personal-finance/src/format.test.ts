import { describe, expect, it } from "vitest";
import {
    addMonths,
    formatDayShort,
    formatMoney,
    formatMonthName,
    formatMonthShort,
    nextYearMonth,
    prevYearMonth,
} from "./format";

describe("formatMoney", () => {
    it("shows dollars and cents with a thousands separator", () => {
        expect(formatMoney(1_234_560_000)).toBe("$1,234.56");
        expect(formatMoney(0)).toBe("$0.00");
    });

    it("uses the true minus sign for a negative amount", () => {
        expect(formatMoney(-24_990_000)).toBe("−$24.99");
    });

    it("rounds to cents before it looks at the sign", () => {
        expect(formatMoney(-4_000)).toBe("$0.00");
        expect(formatMoney(-5_000)).toBe("−$0.01");
        expect(formatMoney(5_000)).toBe("$0.01");
        expect(formatMoney(4_999)).toBe("$0.00");
    });

    it("rounds a negative half cent the same as a positive half cent", () => {
        expect(formatMoney(-12_345_000)).toBe("−$12.35");
        expect(formatMoney(12_345_000)).toBe("$12.35");
    });

    it("shows whole dollars when cents is false", () => {
        expect(formatMoney(1_023_763_400_000, { cents: false })).toBe("$1,023,763");
        expect(formatMoney(-499_999, { cents: false })).toBe("$0");
        expect(formatMoney(-500_000, { cents: false })).toBe("−$1");
    });

    it("adds a plus sign to a positive amount when sign is always", () => {
        expect(formatMoney(20_000_000, { sign: "always" })).toBe("+$20.00");
        expect(formatMoney(-20_000_000, { sign: "always" })).toBe("−$20.00");
        expect(formatMoney(0, { sign: "always" })).toBe("$0.00");
        expect(formatMoney(-1_000, { sign: "always" })).toBe("$0.00");
    });
});

describe("month helpers", () => {
    it("formats a month and a day", () => {
        expect(formatMonthShort("2026-11")).toBe("Nov 2026");
        expect(formatMonthShort("2027-01")).toBe("Jan 2027");
        expect(formatMonthName("2026-09")).toBe("September");
        expect(formatDayShort("2026-11-07")).toBe("Nov 7");
        expect(formatDayShort("2026-12-25")).toBe("Dec 25");
    });

    it("steps across a year boundary", () => {
        expect(nextYearMonth("2026-12")).toBe("2027-01");
        expect(prevYearMonth("2027-01")).toBe("2026-12");
        expect(nextYearMonth("2026-09")).toBe("2026-10");
        expect(prevYearMonth("2026-10")).toBe("2026-09");
    });

    it("adds and removes a number of months", () => {
        expect(addMonths("2026-11", 12)).toBe("2027-11");
        expect(addMonths("2026-11", 2)).toBe("2027-01");
        expect(addMonths("2026-01", -1)).toBe("2025-12");
        expect(addMonths("2026-03", -15)).toBe("2024-12");
        expect(addMonths("2026-03", 0)).toBe("2026-03");
    });
});
