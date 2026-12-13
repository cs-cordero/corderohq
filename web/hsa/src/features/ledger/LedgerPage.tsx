import { useState } from "react";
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
import { describeError } from "@corderohq/shared/ui/describeError";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import { fetchLedger, fetchReceiptUrl, saveLedger } from "../../api";
import { parseFieldErrors } from "../../parsers";
import type { Ledger } from "../../types";
import LedgerCards from "./LedgerCards";
import {
    type Column,
    cellKey,
    changeCount,
    csvFilename,
    type EditableField,
    EDITABLE_FIELDS,
    fieldProblem,
    type Filters,
    newRow,
    patientLabel,
    placeServerErrors,
    receiptKey,
    reimbursableTotal,
    rulesOf,
    type SortState,
    toCsv,
    toWorkRows,
    visibleRows,
    type WorkRow,
} from "./ledger.logic";
import LedgerTable from "./LedgerTable";
import styles from "./Ledger.module.css";
import pageStyles from "../../app/Page.module.css";

const _CONFLICT_MESSAGE = "The ledger changed after this page loaded it. Discard your changes, reload, and edit again.";

// The sort choices of the phone layout. The table sorts by any column.
const _SORT_CHOICES: { label: string; sort: SortState }[] = [
    { label: "Newest first", sort: { key: "sortDate", direction: "desc" } },
    { label: "Oldest first", sort: { key: "sortDate", direction: "asc" } },
    { label: "Largest amount", sort: { key: "amount", direction: "desc" } },
    { label: "Provider A–Z", sort: { key: "provider", direction: "asc" } },
    { label: "Likely duplicates first", sort: { key: "dup", direction: "desc" } },
];

