import PageHeader from "@corderohq/shared/components/PageHeader";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import styles from "../../app/Page.module.css";

/** The Upload Receipt page. It is empty until its feature comes. */
export default function UploadPage() {
    return (
        <div className={styles.page}>
            <PageHeader title="Upload Receipt" />
            <EmptyState
                title="Not ready yet"
                text="The upload of a receipt comes here: the file, the analysis, and the review of the entries."
            />
        </div>
    );
}
