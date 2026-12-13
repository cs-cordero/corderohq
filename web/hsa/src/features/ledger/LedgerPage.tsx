import PageHeader from "@corderohq/shared/components/PageHeader";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import styles from "../../app/Page.module.css";

/** The Ledger page. It is empty until its feature comes. */
export default function LedgerPage() {
    return (
        <div className={styles.page}>
            <PageHeader title="Ledger" />
            <EmptyState
                title="Not ready yet"
                text="The ledger of every HSA receipt comes here: the rows, the totals, and the edits."
            />
        </div>
    );
}
