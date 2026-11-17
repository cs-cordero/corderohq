import { describe, expect, it } from "vitest";
import { readMoneyInput } from "./MoneyInput";

describe("readMoneyInput", () => {
    it("reads an amount with a dollar sign and commas", () => {
        expect(readMoneyInput("$1,100.50")).toEqual({ raw: "$1,100.50", value: 1_100_500_000, invalid: false });
    });

    it("treats a blank text as no value, and not as a problem", () => {
        expect(readMoneyInput("  ")).toEqual({ raw: "  ", value: null, invalid: false });
    });

    it("marks a bad text as invalid", () => {
        expect(readMoneyInput("abc")).toEqual({ raw: "abc", value: null, invalid: true });
    });

    it("marks a negative amount as invalid unless the input allows it", () => {
        expect(readMoneyInput("-5").invalid).toBe(true);
        expect(readMoneyInput("-5", true)).toEqual({ raw: "-5", value: -5_000_000, invalid: false });
    });
});
