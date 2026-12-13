import type { Note } from "../../types";

/** The maximum length of the note. The server has the same limit, and counts in the same way. */
export const NOTE_MAX_LENGTH = 50_000;

const _NOTE_TZ = "America/New_York";

/**
 * Return the length of the text in Unicode code points. The server counts with Python `len()`, which also counts code
 * points. `text.length` counts UTF-16 units, so an emoji counts as 2 there.
 */
export function noteLength(text: string): number {
    return [...text].length;
}

/** The counter under the editor, such as "1,234 / 50,000 characters". */
export function countText(text: string): string {
    return `${noteLength(text).toLocaleString("en-US")} / ${NOTE_MAX_LENGTH.toLocaleString("en-US")} characters`;
}

/** True when the editor holds a change that the user can save. */
export function canSave(draft: string, note: Note): boolean {
    return draft !== note.body && noteLength(draft) <= NOTE_MAX_LENGTH;
}

/** The line under the title, such as "Saved Dec 11 at 8:42 PM by Chris". The year shows only for an older year. */
export function savedLine(note: Note, now: Date = new Date()): string {
    if (note.updatedAt === null) return "Not saved yet";
    const savedAt = new Date(note.updatedAt);
    const year = (date: Date) => date.toLocaleDateString("en-US", { year: "numeric", timeZone: _NOTE_TZ });
    const date = savedAt.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        ...(year(savedAt) === year(now) ? {} : { year: "numeric" }),
        timeZone: _NOTE_TZ,
    });
    const time = savedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: _NOTE_TZ });
    const by = note.updatedBy ? ` by ${note.updatedBy.name}` : "";
    return `Saved ${date} at ${time}${by}`;
}

/** Keep only an `http` or an `https` link. Any other link, such as `javascript:`, becomes an empty link. */
export function safeUrl(url: string): string {
    return /^https?:\/\//i.test(url) ? url : "";
}
