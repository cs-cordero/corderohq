import { useState } from "react";
import { useNavigate } from "react-router";
import { useAdmin } from "../../admin";
import { ApiError } from "@corderohq/shared/apiError";
import {
    commitTransactions,
    fetchAllAccounts,
    fetchAllCategories,
    fetchTransactions,
    uploadTransactions,
} from "../../api";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import PageHeader from "@corderohq/shared/components/PageHeader";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { parseCommitValidationsFromError } from "../../parsers";
import { type Account, canTakeUpload } from "../../types";
import Button, { LinkButton } from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import { describeError } from "@corderohq/shared/ui/describeError";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Icon from "@corderohq/shared/ui/Icon";
import {
    acceptFlag,
    applyCommitValidations,
    commitBody,
    commitRowsOf,
    type ImportRow,
    NO_ROWS_MESSAGE,
    newestMonth,
    type PairInfo,
    pairInfoMap,
    pairMonths,
    restoreRow,
    rowsFromUpload,
    updateRow,
} from "./import.logic";
import styles from "./Import.module.css";
import ReviewStep, { type Review } from "./ReviewStep";
import UploadStep from "./UploadStep";

type Step =
    | { kind: "upload" }
    | { kind: "review"; review: Review }
    | { kind: "done"; count: number; skipped: number; accountName: string; month: string | null };

const _STEPS = [
    { kind: "upload", label: "Upload" },
    { kind: "review", label: "Review" },
    { kind: "done", label: "Done" },
] as const;

async function loadLists() {
    const [accounts, categories] = await Promise.all([fetchAllAccounts(), fetchAllCategories()]);
    return { accounts, categories };
}

/**
 * Upload the file, and load the saved transactions that the transfer matches name. Without those, the
 * detail line of a match is a general text, so a failure of that second load does not stop the review.
 */
async function loadReview(csvText: string, accountId: string, flipSigns: boolean, accounts: readonly Account[]) {
    const result = await uploadTransactions(csvText, accountId, flipSigns);
    const rows = rowsFromUpload(result);
    let pairs: ReadonlyMap<string, PairInfo> = new Map();
    try {
        const saved = await Promise.all(pairMonths(rows).map((month) => fetchTransactions(month)));
        pairs = pairInfoMap(saved.flat(), accounts);
    } catch {
        // The detail line then says "a saved transfer".
    }
    return { signCheck: result.signCheck, rows, pairs };
}

function countText(count: number, one: string, many: string): string {
    return `${count} ${count === 1 ? one : many}`;
}

