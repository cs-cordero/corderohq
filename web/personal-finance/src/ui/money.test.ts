import { describe, expect, it } from "vitest";
import {
    applyEdit,
    caretForDigitsRight,
    draftFromPaste,
    draftFromText,
    draftFromValue,
    draftValue,
    EMPTY_DRAFT,
    finishDraft,
    formatDraft,
    type MoneyDraft,
    type MoneyEdit,
} from "./money";

function draft(digits: string, negative = false): MoneyDraft {
    return { negative, digits };
}

/** Type each character of `text` at the end of the input, as a user does. */
function typeAll(text: string, allowNegative = false): MoneyDraft {
    let current = EMPTY_DRAFT;
    for (const ch of text) {
        const end = formatDraft(current).length;
        const result = applyEdit(current, end, end, { kind: "insert", text: ch }, allowNegative);
        if (result) current = result.draft;
    }
    return current;
}

function edit(start: MoneyDraft, from: number, to: number, change: MoneyEdit, allowNegative = false) {
    const result = applyEdit(start, from, to, change, allowNegative);
    return result && { text: formatDraft(result.draft), caret: result.caret };
}

describe("formatDraft", () => {
    it("shows the last two digits as the cents, with commas", () => {
        expect(formatDraft(draft("5"))).toBe("0.05");
        expect(formatDraft(draft("123"))).toBe("1.23");
        expect(formatDraft(draft("123456"))).toBe("1,234.56");
        expect(formatDraft(draft("123456789", true))).toBe("-1,234,567.89");
    });

    it("shows an empty box as no text, and a lone minus sign as a minus sign", () => {
        expect(formatDraft(EMPTY_DRAFT)).toBe("");
        expect(formatDraft(draft("", true))).toBe("-");
        expect(formatDraft(draft("0"))).toBe("0.00");
    });
});

describe("typing", () => {
    it("fills the cents first", () => {
        expect(formatDraft(typeAll("123"))).toBe("1.23");
        expect(formatDraft(typeAll("123456"))).toBe("1,234.56");
    });

    it("removes the leading zeros", () => {
        expect(formatDraft(typeAll("00001234"))).toBe("12.34");
    });

    it("keeps a typed zero, so that it is different from an empty box", () => {
        expect(typeAll("0")).toEqual(draft("0"));
        expect(typeAll("000")).toEqual(draft("0"));
    });

    it("ignores each character that is not a digit", () => {
        expect(formatDraft(typeAll("1a2.b3,"))).toBe("1.23");
    });

    it("accepts a minus sign only at the start, and only if the input allows it", () => {
        expect(formatDraft(typeAll("-123", true))).toBe("-1.23");
        expect(formatDraft(typeAll("12-3", true))).toBe("1.23");
        expect(formatDraft(typeAll("-123"))).toBe("1.23");
    });

    it("stops at 13 digits", () => {
        expect(formatDraft(typeAll("12345678901234567"))).toBe("12,345,678,901.23");
    });
});

describe("applyEdit", () => {
    it("inserts a digit in the middle and keeps the cursor after it", () => {
        // "1,234.56" with the cursor between the 2 and the 3.
        expect(edit(draft("123456"), 3, 3, { kind: "insert", text: "9" })).toEqual({ text: "12,934.56", caret: 4 });
    });

    it("replaces the selection with the typed digit", () => {
        expect(edit(draft("123456"), 0, 8, { kind: "insert", text: "7" })).toEqual({ text: "0.07", caret: 4 });
    });

    it("deletes the digit before the cursor, and skips a comma", () => {
        // The cursor is just after the comma of "1,234.56".
        expect(edit(draft("123456"), 2, 2, { kind: "deleteBackward" })).toEqual({ text: "234.56", caret: 0 });
        // The cursor is at the end.
        expect(edit(draft("123456"), 8, 8, { kind: "deleteBackward" })).toEqual({ text: "123.45", caret: 6 });
    });

    it("deletes the digit after the cursor, and skips the decimal point", () => {
        // The cursor is just before the decimal point of "1,234.56".
        expect(edit(draft("123456"), 5, 5, { kind: "deleteForward" })).toEqual({ text: "123.46", caret: 5 });
    });

    it("makes an empty box when the user deletes the whole amount", () => {
        const result = applyEdit(draft("5"), 0, 4, { kind: "deleteBackward" }, false);
        expect(result?.draft).toEqual(EMPTY_DRAFT);
    });

    it("removes the sign with Backspace just after it", () => {
        expect(edit(draft("500", true), 1, 1, { kind: "deleteBackward" }, true)).toEqual({ text: "5.00", caret: 0 });
    });

    it("returns null when nothing changes", () => {
        expect(applyEdit(draft("123"), 0, 0, { kind: "deleteBackward" }, false)).toBeNull();
        expect(applyEdit(draft("123"), 4, 4, { kind: "insert", text: "x" }, false)).toBeNull();
    });
});

describe("caretForDigitsRight", () => {
    it("puts the cursor just after the digit before", () => {
        expect(caretForDigitsRight("1,234.56", 5)).toBe(1);
        expect(caretForDigitsRight("1,234.56", 0)).toBe(8);
        expect(caretForDigitsRight("-1.23", 3)).toBe(1);
    });
});

describe("draftFromPaste", () => {
    it("reads a text with a decimal point as a normal amount", () => {
        expect(draftFromPaste("12.5", false)).toEqual(draft("1250"));
        expect(draftFromPaste("$1,234.567", false)).toEqual(draft("123456"));
    });

    it("reads a text with no decimal point as whole dollars", () => {
        expect(draftFromPaste("$1,234", false)).toEqual(draft("123400"));
    });

    it("keeps the sign only if the input allows it", () => {
        expect(draftFromPaste("-12.50", true)).toEqual(draft("1250", true));
        expect(draftFromPaste("-12.50", false)).toEqual(draft("1250"));
    });

    it("ignores a text with no digits", () => {
        expect(draftFromPaste("abc", false)).toBeNull();
    });
});

describe("draftFromText", () => {
    it("reads the digits and the sign of the whole text", () => {
        expect(draftFromText("-1,2345.6", true)).toEqual(draft("123456", true));
        expect(draftFromText("", false)).toEqual(EMPTY_DRAFT);
    });
});

describe("values", () => {
    it("gives the value in millionths", () => {
        expect(draftValue(draft("123456"), false)).toBe(1_234_560_000);
        expect(draftValue(draft("5", true), false)).toBe(-50_000);
    });

    it("gives an empty box as null or 0", () => {
        expect(draftValue(EMPTY_DRAFT, true)).toBeNull();
        expect(draftValue(EMPTY_DRAFT, false)).toBe(0);
        expect(draftValue(draft("", true), false)).toBe(0);
    });

    it("makes a draft from a value, rounded to the cent", () => {
        expect(draftFromValue(null)).toEqual(EMPTY_DRAFT);
        expect(draftFromValue(0)).toEqual(draft("0"));
        expect(draftFromValue(1_234_565_000)).toEqual(draft("123457"));
        expect(draftFromValue(-50_000)).toEqual(draft("5", true));
    });
});

describe("finishDraft", () => {
    it("makes a lone minus sign or a negative zero into a zero when the input loses the focus", () => {
        expect(finishDraft(draft("", true))).toEqual(draft("0"));
        expect(finishDraft(draft("0", true))).toEqual(draft("0"));
        expect(finishDraft(draft("5", true))).toEqual(draft("5", true));
    });
});
