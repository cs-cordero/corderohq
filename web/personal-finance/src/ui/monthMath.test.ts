import { describe, expect, it } from "vitest";
import { clampMonth, inRange, monthOf, stepMonth, yearInRange, yearOf } from "./monthMath";

describe("months", () => {
    it("reads and makes a month", () => {
        expect(yearOf("2026-11")).toBe(2026);
        expect(monthOf(2026, 3)).toBe("2026-03");
    });

    it("checks the range", () => {
        expect(inRange("2026-05", "2026-01", "2026-12")).toBe(true);
        expect(inRange("2025-12", "2026-01")).toBe(false);
        expect(inRange("2027-01", undefined, "2026-12")).toBe(false);
        expect(inRange("1990-01")).toBe(true);
    });

    it("moves a month into the range", () => {
        expect(clampMonth("2025-06", "2026-01", "2026-12")).toBe("2026-01");
        expect(clampMonth("2027-06", "2026-01", "2026-12")).toBe("2026-12");
        expect(clampMonth("2026-06", "2026-01", "2026-12")).toBe("2026-06");
    });

    it("checks if a year has a month in the range", () => {
        expect(yearInRange(2026, "2026-11")).toBe(true);
        expect(yearInRange(2025, "2026-11")).toBe(false);
        expect(yearInRange(2027, undefined, "2026-02")).toBe(false);
    });
});

describe("stepMonth", () => {
    it("moves one month with the side arrows, across a year", () => {
        expect(stepMonth("2026-12", "ArrowRight")).toBe("2027-01");
        expect(stepMonth("2026-01", "ArrowLeft")).toBe("2025-12");
    });

    it("moves one row with the up and down arrows", () => {
        expect(stepMonth("2026-05", "ArrowDown")).toBe("2026-08");
        expect(stepMonth("2026-02", "ArrowUp")).toBe("2025-11");
    });

    it("moves one year with Page Up and Page Down", () => {
        expect(stepMonth("2026-05", "PageUp")).toBe("2025-05");
        expect(stepMonth("2026-05", "PageDown")).toBe("2027-05");
    });

    it("goes to January and December with Home and End", () => {
        expect(stepMonth("2026-05", "Home")).toBe("2026-01");
        expect(stepMonth("2026-05", "End")).toBe("2026-12");
        expect(stepMonth("2026-05", "Home", "2026-03")).toBe("2026-03");
    });

    it("stays when the move goes out of the range", () => {
        expect(stepMonth("2026-01", "ArrowLeft", "2026-01")).toBe("2026-01");
        expect(stepMonth("2026-11", "ArrowDown", undefined, "2026-12")).toBe("2026-11");
    });

    it("ignores other keys", () => {
        expect(stepMonth("2026-05", "a")).toBeNull();
    });
});
