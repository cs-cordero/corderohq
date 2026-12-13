// The logic of `MoneyInput`. The user types digits only, and the last two digits are always the cents.

/** The content of a money input. */
export interface MoneyDraft {
    negative: boolean;
    /**
     * The digits with no leading zeros. The last two digits are the cents. "" is an empty box. "0" is a
     * zero that the user typed, or a zero that the parent gave.
     */
    digits: string;
}

/** One change to the text of the input. */
export type MoneyEdit = { kind: "insert"; text: string } | { kind: "deleteBackward" } | { kind: "deleteForward" };

/** A new draft, and the cursor position in its text. */
export interface MoneyEditResult {
    draft: MoneyDraft;
    caret: number;
}

export const EMPTY_DRAFT: MoneyDraft = { negative: false, digits: "" };

// 13 digits is 99,999,999,999.99. The value in millionths then stays below the largest safe integer.
const _MAX_DIGITS = 13;
const _MILLIONTHS_PER_CENT = 10_000;

function isDigit(ch: string): boolean {
    return ch >= "0" && ch <= "9";
}

function onlyDigits(text: string): string {
    return text.replace(/\D/g, "");
}

/**
 * Remove the leading zeros. If only zeros stay, an insert makes "0", because the user typed a zero. A
 * deletion makes "", because the user removed the amount.
 */
function normalizeDigits(raw: string, typed: boolean): string {
    const digits = raw.replace(/^0+/, "");
    if (digits !== "") return digits;
    return typed && raw !== "" ? "0" : "";
}

/** The text of the input, such as "1,234.56", "-0.05", or "-" for a lone minus sign. */
export function formatDraft(draft: MoneyDraft): string {
    const sign = draft.negative ? "-" : "";
    if (draft.digits === "") return sign;
    const padded = draft.digits.padStart(3, "0");
    const whole = padded.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return `${sign}${whole}.${padded.slice(-2)}`;
}

/** The value in millionths of a dollar. An empty box is null if it can be blank, and 0 if not. */
export function draftValue(draft: MoneyDraft, allowBlank: boolean): number | null {
    if (draft.digits === "") return allowBlank ? null : 0;
    const millionths = Number(draft.digits) * _MILLIONTHS_PER_CENT;
    return draft.negative && millionths !== 0 ? -millionths : millionths;
}

/** The draft for a value from the parent. A value with a part of a cent shows rounded to the cent. */
export function draftFromValue(value: number | null): MoneyDraft {
    if (value === null) return EMPTY_DRAFT;
    const cents = Math.round(Math.abs(value) / _MILLIONTHS_PER_CENT);
    return { negative: value < 0 && cents > 0, digits: String(cents) };
}

/**
 * The cursor position in `text` that has `digitsRight` digits to its right. It is the position just after
 * the digit before, so the cursor stays next to the digit that the user typed.
 */
export function caretForDigitsRight(text: string, digitsRight: number): number {
    if (digitsRight === 0) return text.length;
    let seen = 0;
    for (let i = text.length - 1; i >= 0; i--) {
        if (!isDigit(text[i])) continue;
        seen++;
        if (seen === digitsRight + 1) return i + 1;
    }
    return text.startsWith("-") ? 1 : 0;
}

/** The count of digits in `text` after the position `index`. */
export function digitsAfter(text: string, index: number): number {
    return onlyDigits(text.slice(index)).length;
}

/**
 * Apply one change at the selection `start` to `end` of the text. Backspace and Delete skip the commas
 * and the decimal point. A minus sign is accepted only at the start, and only if `allowNegative` is true.
 * Each other character is ignored. The result is null if nothing changes.
 */
export function applyEdit(
    draft: MoneyDraft,
    start: number,
    end: number,
    edit: MoneyEdit,
    allowNegative: boolean,
): MoneyEditResult | null {
    const text = formatDraft(draft);
    let from = Math.min(start, end);
    let to = Math.max(start, end);
    let inserted = "";
    let addSign = false;

    if (edit.kind === "insert") {
        const chars = edit.text.trim();
        addSign = allowNegative && from === 0 && (chars.startsWith("-") || chars.startsWith("−"));
        inserted = onlyDigits(chars);
        if (inserted === "" && !addSign) return null;
    } else if (from === to) {
        // With no selection, delete the next digit in the direction of the key, or the sign at the start.
        if (edit.kind === "deleteBackward") {
            let i = from - 1;
            while (i >= 0 && !isDigit(text[i]) && text[i] !== "-") i--;
            if (i < 0) return null;
            from = i;
            to = i + 1;
        } else {
            let i = from;
            while (i < text.length && !isDigit(text[i]) && text[i] !== "-") i++;
            if (i >= text.length) return null;
            from = i;
            to = i + 1;
        }
    }

    const removesSign = text.startsWith("-") && from === 0 && to > 0;
    const before = onlyDigits(text.slice(0, from));
    const after = onlyDigits(text.slice(to));
    const digits = normalizeDigits(before + inserted + after, inserted !== "");
    if (digits.length > _MAX_DIGITS) return null;

    const negative = addSign || (draft.negative && !removesSign);
    const next = { negative, digits };
    if (next.negative === draft.negative && next.digits === draft.digits) {
        return edit.kind === "insert" ? null : { draft, caret: from };
    }
    return { draft: next, caret: caretForDigitsRight(formatDraft(next), after.length) };
}

/**
 * Read a pasted text. It replaces the whole amount. A text with a decimal point is a normal amount, so
 * "12.5" is 12.50. A text with no decimal point is whole dollars, so "$1,234" is 1,234.00. The result is
 * null if the text has no digits.
 */
export function draftFromPaste(text: string, allowNegative: boolean): MoneyDraft | null {
    const trimmed = text.trim();
    const negative = allowNegative && (trimmed.startsWith("-") || trimmed.startsWith("−"));
    const point = trimmed.indexOf(".");
    const whole = onlyDigits(point === -1 ? trimmed : trimmed.slice(0, point));
    const cents = point === -1 ? "" : onlyDigits(trimmed.slice(point + 1));
    if (whole === "" && cents === "") return null;
    const digits = normalizeDigits(whole + cents.padEnd(2, "0").slice(0, 2), true);
    if (digits.length > _MAX_DIGITS) return null;
    return { negative, digits };
}

/**
 * Read the whole text of the input. Only a change that the component did not handle itself uses this,
 * such as a cut. The result is null if the text has too many digits.
 */
export function draftFromText(text: string, allowNegative: boolean): MoneyDraft | null {
    const raw = onlyDigits(text);
    const digits = normalizeDigits(raw, true);
    if (digits.length > _MAX_DIGITS) return null;
    return { negative: allowNegative && text.trimStart().startsWith("-"), digits };
}

/** The draft when the input loses the focus. A lone minus sign, or a negative zero, becomes a zero. */
export function finishDraft(draft: MoneyDraft): MoneyDraft {
    if (draft.negative && /^0*$/.test(draft.digits)) return { negative: false, digits: "0" };
    return draft;
}
