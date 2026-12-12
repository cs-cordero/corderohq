"""Add rows to the ledger in S3 safely when two writers run at the same time.

The email pipeline and the web app can both write the ledger. Each write is conditional on the
version that the writer read, so a write never replaces a row that another writer added.
"""

from __future__ import annotations

import logging

from corderohq.archiver.ledger import LedgerEntry, add_ledger_entry
from corderohq.aws.s3 import LedgerConflictError, fetch_ledger_snapshot, store_ledger_if_unchanged

LOGGER = logging.getLogger(__name__)

# Two writers rarely run at the same time, so a few tries are plenty.
_MAX_APPEND_ATTEMPTS = 5


def append_ledger_entries(bucket: str, entries: list[LedgerEntry]) -> None:
    """Add entries to the end of the ledger. Read again and retry if another write came first."""
    if not entries:
        return
    for attempt in range(1, _MAX_APPEND_ATTEMPTS + 1):
        snapshot = fetch_ledger_snapshot(bucket)
        updated = snapshot.csv
        for entry in entries:
            updated = add_ledger_entry(updated, entry)
        try:
            store_ledger_if_unchanged(bucket, updated or "", snapshot.etag)
        except LedgerConflictError:
            LOGGER.warning("The ledger changed during an append (try %d of %d)", attempt, _MAX_APPEND_ATTEMPTS)
            continue
        return
    raise LedgerConflictError(f"The ledger changed {_MAX_APPEND_ATTEMPTS} times during an append")