function downloadCsv(ledger: Ledger): void {
    const url = URL.createObjectURL(new Blob([toCsv(ledger.rows)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = csvFilename(new Date());
    link.click();
    URL.revokeObjectURL(url);
}

/** The ledger of the HSA receipts: a table to sort, filter, and edit, and one save for all the changes. */
export default function LedgerPage() {
    const { data, error, reload } = useAsyncData("ledger", fetchLedger);
    // The ledger from the last save. It is newer than the loaded ledger.
    const [latest, setLatest] = useState<Ledger | null>(null);
    // The rows with the changes of the user. Null while there are no changes.
    const [draft, setDraft] = useState<WorkRow[] | null>(null);
    const [newCount, setNewCount] = useState(0);
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [sort, setSort] = useState<SortState>({ key: "sortDate", direction: "desc" });
    const [filters, setFilters] = useState<Filters>({});
    const [query, setQuery] = useState("");
    const [openKey, setOpenKey] = useState<string | null>(null);
    // The problems of the last save, by cell. An edit of a cell removes its problem.
    const [serverProblems, setServerProblems] = useState<ReadonlyMap<string, string>>(new Map());
    const [saveError, setSaveError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [note, setNote] = useState("");
    const saved = useSavedFlash();

    const ledger = latest ?? data;
    const rows = draft ?? (ledger ? toWorkRows(ledger.rows) : []);
    const changes = ledger ? changeCount(ledger.rows, rows) : 0;
    const guard = useLeaveGuard(changes > 0);

    if (error !== null && ledger === null) {
        return (
            <div className={pageStyles.page}>
                <PageHeader title="Ledger" />
                <ErrorNotice error={error} onRetry={() => void reload()} />
            </div>
        );
    }
    if (ledger === null) {
        return (
            <div className={pageStyles.page}>
                <PageHeader title="Ledger" />
                <p className={styles.muted}>Loading…</p>
            </div>
        );
    }

    const rules = rulesOf(ledger);
    const savedById = new Map(ledger.rows.map((row) => [row.id, row]));
    const problem = (row: WorkRow, field: EditableField) =>
        serverProblems.get(cellKey(row.key, field)) ?? fieldProblem(field, row[field], rules);
    const invalid = rows.some((row) => EDITABLE_FIELDS.some((field) => problem(row, field) !== null));
    const shown = visibleRows(rows, filters, query, sort);
    const filtersOn = query.trim() !== "" || Object.values(filters).some((value) => value?.trim());
    const selectedCount = rows.filter((row) => selected.has(row.key)).length;

    const edit = (change: (rows: WorkRow[]) => WorkRow[]) => {
        setDraft(change(rows));
        setSaveError(null);
        saved.dismiss();
    };
    const changeCell = (key: string, field: EditableField, value: string) => {
        edit((current) => current.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
        if (serverProblems.has(cellKey(key, field))) {
            const next = new Map(serverProblems);
            next.delete(cellKey(key, field));
            setServerProblems(next);
        }
    };
    const addRow = () => {
        const key = `new-${newCount}`;
        setNewCount(newCount + 1);
        edit((current) => [newRow(key, rules), ...current]);
        setOpenKey(key);
    };
    const removeRows = (keys: ReadonlySet<string>) => {
        edit((current) => current.filter((row) => !keys.has(row.key)));
        setSelected(new Set());
        setOpenKey(null);
    };
    const toggleRow = (key: string) => {
        const next = new Set(selected);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        setSelected(next);
    };
    const toggleAll = () => {
        const allShown = shown.length > 0 && shown.every((row) => selected.has(row.key));
        const next = new Set(selected);
        for (const row of shown) {
            if (allShown) next.delete(row.key);
            else next.add(row.key);
        }
        setSelected(next);
    };
    const sortBy = (column: Column) =>
        setSort((current) => ({
            key: column.key,
            direction: current.key === column.key && current.direction === "desc" ? "asc" : "desc",
        }));
    const filterBy = (column: Column, value: string) => setFilters((current) => ({ ...current, [column.key]: value }));
    const clearFilters = () => {
        setFilters({});
        setQuery("");
    };

    const discard = () => {
        setDraft(null);
        setSelected(new Set());
        setOpenKey(null);
        setServerProblems(new Map());
        setSaveError(null);
    };
    const reloadLedger = () => {
        discard();
        setLatest(null);
        setNote("");
        void reload().then(() => setNote("Reloaded the ledger."));
    };

    const save = async () => {
        const sent = rows;
        setSaving(true);
        setSaveError(null);
        try {
            const result = await saveLedger(ledger.etag, sent);
            setLatest(result);
            discard();
            saved.show("Saved the ledger.");
        } catch (err) {
            // A 400 holds the problem of each cell. The server checks the same rules as the page.
            const fieldErrors =
                err instanceof ApiError && err.status === 400 ? parseFieldErrors(err.responseBody) : null;
            if (err instanceof ApiError && err.status === 409) {
                setSaveError(_CONFLICT_MESSAGE);
            } else if (fieldErrors) {
                const placed = placeServerErrors(fieldErrors, sent);
                setServerProblems(placed.cells);
                setSaveError(placed.general[0] ?? "The server refused some cells. Fix the cells outlined in orange.");
            } else {
                setSaveError(describeError(err));
            }
        } finally {
            setSaving(false);
        }
    };

    const openReceipt = (uri: string) => {
        // Open the tab now, while the click still counts as a user action, so that the browser does not block it.
        const tab = window.open("about:blank", "_blank");
        fetchReceiptUrl(receiptKey(uri, rules)).then(
            (url) => {
                if (tab) {
                    tab.opener = null;
                    tab.location.href = url;
                } else {
                    window.location.assign(url);
                }
            },
            (err: unknown) => {
                tab?.close();
                setNote(`Couldn’t open the receipt: ${describeError(err)}`);
            },
        );
    };

    const status = saveError ?? (invalid ? "Fix the cells outlined in orange." : "Ready to save");
    const rowCount = shown.length === rows.length ? `${rows.length} rows` : `${shown.length} of ${rows.length} rows`;

    return (
        <div className={pageStyles.page}>
            <PageHeader
                title="Ledger"
                actions={
                    <div className={styles.total}>
                        <span className={typeStyles.label}>Reimbursable total</span>
                        <span className={cx(styles.num, styles.totalValue)}>{reimbursableTotal(rows)}</span>
                    </div>
                }
            />

            <section aria-label="Ledger actions" className={styles.actions}>
                <Button variant="primary" size="form" icon="plus" onClick={addRow} className={styles.wideOnly}>
                    Add row
                </Button>
                <Button
                    variant="warn"
                    disabled={selectedCount === 0}
                    onClick={() => removeRows(selected)}
                    className={styles.wideOnly}
                >
                    {selectedCount > 0 ? `Delete selected (${selectedCount})` : "Delete selected"}
                </Button>
                <input
                    type="search"
                    aria-label="Search the ledger"
                    className={styles.search}
                    value={query}
                    placeholder="Search provider, description, notes"
                    onChange={(e) => setQuery(e.target.value)}
                />
                <div className={cx(styles.phoneFilters, styles.narrowOnly)}>
                    <select
                        aria-label="Patient"
                        value={filters.patient ?? ""}
                        onChange={(e) => setFilters((current) => ({ ...current, patient: e.target.value }))}
                    >
                        <option value="">Everyone</option>
                        {rules.patients.map((patient) => (
                            <option key={patient} value={patient}>
                                {patientLabel(patient)}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Reimbursed"
                        value={filters.reimbursed ?? ""}
                        onChange={(e) => setFilters((current) => ({ ...current, reimbursed: e.target.value }))}
                    >
                        <option value="">Any</option>
                        <option value="No">Not reimbursed</option>
                        <option value="Yes">Reimbursed</option>
                    </select>
                    <select
                        aria-label="Sort"
                        className={styles.phoneSort}
                        value={_SORT_CHOICES.findIndex(
                            (choice) => choice.sort.key === sort.key && choice.sort.direction === sort.direction,
                        )}
                        onChange={(e) => setSort(_SORT_CHOICES[Number(e.target.value)].sort)}
                    >
                        <option value={-1} disabled>
                            Sorted by a column
                        </option>
                        {_SORT_CHOICES.map((choice, index) => (
                            <option key={choice.label} value={index}>
                                {choice.label}
                            </option>
                        ))}
                    </select>
                </div>
                <span className={styles.spacer} />
                <span role="status" className={styles.note}>
                    {note}
                </span>
                <span className={cx(styles.num, styles.muted)}>{rowCount}</span>
                {filtersOn && <Button onClick={clearFilters}>Clear filters</Button>}
                <Button onClick={() => downloadCsv(ledger)}>Download CSV</Button>
                <Button
                    disabled={changes > 0}
                    title={changes > 0 ? "Save or discard your changes first" : "Load the ledger again from S3"}
                    onClick={reloadLedger}
                >
                    Reload
                </Button>
            </section>

            <div className={styles.wideOnly}>
                <LedgerTable
                    rows={shown}
                    saved={savedById}
                    rules={rules}
                    selected={selected}
                    onToggleRow={toggleRow}
                    onToggleAll={toggleAll}
                    sort={sort}
                    onSort={sortBy}
                    filters={filters}
                    onFilter={filterBy}
                    onChange={changeCell}
                    onOpenReceipt={openReceipt}
                    problem={problem}
                />
            </div>
            <div className={styles.narrowOnly}>
                <LedgerCards
                    rows={shown}
                    saved={savedById}
                    rules={rules}
                    openKey={openKey}
                    onToggleOpen={(key) => setOpenKey(openKey === key ? null : key)}
                    onChange={changeCell}
                    onRemove={(key) => removeRows(new Set([key]))}
                    onOpenReceipt={openReceipt}
                    problem={problem}
                />
            </div>

            <SaveBar
                count={changes}
                label="Save the ledger"
                status={status}
                statusTone={saveError !== null || invalid ? "error" : "normal"}
                saveLabel="Save"
                onSave={() => void save()}
                onDiscard={discard}
                saving={saving}
                saveDisabled={invalid}
                savedMessage={saved.message}
                onDismissSaved={saved.dismiss}
            />

            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
