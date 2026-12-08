import { describe, expect, it } from "vitest";
import { editability, graceLastDay } from "./editability";

// Noon UTC is inside the same calendar day in ET.
const NOV_7 = new Date("2026-11-07T12:00:00Z");
const NOV_8 = new Date("2026-11-08T12:00:00Z");

describe("editability", () => {
    it("gives the state of each month", () => {
        expect(editability("2026-11", NOV_7)).toBe("EDITABLE");
        expect(editability("2027-11", NOV_7)).toBe("EDITABLE");
        expect(editability("2027-12", NOV_7)).toBe("LOCKED");
        expect(editability("2026-10", NOV_7)).toBe("GRACE");
        expect(editability("2026-10", NOV_8)).toBe("LOCKED");
        expect(editability("2026-09", NOV_7)).toBe("LOCKED");
    });
});

describe("graceLastDay", () => {
    it("is day 7 of the next month", () => {
        expect(graceLastDay("2026-10")).toBe("2026-11-07");
        expect(graceLastDay("2026-12")).toBe("2027-01-07");
    });
});
