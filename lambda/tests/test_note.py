import os
from unittest.mock import MagicMock

import pytest
from botocore.exceptions import ClientError

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")

from corderohq.aws.dynamodb.note import NoteTable, NoteVersionConflictError


def _note_table() -> tuple[NoteTable, MagicMock]:
    table = NoteTable("test-Note")
    mock_table = MagicMock()
    table._table = mock_table
    return table, mock_table


def _client_error(code: str) -> ClientError:
    return ClientError({"Error": {"Code": code, "Message": code}}, "PutItem")


class TestNoteTable:
    def test_get_latest_asks_for_the_newest_item_only(self) -> None:
        table, mock_table = _note_table()
        mock_table.query.return_value = {"Items": [{"version": 2}]}

        assert table.get_latest() == {"version": 2}
        kwargs = mock_table.query.call_args.kwargs
        assert kwargs["ScanIndexForward"] is False
        assert kwargs["Limit"] == 1

    def test_get_latest_returns_none_before_the_first_save(self) -> None:
        table, mock_table = _note_table()
        mock_table.query.return_value = {"Items": []}

        assert table.get_latest() is None

    def test_put_version_writes_a_new_item_only(self) -> None:
        table, mock_table = _note_table()

        item = table.put_version(2, "text", {"sub": "s", "name": "Chris"})

        assert item["version"] == 2
        assert item["body"] == "text"
        assert item["updatedBy"] == {"sub": "s", "name": "Chris"}
        kwargs = mock_table.put_item.call_args.kwargs
        assert kwargs["ConditionExpression"] == "attribute_not_exists(#version)"

    def test_put_version_of_an_existing_version_raises_a_conflict(self) -> None:
        table, mock_table = _note_table()
        mock_table.put_item.side_effect = _client_error("ConditionalCheckFailedException")

        with pytest.raises(NoteVersionConflictError):
            table.put_version(2, "text", {"sub": "s", "name": "Chris"})

    def test_put_version_raises_other_errors_unchanged(self) -> None:
        table, mock_table = _note_table()
        mock_table.put_item.side_effect = _client_error("ProvisionedThroughputExceededException")

        with pytest.raises(ClientError):
            table.put_version(2, "text", {"sub": "s", "name": "Chris"})
