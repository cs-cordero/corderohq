import { useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ApiError } from "@corderohq/shared/apiError";
import { fetchNote, saveNote } from "../../api";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import PageHeader from "@corderohq/shared/components/PageHeader";
import SaveBar from "@corderohq/shared/components/SaveBar";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { useSavedFlash } from "@corderohq/shared/hooks/useSavedFlash";
import { parseNoteConflict } from "../../parsers";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import type { Note } from "../../types";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import { describeError } from "@corderohq/shared/ui/describeError";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import { canSave, countText, NOTE_MAX_LENGTH, noteLength, safeUrl, savedLine } from "./notes.logic";
import styles from "./Notes.module.css";

// The page has the only h1, so each Markdown heading goes down one level. Each link opens in a new tab.
const _COMPONENTS: Components = {
    h1: ({ children }) => <h2>{children}</h2>,
    h2: ({ children }) => <h3>{children}</h3>,
    h3: ({ children }) => <h4>{children}</h4>,
    h4: ({ children }) => <h5>{children}</h5>,
    h5: ({ children }) => <h6>{children}</h6>,
    a: ({ children, href, title }) => (
        <a href={href} title={title} target="_blank" rel="noopener noreferrer">
            {children}
        </a>
    ),
};

/**
 * The note as formatted text. React Markdown never renders raw HTML. The page also drops each image, so a note
 * cannot load a file from another site, and keeps only `http` and `https` links.
 */
function NoteView({ body }: { body: string }) {
    return (
        <article aria-label="Note" className={styles.note}>
            <Markdown
                remarkPlugins={[remarkGfm]}
                components={_COMPONENTS}
                urlTransform={safeUrl}
                disallowedElements={["img"]}
            >
                {body}
            </Markdown>
        </article>
    );
}

/** Read the newest note from the body of a 409. Return null if the body has another shape. */
function conflictNote(err: unknown): Note | null {
    if (!(err instanceof ApiError) || err.status !== 409) return null;
    try {
        return parseNoteConflict(JSON.parse(err.responseBody));
    } catch {
        return null;
    }
}

/** The shared household note: Markdown text that the page shows formatted. Edit changes it into a text box. */
export default function NotesPage() {
    const { data, error, reload } = useAsyncData("notes", fetchNote);
    // The note from the last save, or from a 409. It is newer than the loaded note.
    const [latest, setLatest] = useState<Note | null>(null);
    // The text of the editor. Null when the page shows the formatted note.
    const [draft, setDraft] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    // The newest note when another person saved while this user made changes.
    const [conflict, setConflict] = useState<Note | null>(null);
    const saved = useSavedFlash();

    const note = latest ?? data;
    const editing = draft !== null;
    const dirty = editing && note !== null && draft !== note.body;
    const tooLong = editing && noteLength(draft) > NOTE_MAX_LENGTH;
    const guard = useLeaveGuard(dirty);

    const startEdit = () => {
        if (note === null) return;
        setDraft(note.body);
        setSaveError(null);
        saved.dismiss();
    };

    const cancel = () => {
        setDraft(null);
        setSaveError(null);
        setConflict(null);
    };

    const save = async () => {
        if (note === null || draft === null || !canSave(draft, note)) return;
        setSaving(true);
        setSaveError(null);
        try {
            setLatest(await saveNote(draft, note.version));
            setDraft(null);
            saved.show("Note saved");
        } catch (err) {
            const newest = conflictNote(err);
            if (newest) setConflict(newest);
            else setSaveError(describeError(err));
        } finally {
            setSaving(false);
        }
    };

    // Drop the changes of this user, and show the note that the other person saved.
    const loadNewest = () => {
        if (conflict === null) return;
        setLatest(conflict);
        cancel();
    };

    return (
        <div className={styles.page}>
            <PageHeader
                title="Notes"
                note={note ? savedLine(note) : undefined}
                actions={
                    note !== null && !editing ? (
                        <Button variant="primary" icon="pencil" onClick={startEdit}>
                            Edit
                        </Button>
                    ) : undefined
                }
            />

            {error !== null && (
                <ErrorNotice
                    error={error}
                    onRetry={() => {
                        setLatest(null);
                        void reload();
                    }}
                />
            )}
            {note === null && error === null && <p className={styles.loading}>Loading…</p>}

            {note !== null && editing && (
                <section aria-label="Edit note" className={styles.editor}>
                    {conflict !== null && (
                        <div role="alert" className={styles.conflict}>
                            <p className={styles.conflictText}>
                                {conflict.updatedBy?.name ?? "Another person"} saved the note while you made changes.
                                Copy your text first if you want to keep it. Then load the newest note.
                            </p>
                            <Button variant="warn" onClick={loadNewest}>
                                Load the newest note
                            </Button>
                        </div>
                    )}
                    <label htmlFor="note-markdown" className={typeStyles.label}>
                        Markdown
                    </label>
                    <textarea
                        id="note-markdown"
                        className={styles.textarea}
                        value={draft}
                        onChange={(e) => {
                            setDraft(e.target.value);
                            setSaveError(null);
                        }}
                        spellCheck
                        placeholder="Write anything. Use # for a heading, - for a list, and **bold** for bold text."
                        aria-invalid={tooLong || undefined}
                        aria-describedby="note-count"
                    />
                    <div className={styles.foot}>
                        <span id="note-count" className={cx(styles.count, tooLong && styles.over)}>
                            {countText(draft)}
                        </span>
                    </div>
                    {tooLong && (
                        <p className={styles.problem}>The note is too long. Remove some text before you save.</p>
                    )}
                </section>
            )}

            {note !== null &&
                !editing &&
                (note.body.trim() === "" ? (
                    <EmptyState
                        title="No notes yet"
                        text="Keep plans, decisions, and reminders for the household here. The page shows the text with Markdown formatting after you save."
                        actions={
                            <Button variant="primary" onClick={startEdit}>
                                Write a note
                            </Button>
                        }
                    />
                ) : (
                    <NoteView body={note.body} />
                ))}

            <SaveBar
                count={0}
                summary={editing ? (dirty ? "Unsaved changes" : "No changes yet") : undefined}
                label="Save note"
                status={saveError ?? undefined}
                statusTone="error"
                saveLabel="Save"
                onSave={() => void save()}
                onDiscard={cancel}
                discardLabel="Cancel"
                saving={saving}
                saveDisabled={note === null || draft === null || !canSave(draft, note) || conflict !== null}
                savedMessage={saved.message}
                onDismissSaved={saved.dismiss}
            />

            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