/** Import CSV: upload a bank file, review its rows, and commit them. */
export default function ImportPage() {
    const navigate = useNavigate();
    const { data, error, reload } = useAsyncData("import", loadLists);
    const [step, setStep] = useState<Step>({ kind: "upload" });
    const [accountId, setAccountId] = useState("");
    const [file, setFile] = useState<File | null>(null);
    const [noRows, setNoRows] = useState(false);
    const [busy, setBusy] = useState(false);
    const [uploadError, setUploadError] = useState<unknown>(null);
    const [commitError, setCommitError] = useState<string | null>(null);

    const { isAdminUser, adminModeOn } = useAdmin();
    const overrideOn = isAdminUser && adminModeOn;
    const guard = useLeaveGuard(step.kind === "review");

    const accounts = data?.accounts ?? [];
    const uploadAccounts = accounts.filter((a) => a.active && canTakeUpload(a));
    const accountName = (id: string) => accounts.find((a) => a.accountId === id)?.name ?? "";

    const setRows = (change: (rows: ImportRow[]) => ImportRow[]) => {
        setCommitError(null);
        setStep((s) => (s.kind === "review" ? { ...s, review: { ...s.review, rows: change(s.review.rows) } } : s));
    };
    const changeRow = (index: number, change: (row: ImportRow) => ImportRow) =>
        setRows((rows) => rows.map((row) => (row.index === index ? change(row) : row)));

    const upload = async () => {
        if (file === null) return;
        setBusy(true);
        setUploadError(null);
        try {
            const csvText = await file.text();
            const loaded = await loadReview(csvText, accountId, false, accounts);
            setCommitError(null);
            setStep({ kind: "review", review: { fileName: file.name, csvText, accountId, ...loaded } });
        } catch (err) {
            if (err instanceof ApiError && err.status === 400 && err.responseBody === NO_ROWS_MESSAGE) setNoRows(true);
            else setUploadError(err);
        } finally {
            setBusy(false);
        }
    };

    const flip = async (review: Review) => {
        setBusy(true);
        setCommitError(null);
        try {
            const loaded = await loadReview(review.csvText, review.accountId, !review.signCheck.userFlipped, accounts);
            setStep({ kind: "review", review: { ...review, ...loaded } });
        } catch (err) {
            setCommitError(describeError(err));
        } finally {
            setBusy(false);
        }
    };

    const commit = async (review: Review) => {
        const sent = commitRowsOf(review.rows);
        setBusy(true);
        setCommitError(null);
        try {
            const result = await commitTransactions(commitBody(sent), overrideOn);
            setStep({
                kind: "done",
                count: result.count,
                skipped: result.skippedDuplicates.length,
                accountName: accountName(review.accountId),
                month: newestMonth(sent),
            });
        } catch (err) {
            // A 409 lists the issues of each sent row. The rows with an issue go back to For review.
            const validations =
                err instanceof ApiError && err.status === 409
                    ? parseCommitValidationsFromError(err.responseBody)
                    : null;
            if (validations) {
                setRows((rows) => applyCommitValidations(rows, sent, validations));
                setCommitError("Some rows need a change. They are back in For review.");
            } else {
                setCommitError(describeError(err));
            }
        } finally {
            setBusy(false);
        }
    };

    const startOver = () => {
        setStep({ kind: "upload" });
        setFile(null);
        setNoRows(false);
        setUploadError(null);
        setCommitError(null);
    };

    const stepIndex = _STEPS.findIndex((s) => s.kind === step.kind);

    return (
        <div className={styles.page}>
            <PageHeader
                title="Import CSV"
                back={{ to: "/transactions", label: "Transactions" }}
                actions={
                    <ol aria-label="Steps" className={styles.steps}>
                        {_STEPS.map((s, i) => (
                            <li
                                key={s.kind}
                                aria-current={i === stepIndex ? "step" : undefined}
                                className={cx(
                                    styles.step,
                                    i === stepIndex && styles.currentStep,
                                    i < stepIndex && styles.pastStep,
                                )}
                            >
                                <span className={styles.stepNumber}>{i + 1}</span>
                                {s.label}
                            </li>
                        ))}
                    </ol>
                }
            />

            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null && error === null && <p className={styles.loading}>Loading…</p>}

            {data !== null && step.kind === "upload" && noRows && (
                <EmptyState
                    title="This file has no transactions"
                    text="Check that the export covers the right dates and account."
                    actions={
                        <Button
                            variant="primary"
                            onClick={() => {
                                setNoRows(false);
                                setFile(null);
                            }}
                        >
                            Choose another file
                        </Button>
                    }
                />
            )}
            {data !== null && step.kind === "upload" && !noRows && (
                <UploadStep
                    accounts={uploadAccounts}
                    accountId={accountId}
                    onAccountChange={setAccountId}
                    file={file}
                    onFileChange={setFile}
                    busy={busy}
                    error={uploadError}
                    onUpload={() => void upload()}
                />
            )}

            {data !== null && step.kind === "review" && (
                <ReviewStep
                    review={step.review}
                    accountName={accountName(step.review.accountId)}
                    categories={data.categories}
                    overrideOn={overrideOn}
                    busy={busy}
                    commitError={commitError}
                    onChangeRow={(index, change) => changeRow(index, (row) => updateRow(row, change))}
                    onRemove={(index) => changeRow(index, (row) => ({ ...row, removed: true }))}
                    onRestore={(index) => changeRow(index, restoreRow)}
                    onAccept={(index, kind) => changeRow(index, (row) => acceptFlag(row, kind))}
                    onFlip={() => void flip(step.review)}
                    onStartOver={startOver}
                    onCommit={() => void commit(step.review)}
                    onCancel={() => void navigate("/transactions")}
                />
            )}

            {step.kind === "done" && (
                <section aria-label="Done" className={styles.done}>
                    <p className={styles.doneText}>
                        <Icon name="check" className={styles.doneIcon} />
                        <span>
                            Imported {countText(step.count, "transaction", "transactions")} to {step.accountName}.
                            {step.skipped > 0 &&
                                ` ${countText(step.skipped, "row was", "rows were")} already imported.`}
                        </span>
                    </p>
                    <div className={styles.doneButtons}>
                        <LinkButton
                            to={step.month ? `/transactions?month=${step.month}` : "/transactions"}
                            variant="primary"
                        >
                            View transactions
                        </LinkButton>
                        <Button size="page" onClick={startOver}>
                            Import another file
                        </Button>
                    </div>
                </section>
            )}

            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
