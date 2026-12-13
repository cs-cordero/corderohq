import PageHeader from "@corderohq/shared/components/PageHeader";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import styles from "../../app/Page.module.css";

/** The Drift Detector page. It is empty until its feature comes. */
export default function DriftPage() {
    return (
        <div className={styles.page}>
            <PageHeader title="Drift Detector" />
            <EmptyState
                title="Not ready yet"
                text="The drift detector comes here: the receipts with no ledger row, and the rows with no receipt."
            />
        </div>
    );
}
