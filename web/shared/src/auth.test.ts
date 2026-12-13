import { describe, expect, it } from "vitest";
import { safeNextPath } from "./auth";

describe("safeNextPath", () => {
    it("keeps a path in the app, with its query", () => {
        expect(safeNextPath("/allocations?month=2026-11")).toBe("/allocations?month=2026-11");
        expect(safeNextPath("/")).toBe("/");
    });

    it("gives the home page for no value", () => {
        expect(safeNextPath(null)).toBe("/");
        expect(safeNextPath("")).toBe("/");
    });

    it("refuses a path to another site", () => {
        expect(safeNextPath("https://example.com/")).toBe("/");
        expect(safeNextPath("//example.com/")).toBe("/");
        expect(safeNextPath("/\\example.com/")).toBe("/");
        expect(safeNextPath("example.com")).toBe("/");
    });

    it("refuses the sign-in page itself", () => {
        expect(safeNextPath("/login")).toBe("/");
        expect(safeNextPath("/login?next=%2F")).toBe("/");
    });
});
