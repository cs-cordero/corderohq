import { describe, expect, it } from "vitest";
import { readMonthParam } from "./useMonthParam";

describe("readMonthParam", () => {
    it("reads a valid month", () => {
        expect(readMonthParam(new URLSearchParams("month=2026-11"))).toBe("2026-11");
        expect(readMonthParam(new URLSearchParams("view=arrange&month=2027-01"))).toBe("2027-01");
    });

    it("gives null for no value or a bad value", () => {
        expect(readMonthParam(new URLSearchParams(""))).toBeNull();
        expect(readMonthParam(new URLSearchParams("month=2026-13"))).toBeNull();
        expect(readMonthParam(new URLSearchParams("month=2026-00"))).toBeNull();
        expect(readMonthParam(new URLSearchParams("month=2026-1"))).toBeNull();
        expect(readMonthParam(new URLSearchParams("month=nov"))).toBeNull();
    });
});
