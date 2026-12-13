from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from botocore.exceptions import ClientError

from corderohq.aws.dynamodb.util import DYNAMO_RESOURCE

_LOGGER = logging.getLogger(__name__)

# The app has one household, so it has one note.
_NOTE_ID = "HOUSEHOLD"

# The maximum length of the note, in Unicode code points. The page counts in the same way. At a maximum of 4 bytes for
# each code point in UTF-8, the item stays well below the DynamoDB limit of 400 KB.
NOTE_MAX_LENGTH = 50_000


class NoteVersionConflictError(Exception):
    """Another save wrote the same version first."""


class NoteTable:
    """The shared household note.

    Each save writes a new item with the next version. No save changes an old item, so the table keeps the full
    history of the note.
    """

    def __init__(self, table_name: str) -> None:
        self._table = DYNAMO_RESOURCE.Table(table_name)

    def get_latest(self) -> dict[str, Any] | None:
        """Return the newest version of the note, or None before the first save."""

        response = self._table.query(
            KeyConditionExpression="noteId = :id",
            ExpressionAttributeValues={":id": _NOTE_ID},
            ScanIndexForward=False,
            Limit=1,
        )
        items = response.get("Items", [])
        return items[0] if items else None

    def put_version(self, version: int, body: str, updated_by: dict[str, str]) -> dict[str, Any]:
        """Write a new version of the note, and return it.

        Raise NoteVersionConflictError if the version exists already. This happens when two people save at the same
        time from the same version.
        """

        item: dict[str, Any] = {
            "noteId": _NOTE_ID,
            "version": version,
            "body": body,
            "updatedAt": datetime.now(tz=UTC).isoformat(),
            "updatedBy": updated_by,
        }
        try:
            self._table.put_item(
                Item=item,
                ConditionExpression="attribute_not_exists(#version)",
                ExpressionAttributeNames={"#version": "version"},
            )
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                raise NoteVersionConflictError from e
            raise
        _LOGGER.info("Saved note version %d", version)
        return item
