import { useState } from "react";
import LockedMonthBanner from "../../components/LockedMonthBanner";
import SaveBar from "@corderohq/shared/components/SaveBar";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import type { Category, SignCheck } from "../../types";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import InlineConfirm from "@corderohq/shared/ui/InlineConfirm";
import {
    commitState,
    dateRangeText,
    firstLockedMonth,
    type FlagKind,
    type ImportRow,
    type PairInfo,
    reviewEdited,
    type RowChange,
    tablesOf,
} from "./import.logic";
import ImportTable from "./ImportTable";
import styles from "./Import.module.css";

/** The rows of one upload and the facts of its file. */
export interface Review {
    fileName: string;
    /** The text of the file, for "Flip all signs". */
    csvText: string;
    accountId: string;
    signCheck: SignCheck;
    rows: ImportRow[];
    pairs: ReadonlyMap<string, PairInfo>;
}

interface ReviewStepProps {
    review: Review;
    accountName: string;
    categories: readonly Category[];
    overrideOn: boolean;
    busy: boolean;
    /** The status line of the commit bar after a failed commit. */
    commitError: string | null;
    onChangeRow: (index: number, change: RowChange) => void;
    onRemove: (index: number) => void;
    onRestore: (index: number) => void;
    onAccept: (index: number, kind: FlagKind) => void;
    onFlip: () => void;
    onStartOver: () => void;
    onCommit: () => void;
    onCancel: () => void;
}

const _ALREADY_IMPORTED_NOTE =
    "The app saved these rows from an earlier file. The import skips them. If one is a real new purchase, add it " +
    "by hand on Transactions.";

function rowsText(count: number): string {
    return count === 1 ? "1 row" : `${count} rows`;
}

/** The second step: the facts of the file, the five tables, and the commit bar. */
export default function ReviewStep({
    review,
    accountName,
    categories,
    overrideOn,
    busy,
    commitError,
    onChangeRow,
    onRemove,
    onRestore,
    onAccept,
    onFlip,
    onStartOver,
    onCommit,
    onCancel,
}: ReviewStepProps) {
    const [confirmFlip, setConfirmFlip] = useState(false);
    const { rows, pairs, signCheck } = review;
    const tables = tablesOf(rows, overrideOn, pairs);
    const commit = commitState(tables, rows);
    const lockedMonth = firstLockedMonth(rows);
    const tableProps = { categories, overrideOn, pairs, onChange: onChangeRow, onRemove, onRestore, onAccept };

    // "Flip all signs" loads the file again, so it asks first when the review has edits.
    const flip = () => {
        if (reviewEdited(rows)) setConfirmFlip(true);
        else onFlip();
    };

    return (
        <>
            <section aria-label="File" className={styles.fileStrip}>
                <dl className={styles.facts}>
                    <div className={styles.fact}>
                        <dt className={typeStyles.label}>File</dt>
                        <dd>{review.fileName}</dd>
                    </div>
                    <div className={styles.fact}>
                        <dt className={typeStyles.label}>Account</dt>
                        <dd>{accountName}</dd>
                    </div>
                    <div className={styles.fact}>
                        <dt className={typeStyles.label}>Rows</dt>
                        <dd className={typeStyles.num}>{rows.length}</dd>
                    </div>
                    <div className={styles.fact}>
                        <dt className={typeStyles.label}>Dates</dt>
                        <dd>{dateRangeText(rows)}</dd>
                    </div>
                </dl>
                <div className={styles.stripButtons}>
                    <Button
                        size="row"
                        icon="flip"
                        aria-pressed={signCheck.userFlipped}
                        className={cx(signCheck.userFlipped && styles.pressed)}
                        disabled={busy || confirmFlip}
                        onClick={flip}
                    >
                        Flip all signs
                    </Button>
                    <Button size="row" disabled={busy} onClick={onStartOver}>
                        Start over
                    </Button>
                </div>
            </section>

            <p className={styles.signText}>
                Spending shows with a minus sign. If the signs look wrong, flip them.
                {signCheck.locallyFlipped &&
                    " The app flipped them already, because most rows of this spending account came in as money in."}
            </p>

            {confirmFlip && (
                <InlineConfirm
                    label="Flip all signs"
                    text="Flip all signs? The app reads the file again, and your changes to the rows are lost."
                    actionLabel="Flip all signs"
                    busy={busy}
                    busyLabel="Uploading…"
                    onCancel={() => setConfirmFlip(false)}
                    onConfirm={() => {
                        setConfirmFlip(false);
                        onFlip();
                    }}
                />
            )}

            {lockedMonth && (
                <LockedMonthBanner
                    month={lockedMonth}
                    message="Some rows are in a locked month. Remove them before you commit."
                    overrideMessage="Admin override is on. The rows in locked months will import."
                />
            )}

            <ImportTable
                {...tableProps}
                title="For review"
                rows={tables.review}
                mode="flags"
                emptyText="Nothing left to review."
            />
            <ImportTable
                {...tableProps}
                title="Budget"
                rows={tables.budget}
                mode="remove"
                emptyText="No budget rows yet."
            />
            <ImportTable
                {...tableProps}
                title="Skip and Off-budget"
                rows={tables.other}
                mode="remove"
                emptyText="No Skip or Off-budget rows yet."
            />
            {tables.already.length > 0 && (
                <ImportTable
                    {...tableProps}
                    title="Already imported"
                    rows={tables.already}
                    mode="readonly"
                    emptyText=""
                    note={_ALREADY_IMPORTED_NOTE}
                />
            )}
            {tables.removed.length > 0 && (
                <ImportTable {...tableProps} title="Removed" rows={tables.removed} mode="restore" emptyText="" />
            )}

            <SaveBar
                count={0}
                summary={`${rowsText(commit.count)} to import`}
                label="Commit"
                status={commitError ?? commit.status}
                statusTone={commitError ? "error" : "normal"}
                saveLabel={`Commit ${commit.count} ${commit.count === 1 ? "transaction" : "transactions"}`}
                savingLabel="Committing…"
                onSave={onCommit}
                saveDisabled={commit.disabled}
                saving={busy}
                onDiscard={onCancel}
                discardLabel="Cancel import"
            />
        </>
    );
}
