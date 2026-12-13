import { describe, expect, it } from "vitest";
import { type DraftMap, removeDraft, removeDraftsWhere, renameDraftKey, setDraft } from "./draftMap";

function mapOf(entries: [string, string][]): DraftMap<string> {
    return new Map(entries);
}

describe("draftMap", () => {
    it("sets a draft and does not change the input map", () => {
        const before = mapOf([["a", "1"]]);
        const after = setDraft(before, "b", "2");
        expect([...after]).toEqual([
            ["a", "1"],
            ["b", "2"],
        ]);
        expect([...before]).toEqual([["a", "1"]]);
    });

    it("returns the same map when a set or a remove changes nothing", () => {
        const drafts = mapOf([["a", "1"]]);
        expect(setDraft(drafts, "a", "1")).toBe(drafts);
        expect(removeDraft(drafts, "x")).toBe(drafts);
        expect(removeDraftsWhere(drafts, () => false)).toBe(drafts);
        expect(renameDraftKey(drafts, "x", "y")).toBe(drafts);
        expect(renameDraftKey(drafts, "a", "a")).toBe(drafts);
    });

    it("removes one draft", () => {
        const drafts = mapOf([
            ["a", "1"],
            ["b", "2"],
        ]);
        expect([...removeDraft(drafts, "a")]).toEqual([["b", "2"]]);
    });

    it("removes the drafts that a test selects", () => {
        const drafts = mapOf([
            ["a", "1"],
            ["b", "2"],
            ["c", "3"],
        ]);
        const after = removeDraftsWhere(drafts, (key, value) => key === "a" || value === "3");
        expect([...after]).toEqual([["b", "2"]]);
    });

    it("moves a draft from a temporary key to the real key, in the same position", () => {
        const drafts = mapOf([
            ["a", "1"],
            ["new-1", "2"],
            ["c", "3"],
        ]);
        expect([...renameDraftKey(drafts, "new-1", "b")]).toEqual([
            ["a", "1"],
            ["b", "2"],
            ["c", "3"],
        ]);
    });

    it("replaces an old draft at the new key when it moves a draft", () => {
        const drafts = mapOf([
            ["b", "old"],
            ["new-1", "2"],
        ]);
        expect([...renameDraftKey(drafts, "new-1", "b")]).toEqual([["b", "2"]]);
    });
});
