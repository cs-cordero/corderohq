"""The limits for a receipt. The email path and the web path both obey them."""

from datetime import date

# The HSA account opened on this date. A receipt for an earlier date cannot go in the ledger, even
# with force store.
EARLIEST_ELIGIBLE_DATE = date(2025, 1, 27)

# The largest receipt file that the app accepts, on both paths. The page also reads this value from
# the API, so that it can refuse a large file before the upload.
MAX_RECEIPT_BYTES = 10 * 1024 * 1024

# The most pages that a PDF receipt can have.
MAX_PDF_PAGES = 10

# The most attachments that one email can have. An image that the email body shows inline does not count.
MAX_ATTACHMENTS = 3

# The most pixels that an image can have. A small file can open to a very large image, which uses all the memory.
MAX_IMAGE_PIXELS = 50_000_000

# The file types that the app accepts, on both paths.
RECEIPT_CONTENT_TYPES = frozenset(
    {
        "application/pdf",
        "image/jpeg",
        "image/png",
        "image/gif",
        "image/webp",
    }
)


class ReceiptLimitError(ValueError):
    """A receipt breaks a limit, such as the size, the page count, or the count of transactions.

    The sender can correct it, so the message goes to the sender and not to the developer alerts.
    """


class ReceiptTooLargeError(ReceiptLimitError):
    """A receipt file is larger than `MAX_RECEIPT_BYTES`."""

    def __init__(self, filename: str, size: int) -> None:
        super().__init__(
            f"'{filename}' is {size / (1024 * 1024):.1f} MB. "
            f"The largest file that the app accepts is {MAX_RECEIPT_BYTES // (1024 * 1024)} MB."
        )
        self.filename = filename
        self.size = size


def check_receipt_size(filename: str, size: int) -> None:
    """Raise `ReceiptTooLargeError` if a receipt file is too large."""
    if size > MAX_RECEIPT_BYTES:
        raise ReceiptTooLargeError(filename, size)
