import { fetchReceiptUrl } from "./api";

/** The S3 key of a receipt URI: the part after `s3://{bucket}/`. */
export function receiptKeyOf(uri: string): string {
    return uri.replace(/^s3:\/\/[^/]+\//, "");
}

/**
 * Open a stored receipt in a new tab, through a presigned URL with a short life. The tab opens at once, while the
 * click still counts as a user action, so that the browser does not block it. A failure closes the tab and throws.
 */
export async function openReceipt(uri: string): Promise<void> {
    const tab = window.open("about:blank", "_blank");
    try {
        const url = await fetchReceiptUrl(receiptKeyOf(uri));
        if (tab) {
            tab.opener = null;
            tab.location.href = url;
        } else {
            window.location.assign(url);
        }
    } catch (error) {
        tab?.close();
        throw error;
    }
}
