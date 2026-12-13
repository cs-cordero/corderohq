import { describe, expect, it } from "vitest";
import type { Note } from "../../types";
import { canSave, countText, NOTE_MAX_LENGTH, noteLength, safeUrl, savedLine } from "./notes.logic";

function note(fields: Partial<Note> = {}): Note {
    return {
        body: "# Plan",
        version: 3,
        updatedAt: "2026-12-12T01:42:00Z",
        updatedBy: { sub: "sub-1", name: "Chris" },
        ...fields,
    };
}

describe("noteLength", () => {
    it("counts an emoji as one character, as the server does", () => {
        expect(noteLength("a😀b")).toBe(3);
        expect("a😀b".length).toBe(4);
    });
});

describe("countText", () => {
    it("shows the count and the limit with separators", () => {
        expect(countText("a".repeat(1234))).toBe("1,234 / 50,000 characters");
    });
});

describe("canSave", () => {
    it("is false when the text did not change", () => {
        expect(canSave("# Plan", note())).toBe(false);
    });

    it("is true for a change, and for an empty note", () => {
        expect(canSave("# New plan", note())).toBe(true);
        expect(canSave("", note())).toBe(true);
    });

    it("is true at the limit and false over it", () => {
        expect(canSave("😀".repeat(NOTE_MAX_LENGTH), note())).toBe(true);
        expect(canSave("a".repeat(NOTE_MAX_LENGTH + 1), note())).toBe(false);
    });
});

describe("savedLine", () => {
    const now = new Date("2026-12-12T15:00:00Z");

    it("shows the date and the time in Eastern time, and the name", () => {
        expect(savedLine(note(), now)).toBe("Saved Dec 11 at 8:42 PM by Chris");
    });

    it("shows the year for an older year", () => {
        const older = note({ updatedAt: "2025-03-04T17:05:00Z" });
        expect(savedLine(older, now)).toBe("Saved Mar 4, 2025 at 12:05 PM by Chris");
    });

    it("says that a note with no save is not saved yet", () => {
        expect(savedLine(note({ version: 0, updatedAt: null, updatedBy: null }), now)).toBe("Not saved yet");
    });
});

describe("safeUrl", () => {
    it("keeps http and https links", () => {
        expect(safeUrl("https://example.com/a")).toBe("https://example.com/a");
        expect(safeUrl("HTTP://example.com")).toBe("HTTP://example.com");
    });

    it("removes every other link", () => {
        expect(safeUrl("javascript:alert(1)")).toBe("");
        expect(safeUrl("data:text/html,x")).toBe("");
        expect(safeUrl("/transactions")).toBe("");
    });
});
