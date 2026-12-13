import { useState } from "react";
import { Link } from "react-router";
import PageHeader from "@corderohq/shared/components/PageHeader";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import { deleteReceipt, fetchDrift } from "../../api";
import pageStyles from "../../app/Page.module.css";
import { errorText } from "../../errorText";
import { openReceipt, receiptKeyOf } from "../../receipts";
import type { DriftReport } from "../../types";
import { formatAmount, sortDate } from "../ledger/ledger.logic";
import { summaryText } from "./drift.logic";
import styles from "./Drift.module.css";

type Scan = { kind: "idle" } | { kind: "scanning" } | { kind: "done"; report: DriftReport };

/** Compare the stored receipts with the ledger, in both directions, and delete an orphaned receipt. */
export default function DriftPage() {
    const [scan, setScan] = useState<Scan>({ kind: "idle" });
    const [problem, setProblem] = useState<string | null>(null);
    // The orphaned receipt that waits for the confirm step of its delete.
    const [confirming, setConfirming] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);

    const detect = async () => {
        setScan({ kind: "scanning" });
        setProblem(null);
        setConfirming(null);
        try {
            setScan({ kind: "done", report: await fetchDrift() });
        } catch (err) {
            setScan({ kind: "idle" });
            setProblem(errorText(err));
        }
    };

    const view = (uri: string) => {
        setProblem(null);
        openReceipt(uri).catch((err: unknown) => setProblem(`Couldn’t open the receipt: ${errorText(err)}`));
    };

    const remove = async (uri: string) => {
        if (scan.kind !== "done") return;
        setDeleting(uri);
        setProblem(null);
        try {
            await deleteReceipt(receiptKeyOf(uri));
            const report = scan.report;
            setScan({
                kind: "done",
                report: {
                    ...report,
                    receiptCount: report.receiptCount - 1,
                    orphaned: report.orphaned.filter((item) => item !== uri),
                },
            });
        } catch (err) {
            setProblem(`Couldn’t delete the receipt: ${errorText(err)}`);
        } finally {
            setDeleting(null);
            setConfirming(null);
        }
    };

    return (
        <div className={pageStyles.page}>
            <PageHeader
                title="Drift Detector"
                actions={
                    <Button
                        variant="primary"
                        busy={scan.kind === "scanning"}
                        busyLabel="Detecting…"
                        onClick={() => void detect()}
                    >
                        Run detection
                    </Button>
                }
            />

            {problem !== null && (
                <p role="alert" className={styles.problem}>
                    {problem}
                </p>
            )}

            {scan.kind === "idle" && (
                <p className={styles.intro}>
                    Every ledger entry should have a receipt stored in S3, and vice versa. Click “Run detection” to find
                    any drift.
                </p>
            )}
            {scan.kind === "scanning" && (
                <p role="status" className={styles.intro}>
                    Scanning the stored receipts…
                </p>
            )}

            {scan.kind === "done" && (
                <>
                    <p role="status" className={styles.muted}>
                        {summaryText(scan.report)}
                    </p>

                    <section aria-labelledby="orphaned-heading" className={styles.section}>
                        <h2 id="orphaned-heading" className={styles.heading}>
                            Orphaned receipts
                        </h2>
                        <span className={styles.muted}>Stored in S3, but no ledger row points to them.</span>
                        {scan.report.orphaned.length === 0 ? (
                            <p className={styles.none}>None. Every stored receipt is in the ledger.</p>
                        ) : (
                            <div className={styles.list}>
                                {scan.report.orphaned.map((uri) => (
                                    <div key={uri} className={styles.orphan}>
                                        <code className={cx(styles.num, styles.uri)}>{uri}</code>
                                        {confirming === uri ? (
                                            <div role="group" aria-label="Confirm delete" className={styles.confirm}>
                                                <span className={styles.warnText}>
                                                    Delete permanently? This can’t be undone.
                                                </span>
                                                <Button onClick={() => setConfirming(null)}>Keep</Button>
                                                <Button
                                                    variant="warn"
                                                    busy={deleting === uri}
                                                    busyLabel="Deleting…"
                                                    onClick={() => void remove(uri)}
                                                >
                                                    Delete
                                                </Button>
                                            </div>
                                        ) : (
                                            <div className={styles.buttons}>
                                                <Button onClick={() => view(uri)}>View</Button>
                                                <Button variant="warn" onClick={() => setConfirming(uri)}>
                                                    Delete
                                                </Button>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>

                    <section aria-labelledby="broken-heading" className={cx(styles.section, styles.second)}>
                        <h2 id="broken-heading" className={styles.heading}>
                            Broken references
                        </h2>
                        <span className={styles.muted}>
                            Ledger rows with no receipt in S3.
                            {scan.report.broken.length > 0 && (
                                <>
                                    {" "}
                                    Fix these in the <Link to="/">ledger</Link>: upload the receipt as store only, and
                                    put its URI in the ledger row.
                                </>
                            )}
                        </span>
                        {scan.report.broken.length === 0 ? (
                            <p className={styles.none}>None. Every ledger receipt link works.</p>
                        ) : (
                            <>
                                <div className={cx(styles.tableBox, styles.wideOnly)}>
                                    <table className={styles.table}>
                                        <thead>
                                            <tr className={typeStyles.label}>
                                                <th scope="col" className={styles.right}>
                                                    Id
                                                </th>
                                                <th scope="col">Sort date</th>
                                                <th scope="col">Provider</th>
                                                <th scope="col">Description</th>
                                                <th scope="col" className={styles.right}>
                                                    Amount
                                                </th>
                                                <th scope="col">Receipt S3 URI</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {scan.report.broken.map((row) => (
                                                <tr key={row.id}>
                                                    <td className={cx(styles.num, styles.right)}>{row.id}</td>
                                                    <td className={styles.num}>{sortDate(row) || "—"}</td>
                                                    <td>{row.provider}</td>
                                                    <td>{row.description}</td>
                                                    <td className={cx(styles.num, styles.right)}>
                                                        {formatAmount(row.amount) || "—"}
                                                    </td>
                                                    <td className={cx(styles.num, styles.warnText, styles.uri)}>
                                                        {row.receiptS3Uri || "No S3 URI"}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                <div className={cx(styles.list, styles.narrowOnly)}>
                                    {scan.report.broken.map((row) => (
                                        <article key={row.id} className={styles.brokenCard}>
                                            <div className={styles.brokenTop}>
                                                <span className={styles.provider}>{row.provider}</span>
                                                <span className={styles.num}>{formatAmount(row.amount) || "—"}</span>
                                            </div>
                                            {row.description && <span>{row.description}</span>}
                                            <span className={cx(styles.num, styles.muted)}>
                                                Row {row.id} · {sortDate(row) || "No date"}
                                            </span>
                                            <code className={cx(styles.num, styles.warnText, styles.uri)}>
                                                {row.receiptS3Uri || "No S3 URI"}
                                            </code>
                                        </article>
                                    ))}
                                </div>
                            </>
                        )}
                    </section>
                </>
            )}
        </div>
    );
}
