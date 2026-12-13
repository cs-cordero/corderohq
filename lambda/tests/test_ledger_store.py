"""Tests for the safe append to the ledger."""

from unittest.mock import MagicMock, patch

import pytest

from corderohq.archiver.ledger import LedgerEntry
from corderohq.archiver.ledger_store import append_ledger_entries
from corderohq.aws.s3 import LedgerConflictError, LedgerSnapshot


@patch("corderohq.archiver.ledger_store.store_ledger_if_unchanged")
@patch("corderohq.archiver.ledger_store.fetch_ledger_snapshot")
def test_the_write_uses_the_etag_of_the_read(
    mock_fetch: MagicMock, mock_store: MagicMock, sample_ledger_entry: LedgerEntry
) -> None:
    mock_fetch.return_value = LedgerSnapshot(csv=None, etag=None)

    append_ledger_entries("bucket", [sample_ledger_entry, sample_ledger_entry])

    bucket, csv_text, etag = mock_store.call_args.args
    assert (bucket, etag) == ("bucket", None)
    assert csv_text.count("\n") == 3  # The header and two rows.


@patch("corderohq.archiver.ledger_store.store_ledger_if_unchanged")
@patch("corderohq.archiver.ledger_store.fetch_ledger_snapshot")
def test_a_conflict_reads_the_ledger_again(
    mock_fetch: MagicMock, mock_store: MagicMock, sample_ledger_entry: LedgerEntry
) -> None:
    mock_fetch.side_effect = [LedgerSnapshot(csv=None, etag=None), LedgerSnapshot(csv=None, etag='"v2"')]
    mock_store.side_effect = [LedgerConflictError(), '"v3"']

    append_ledger_entries("bucket", [sample_ledger_entry])

    assert mock_fetch.call_count == 2
    assert mock_store.call_args.args[2] == '"v2"'


@patch("corderohq.archiver.ledger_store.store_ledger_if_unchanged", side_effect=LedgerConflictError())
@patch("corderohq.archiver.ledger_store.fetch_ledger_snapshot", return_value=LedgerSnapshot(csv=None, etag=None))
def test_too_many_conflicts_raise(
    mock_fetch: MagicMock, mock_store: MagicMock, sample_ledger_entry: LedgerEntry
) -> None:
    with pytest.raises(LedgerConflictError):
        append_ledger_entries("bucket", [sample_ledger_entry])
    assert mock_store.call_count == 5


@patch("corderohq.archiver.ledger_store.fetch_ledger_snapshot")
def test_no_entries_means_no_write(mock_fetch: MagicMock) -> None:
    append_ledger_entries("bucket", [])
    mock_fetch.assert_not_called()
