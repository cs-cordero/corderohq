import { type DragEvent, useRef, useState } from "react";
import { ApiError } from "@corderohq/shared/apiError";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import PageHeader from "@corderohq/shared/components/PageHeader";
import SaveBar from "@corderohq/shared/components/SaveBar";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { useSavedFlash } from "@corderohq/shared/hooks/useSavedFlash";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Icon from "@corderohq/shared/ui/Icon";
import { analyzeUpload, commitUpload, createUpload, fetchLedger, uploadFile } from "../../api";
import { errorText } from "../../errorText";
import { parseFieldErrors } from "../../parsers";
import type { Rejection } from "../../types";
import pageStyles from "../../app/Page.module.css";
import { cellKey, patientLabel, placeServerErrors, type RowRules, rulesOf } from "../ledger/ledger.logic";
import {
    acceptText,
    ENTRY_COLUMNS,
    type EntryColumn,
    entryCountText,
    entryProblem,
    type EntryField,
    fileProblem,
    formatBytes,
    type ReviewEntry,
    toReviewEntries,
} from "./upload.logic";
import styles from "./Upload.module.css";

/**
 * The step of an upload. "uploading" and "reading" run the request. "review" holds the entries of the analysis.
 * "rejected" holds the parts that are not eligible. "stored" holds the URI of a receipt that went to receipts/.
 */
type Step =
    | { kind: "idle" }
    | { kind: "uploading" }
    | { kind: "reading" }
    | { kind: "review"; uploadId: string; rejections: Rejection[] }
    | { kind: "rejected"; rejections: Rejection[] }
    | { kind: "stored"; receiptS3Uri: string };

/** The upload that S3 holds already. "Force store this receipt" analyzes it again with no new upload. */
interface Uploaded {
    key: string;
    filename: string;
    contentType: string;
}

/** Upload one receipt, read it with Claude, review the entries, and add them to the ledger. */
export default function UploadPage() {
    const { data: ledger, error: loadError, reload } = useAsyncData("upload-ledger", fetchLedger);
    const [file, setFile] = useState<File | null>(null);
    const [forceStore, setForceStore] = useState(false);
    const [storeOnly, setStoreOnly] = useState(false);
    const [step, setStep] = useState<Step>({ kind: "idle" });
    const [uploaded, setUploaded] = useState<Uploaded | null>(null);
    const [entries, setEntries] = useState<ReviewEntry[]>([]);
    const [problem, setProblem] = useState<string | null>(null);
    const [serverProblems, setServerProblems] = useState<ReadonlyMap<string, string>>(new Map());
    const [saving, setSaving] = useState(false);
    const [dragging, setDragging] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const saved = useSavedFlash();
    const guard = useLeaveGuard(step.kind === "review");

    if (ledger === null) {
        return (
            <div className={pageStyles.page}>
                <PageHeader title="Upload Receipt" />
                {loadError !== null ? (
                    <ErrorNotice error={loadError} onRetry={() => void reload()} />
                ) : (
                    <p className={styles.muted}>Loading…</p>
                )}
            </div>
        );
    }

    const rules: RowRules = rulesOf(ledger);
    const limits = ledger.limits;
    const busy = step.kind === "uploading" || step.kind === "reading";
    const idle = step.kind === "idle";
    const cellProblem = (entry: ReviewEntry, field: EntryField) =>
        serverProblems.get(cellKey(entry.key, field)) ?? entryProblem(entry, field, rules, limits.earliestEligibleDate);
    const invalid = entries.some((entry) => ENTRY_COLUMNS.some((column) => cellProblem(entry, column.field) !== null));

    const reset = () => {
        setFile(null);
        setForceStore(false);
        setStoreOnly(false);
        setStep({ kind: "idle" });
        setUploaded(null);
        setEntries([]);
        setProblem(null);
        setServerProblems(new Map());
    };

    const choose = (chosen: File | undefined) => {
        if (!chosen || !idle) return;
        setProblem(fileProblem(chosen, limits));
        setFile(chosen);
        saved.dismiss();
    };

    const onDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragging(false);
        choose(event.dataTransfer.files[0]);
    };

    // Analyze the upload, and go on to the step of the result.
    const analyze = async (target: Uploaded, mode: { forceStore: boolean; storeOnly: boolean }) => {
        setStep({ kind: "reading" });
        const result = await analyzeUpload(target, mode);
        if (result.kind === "stored") {
            setStep({ kind: "stored", receiptS3Uri: result.receiptS3Uri });
        } else if (result.entries.length === 0) {
            setStep({ kind: "rejected", rejections: result.rejections });
        } else {
            setEntries(toReviewEntries(result.entries));
            setStep({ kind: "review", uploadId: result.uploadId, rejections: result.rejections });
        }
    };

    const run = async (work: () => Promise<void>) => {
        setProblem(null);
        try {
            await work();
        } catch (err) {
            setStep({ kind: "idle" });
            setProblem(errorText(err));
        }
    };

    const upload = () =>
        run(async () => {
            if (!file || fileProblem(file, limits)) return;
            setStep({ kind: "uploading" });
            const target = await createUpload(file.name, file.type, file.size);
            await uploadFile(target, file);
            const done = { key: target.key, filename: file.name, contentType: file.type };
            setUploaded(done);
            await analyze(done, { forceStore, storeOnly });
        });

    const forceAgain = () =>
        run(async () => {
            if (!uploaded) return;
            setForceStore(true);
            await analyze(uploaded, { forceStore: true, storeOnly: false });
        });

    const changeEntry = (key: string, field: EntryField, value: string) => {
        setEntries((current) => current.map((entry) => (entry.key === key ? { ...entry, [field]: value } : entry)));
        if (serverProblems.has(cellKey(key, field))) {
            const next = new Map(serverProblems);
            next.delete(cellKey(key, field));
            setServerProblems(next);
        }
    };

    const save = async () => {
        if (step.kind !== "review") return;
        const sent = entries;
        setSaving(true);
        setProblem(null);
        try {
            const result = await commitUpload(step.uploadId, sent);
            reset();
            saved.show(
                result.added === 1 ? "Added 1 entry to the ledger." : `Added ${result.added} entries to the ledger.`,
            );
        } catch (err) {
            // A 400 holds the problem of each cell. The server checks the same rules as the page.
            const fieldErrors =
                err instanceof ApiError && err.status === 400 ? parseFieldErrors(err.responseBody) : null;
            if (fieldErrors) {
                const placed = placeServerErrors(fieldErrors, sent);
                setServerProblems(placed.cells);
                setProblem(placed.general[0] ?? "The server refused some cells. Fix the cells outlined in orange.");
            } else {
                setProblem(errorText(err));
            }
        } finally {
            setSaving(false);
        }
    };

    const stageText = step.kind === "uploading" ? "Uploading…" : step.kind === "reading" ? "Reading the receipt…" : "";
    const status =
        problem ??
        (invalid
            ? "Fix the cells outlined in orange."
            : entries.length
              ? "Save to add them to the ledger"
              : "Nothing to add");

    return (
        <div className={pageStyles.page}>
            <PageHeader title="Upload Receipt" />

            <section aria-label="Receipt" className={styles.receipt}>
                <div className={styles.fileColumn}>
                    {file === null ? (
                        <div
                            className={cx(styles.drop, dragging && styles.dropActive)}
                            onDragOver={(e) => {
                                e.preventDefault();
                                setDragging(true);
                            }}
                            onDragLeave={() => setDragging(false)}
                            onDrop={onDrop}
                        >
                            <Icon name="upload" size={28} className={styles.dropIcon} />
                            <Button size="page" onClick={() => fileInput.current?.click()}>
                                Browse or Drag Here
                            </Button>
                            <span className={styles.muted}>{acceptText(limits)}</span>
                        </div>
                    ) : (
                        <div className={styles.chosen}>
                            <Icon name="upload" size={22} className={styles.dropIcon} />
                            <div className={styles.fileText}>
                                <span className={styles.fileName}>{file.name}</span>
                                <span className={cx(styles.muted, styles.num)}>{formatBytes(file.size)}</span>
                            </div>
                            {idle && (
                                <button
                                    type="button"
                                    className={styles.removeFile}
                                    aria-label="Remove file"
                                    onClick={() => {
                                        setFile(null);
                                        setProblem(null);
                                    }}
                                >
                                    <Icon name="close" size={16} />
                                </button>
                            )}
                        </div>
                    )}
                    <input
                        ref={fileInput}
                        type="file"
                        hidden
                        accept={limits.contentTypes.join(",")}
                        onChange={(e) => {
                            choose(e.target.files?.[0]);
                            e.target.value = "";
                        }}
                    />
                </div>

                <div className={styles.optionColumn}>
                    <div role="group" aria-label="Options" className={styles.options}>
                        <label className={styles.option}>
                            <input
                                type="checkbox"
                                checked={forceStore}
                                disabled={!idle || storeOnly}
                                onChange={(e) => setForceStore(e.target.checked)}
                            />
                            <span className={styles.optionText}>
                                <span>Force store</span>
                                <span className={styles.muted}>Skip the eligibility check</span>
                            </span>
                        </label>
                        <label className={styles.option}>
                            <input
                                type="checkbox"
                                checked={storeOnly}
                                disabled={!idle}
                                onChange={(e) => setStoreOnly(e.target.checked)}
                            />
                            <span className={styles.optionText}>
                                <span>Store only</span>
                                <span className={styles.muted}>Archive without analyzing</span>
                            </span>
                        </label>
                    </div>
                    <div className={styles.go}>
                        <Button
                            variant="primary"
                            className={styles.uploadButton}
                            disabled={!file || !idle || fileProblem(file, limits) !== null}
                            busy={busy}
                            busyLabel={stageText}
                            onClick={() => void upload()}
                        >
                            {storeOnly ? "Upload" : "Upload & analyze"}
                        </Button>
                        <span role="status" className={cx(styles.stage, problem !== null && idle && styles.problem)}>
                            {busy ? stageText : idle ? (problem ?? "") : ""}
                        </span>
                    </div>
                </div>
            </section>

            {step.kind === "review" && (
                <section aria-label="Review entries" className={styles.section}>
                    <h2 className={styles.heading}>Preview Unsaved Entries</h2>
                    {step.rejections.length > 0 && (
                        <Rejections rejections={step.rejections} intro="Not added, because not eligible:" />
                    )}
                    <div className={styles.wideOnly}>
                        <div className={styles.tableBox}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        {ENTRY_COLUMNS.map((column) => (
                                            <th
                                                key={column.field}
                                                scope="col"
                                                className={cx(
                                                    typeStyles.label,
                                                    column.kind === "money" && styles.right,
                                                )}
                                            >
                                                {column.label}
                                            </th>
                                        ))}
                                        <th aria-label="Remove" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {entries.map((entry, index) => (
                                        <tr key={entry.key}>
                                            {ENTRY_COLUMNS.map((column) => (
                                                <td key={column.field} className={styles.cellBox}>
                                                    <EntryInput
                                                        entry={entry}
                                                        column={column}
                                                        label={`${column.label}, entry ${index + 1}`}
                                                        rules={rules}
                                                        problem={cellProblem(entry, column.field)}
                                                        className={styles.cell}
                                                        onChange={changeEntry}
                                                    />
                                                </td>
                                            ))}
                                            <td className={styles.cellBox}>
                                                <button
                                                    type="button"
                                                    className={styles.removeEntry}
                                                    aria-label={`Remove entry ${index + 1}`}
                                                    onClick={() =>
                                                        setEntries(entries.filter((e) => e.key !== entry.key))
                                                    }
                                                >
                                                    <Icon name="close" size={14} />
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                    <div className={styles.narrowOnly}>
                        {entries.map((entry, index) => (
                            <article key={entry.key} className={styles.entryCard}>
                                <div className={styles.entryHead}>
                                    <span className={typeStyles.label}>Entry {index + 1}</span>
                                    <Button onClick={() => setEntries(entries.filter((e) => e.key !== entry.key))}>
                                        Remove
                                    </Button>
                                </div>
                                {ENTRY_COLUMNS.map((column) => {
                                    const message = cellProblem(entry, column.field);
                                    return (
                                        <label key={column.field} className={styles.formField}>
                                            <span className={typeStyles.label}>{column.label}</span>
                                            <EntryInput
                                                entry={entry}
                                                column={column}
                                                rules={rules}
                                                problem={message}
                                                className={styles.formControl}
                                                onChange={changeEntry}
                                            />
                                            {message !== null && <span className={styles.problem}>{message}</span>}
                                        </label>
                                    );
                                })}
                            </article>
                        ))}
                    </div>
                    {entries.length === 0 && <p className={styles.muted}>No entries left. Discard to start over.</p>}
                </section>
            )}

            {step.kind === "rejected" && (
                <section aria-label="Not eligible" className={cx(styles.section, styles.narrowSection)}>
                    <h2 className={styles.heading}>Not eligible</h2>
                    <Rejections rejections={step.rejections} title={file?.name} />
                    <div className={styles.buttons}>
                        <Button onClick={() => void forceAgain()}>Force store this receipt</Button>
                        <Button onClick={reset}>Upload another</Button>
                    </div>
                </section>
            )}

            {step.kind === "stored" && (
                <section aria-label="Stored" className={cx(styles.section, styles.narrowSection)}>
                    <h2 className={cx(styles.heading, styles.storedHeading)}>
                        <Icon name="check" size={20} className={styles.accent} />
                        Stored
                    </h2>
                    <div className={styles.box}>
                        <span className={typeStyles.label}>Archived at</span>
                        <code className={cx(styles.num, styles.uri)}>{step.receiptS3Uri}</code>
                        <span className={styles.muted}>Not added to the ledger.</span>
                    </div>
                    <div>
                        <Button onClick={reset}>Upload another</Button>
                    </div>
                </section>
            )}

            <SaveBar
                count={0}
                summary={step.kind === "review" ? entryCountText(entries.length) : undefined}
                label="Save the entries"
                status={step.kind === "review" ? status : undefined}
                statusTone={problem !== null || invalid ? "error" : "normal"}
                saveLabel="Save"
                onSave={() => void save()}
                onDiscard={reset}
                saving={saving}
                saveDisabled={invalid || entries.length === 0}
                savedMessage={saved.message}
                onDismissSaved={saved.dismiss}
            />

            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}

interface EntryInputProps {
    entry: ReviewEntry;
    column: EntryColumn;
    /** The name for a screen reader, when no visible label names the field. */
    label?: string;
    rules: RowRules;
    problem: string | null;
    className: string;
    onChange: (key: string, field: EntryField, value: string) => void;
}

function EntryInput({ entry, column, label, rules, problem, className, onChange }: EntryInputProps) {
    const common = {
        className: cx(
            className,
            (column.kind === "date" || column.kind === "money") && styles.num,
            problem !== null && styles.invalid,
        ),
        "aria-label": label,
        "aria-invalid": problem !== null || undefined,
        title: problem ?? undefined,
        value: entry[column.field],
    };
    if (column.kind === "patient" || column.kind === "category") {
        const options =
            column.kind === "patient"
                ? rules.patients.map((p) => ({ value: p, label: patientLabel(p) }))
                : [{ value: "", label: "—" }, ...rules.categories.map((c) => ({ value: c, label: c }))];
        return (
            <select {...common} onChange={(e) => onChange(entry.key, column.field, e.target.value)}>
                {options.map((option) => (
                    <option key={option.value} value={option.value}>
                        {option.label}
                    </option>
                ))}
            </select>
        );
    }
    return (
        <input
            {...common}
            inputMode={column.kind === "money" ? "decimal" : undefined}
            placeholder={column.kind === "date" ? "YYYY-MM-DD" : undefined}
            onChange={(e) => onChange(entry.key, column.field, e.target.value)}
        />
    );
}

function Rejections({ rejections, title, intro }: { rejections: Rejection[]; title?: string; intro?: string }) {
    return (
        <div className={styles.rejections}>
            {title && <span className={styles.fileName}>{title}</span>}
            {intro && <span>{intro}</span>}
            {rejections.map((rejection, index) => (
                <div key={index} className={styles.rejection}>
                    <span>{rejection.description}</span>
                    <span className={styles.muted}>{rejection.reasoning}</span>
                </div>
            ))}
            {rejections.length === 0 && <span className={styles.muted}>The analysis found no eligible expense.</span>}
        </div>
    );
}
