"""Tests for the HSA API Lambda."""

import io
import json
import os
from collections.abc import Iterator
from datetime import date
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

os.environ.setdefault("BUCKET_NAME", "bucket")
os.environ.setdefault("PROCESSOR_FUNCTION_NAME", "hsa-receipt-archiver-test")
os.environ.setdefault("SSM_PATIENTS_PARAM", "/hsa/test/patients")
os.environ.setdefault("APP_NAME", "hsa")
os.environ.setdefault("STAGE", "test")
os.environ.setdefault("COGNITO_CLIENT_ID", "test-client")
os.environ.setdefault("COGNITO_HOSTED_ORIGIN", "https://auth.example.com")

from corderohq import hsa_api_handler
from corderohq.aws.s3 import LedgerConflictError, LedgerSnapshot
from corderohq.hsa.ledger_rows import LedgerRow, render_ledger
from corderohq.hsa.limits import MAX_RECEIPT_BYTES

_UPLOAD_ID = "a" * 32


@pytest.fixture(autouse=True)
def _settings() -> Iterator[None]:
    """Other test modules can set the same variables first, so the tests set the module values."""
    with (
        patch.object(hsa_api_handler, "_BUCKET", "bucket"),
        patch.object(hsa_api_handler, "_APP_NAME", "hsa"),
        patch.object(hsa_api_handler, "_STAGE", "test"),
        patch.object(hsa_api_handler, "_PROCESSOR_FUNCTION_NAME", "hsa-receipt-archiver-test"),
        patch("corderohq.hsa_api_handler.get_ssm_param", return_value="ALEX,SAM"),
        patch("corderohq.hsa_api_handler.today", return_value=date(2026, 12, 9)),
    ):
        yield


def _event(
    method: str,
    path: str,
    body: Any = None,
    query: dict[str, str] | None = None,
    groups: list[str] | None = None,
) -> dict[str, Any]:
    claims = {"email": "test@example.com", "cognito:groups": ["all-access-test"] if groups is None else groups}
    event: dict[str, Any] = {
        "requestContext": {"http": {"method": method}, "authorizer": {"jwt": {"claims": claims}}},
        "rawPath": path,
    }
    if body is not None:
        event["body"] = json.dumps(body)
    if query is not None:
        event["queryStringParameters"] = query
    return event


def _row(row_id: int, **overrides: str) -> LedgerRow:
    values: dict[str, Any] = {
        "id": row_id,
        "service_date": "2026-01-10",
        "payment_date": "",
        "provider": "Dr Smith",
        "patient": "ALEX",
        "category": "Medical",
        "description": "Visit",
        "amount": "30.00",
        "receipt_s3_uri": f"s3://bucket/receipts/2026/{row_id}.pdf",
        "reimbursed": "No",
        "created": "2026-01-11",
        "notes": "",
        "dup": "",
    }
    values.update(overrides)
    return LedgerRow(**values)


def _snapshot(*rows: LedgerRow, etag: str = '"v1"') -> LedgerSnapshot:
    return LedgerSnapshot(csv=render_ledger(list(rows)), etag=etag)


def _call(event: dict[str, Any]) -> tuple[int, Any]:
    result = hsa_api_handler.handle(event, None)
    body = result["body"]
    if result["headers"]["Content-Type"] == "application/json":
        body = json.loads(body)
    return result["statusCode"], body


class TestAccess:
    @patch(
        "corderohq.hsa_api_handler.handle_auth",
        return_value={"statusCode": 200, "headers": {"Content-Type": "application/json"}, "body": "{}"},
    )
    def test_the_sign_in_routes_come_before_the_access_check(self, mock_auth: MagicMock) -> None:
        event = _event("POST", "/api/auth/refresh", groups=[])

        status, _ = _call(event)

        assert status == 200
        mock_auth.assert_called_once()

    @pytest.mark.parametrize(
        "groups", [[], ["all-access-prod"], ["hsa-prod"], ["personal-finance-test"], ["all-access-dev"]]
    )
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    def test_a_user_without_access_gets_a_403(self, mock_fetch: MagicMock, groups: list[str]) -> None:
        status, _ = _call(_event("GET", "/api/ledger", groups=groups))
        assert status == 403
        mock_fetch.assert_not_called()

    @pytest.mark.parametrize("groups", [["all-access-test"], ["hsa-test"]])
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot", return_value=LedgerSnapshot(None, None))
    def test_a_user_with_access_gets_through(self, mock_fetch: MagicMock, groups: list[str]) -> None:
        status, _ = _call(_event("GET", "/api/ledger", groups=groups))
        assert status == 200

    def test_an_unknown_route_is_a_404(self) -> None:
        status, _ = _call(_event("GET", "/api/nothing"))
        assert status == 404


class TestGetLedger:
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    def test_returns_the_rows_and_what_the_page_needs(self, mock_fetch: MagicMock) -> None:
        mock_fetch.return_value = _snapshot(_row(1), _row(2, reimbursed="Yes"))

        status, body = _call(_event("GET", "/api/ledger"))

        assert status == 200
        assert body["etag"] == '"v1"'
        assert [r["id"] for r in body["rows"]] == [1, 2]
        assert body["reimbursable_total"] == "30.00"
        assert body["patients"] == ["ALEX", "SAM", "UNKNOWN"]
        assert "Lab/Imaging" in body["categories"]
        assert body["limits"]["max_receipt_bytes"] == MAX_RECEIPT_BYTES
        assert body["receipt_uri_prefix"] == f"s3://{hsa_api_handler._BUCKET}/receipts/"
        assert body["max_text_lengths"] == {"provider": 200, "description": 500, "notes": 1000}


class TestPutLedger:
    @patch("corderohq.hsa_api_handler.store_ledger_if_unchanged", return_value='"v2"')
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    def test_a_good_save_writes_with_the_etag(self, mock_fetch: MagicMock, mock_store: MagicMock) -> None:
        mock_fetch.return_value = _snapshot(_row(1))
        rows = [{**hsa_api_handler.row_to_json(_row(1)), "notes": "Checked"}]

        status, body = _call(_event("PUT", "/api/ledger", {"etag": '"v1"', "rows": rows}))

        assert status == 200
        assert body["etag"] == '"v2"'
        assert body["rows"][0]["notes"] == "Checked"
        assert mock_store.call_args.args[2] == '"v1"'

    @patch("corderohq.hsa_api_handler.store_ledger_if_unchanged")
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    def test_an_old_etag_gets_a_409(self, mock_fetch: MagicMock, mock_store: MagicMock) -> None:
        mock_fetch.return_value = _snapshot(_row(1), etag='"v2"')

        status, _ = _call(_event("PUT", "/api/ledger", {"etag": '"v1"', "rows": []}))

        assert status == 409
        mock_store.assert_not_called()

    @patch("corderohq.hsa_api_handler.store_ledger_if_unchanged", side_effect=LedgerConflictError())
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    def test_a_write_that_loses_the_race_gets_a_409(self, mock_fetch: MagicMock, mock_store: MagicMock) -> None:
        mock_fetch.return_value = _snapshot(_row(1))

        status, _ = _call(_event("PUT", "/api/ledger", {"etag": '"v1"', "rows": []}))

        assert status == 409

    @patch("corderohq.hsa_api_handler.store_ledger_if_unchanged")
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    def test_a_bad_row_gets_a_400_with_the_problems(self, mock_fetch: MagicMock, mock_store: MagicMock) -> None:
        mock_fetch.return_value = _snapshot(_row(1))
        rows = [{**hsa_api_handler.row_to_json(_row(1)), "amount": "lots", "patient": "CHRIS"}]

        status, body = _call(_event("PUT", "/api/ledger", {"etag": '"v1"', "rows": rows}))

        assert status == 400
        assert {e["field"] for e in body["errors"]} == {"amount", "patient"}
        mock_store.assert_not_called()

    @pytest.mark.parametrize("raw", ["{not json", "[1]", '{"etag": 5, "rows": []}'])
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    def test_a_bad_body_gets_a_400(self, mock_fetch: MagicMock, raw: str) -> None:
        mock_fetch.return_value = _snapshot(_row(1))
        event = _event("PUT", "/api/ledger")
        event["body"] = raw

        status, _ = _call(event)

        assert status == 400


class TestReceipts:
    @patch("corderohq.hsa_api_handler.generate_presigned_receipt_url", return_value="https://signed")
    def test_get_returns_a_presigned_url(self, mock_sign: MagicMock) -> None:
        status, body = _call(_event("GET", "/api/receipt", query={"key": "receipts/2026/1.pdf"}))
        assert (status, body) == (200, {"url": "https://signed"})

    @pytest.mark.parametrize("key", ["", "ledger/hsa-receipts.csv", "receipts/../ledger/hsa-receipts.csv"])
    @patch("corderohq.hsa_api_handler.generate_presigned_receipt_url")
    def test_get_refuses_a_key_outside_receipts(self, mock_sign: MagicMock, key: str) -> None:
        status, _ = _call(_event("GET", "/api/receipt", query={"key": key}))
        assert status == 400
        mock_sign.assert_not_called()

    @patch("corderohq.hsa_api_handler.delete_object")
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    @patch("corderohq.hsa_api_handler.object_size", return_value=10)
    def test_delete_removes_an_orphan_and_its_raw_email(
        self, mock_size: MagicMock, mock_fetch: MagicMock, mock_delete: MagicMock
    ) -> None:
        mock_fetch.return_value = _snapshot(_row(1))

        status, _ = _call(_event("DELETE", "/api/receipt", query={"key": "receipts/2026/orphan.pdf"}))

        assert status == 200
        assert [call.args for call in mock_delete.call_args_list] == [
            ("bucket", "email-sources/2026/orphan.eml"),
            ("bucket", "receipts/2026/orphan.pdf"),
        ]

    @patch("corderohq.hsa_api_handler.delete_object")
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    @patch("corderohq.hsa_api_handler.object_size", side_effect=[10, None])
    def test_delete_removes_an_orphan_with_no_raw_email(
        self, mock_size: MagicMock, mock_fetch: MagicMock, mock_delete: MagicMock
    ) -> None:
        mock_fetch.return_value = _snapshot(_row(1))

        status, _ = _call(_event("DELETE", "/api/receipt", query={"key": "receipts/2026/orphan.pdf"}))

        assert status == 200
        mock_delete.assert_called_once_with("bucket", "receipts/2026/orphan.pdf")

    @patch("corderohq.hsa_api_handler.delete_object")
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    @patch("corderohq.hsa_api_handler.object_size", return_value=10)
    def test_delete_refuses_a_receipt_that_a_row_uses(
        self, mock_size: MagicMock, mock_fetch: MagicMock, mock_delete: MagicMock
    ) -> None:
        mock_fetch.return_value = _snapshot(_row(1))

        status, _ = _call(_event("DELETE", "/api/receipt", query={"key": "receipts/2026/1.pdf"}))

        assert status == 409
        mock_delete.assert_not_called()


class TestUploads:
    @patch("corderohq.hsa_api_handler.generate_presigned_upload", return_value={"url": "https://s3", "fields": {}})
    def test_returns_a_presigned_post_for_a_raw_upload_key(self, mock_post: MagicMock) -> None:
        body = {"filename": "r.pdf", "content_type": "application/pdf", "size": 1000}

        status, result = _call(_event("POST", "/api/uploads", body))

        assert status == 200
        assert result["key"].startswith("raw-uploads/")
        assert result["key"].endswith(".pdf")
        assert mock_post.call_args.args[3] == MAX_RECEIPT_BYTES

    @patch("corderohq.hsa_api_handler.generate_presigned_upload")
    def test_a_file_too_large_gets_a_413(self, mock_post: MagicMock) -> None:
        body = {"filename": "r.pdf", "content_type": "application/pdf", "size": MAX_RECEIPT_BYTES + 1}
        status, _ = _call(_event("POST", "/api/uploads", body))
        assert status == 413
        mock_post.assert_not_called()

    @pytest.mark.parametrize(
        "body",
        [
            {"filename": "r.html", "content_type": "text/html", "size": 10},
            {"filename": "", "content_type": "application/pdf", "size": 10},
            {"filename": "r.pdf", "content_type": "application/pdf", "size": 0},
            {"filename": "r.pdf", "content_type": "application/pdf", "size": "10"},
        ],
    )
    @patch("corderohq.hsa_api_handler.generate_presigned_upload")
    def test_a_bad_request_gets_a_400(self, mock_post: MagicMock, body: dict[str, Any]) -> None:
        status, _ = _call(_event("POST", "/api/uploads", body))
        assert status == 400
        mock_post.assert_not_called()


class TestAnalyze:
    _BODY: dict[str, Any] = {  # noqa: RUF012
        "key": "raw-uploads/abc.pdf",
        "filename": "r.pdf",
        "content_type": "application/pdf",
    }

    @patch("corderohq.hsa_api_handler.object_size", return_value=1000)
    @patch("corderohq.hsa_api_handler._LAMBDA_CLIENT")
    def test_calls_the_receipt_lambda_and_returns_its_answer(
        self, mock_lambda: MagicMock, mock_size: MagicMock
    ) -> None:
        answer = {"statusCode": 200, "body": json.dumps({"upload_id": _UPLOAD_ID, "entries": [], "rejections": []})}
        mock_lambda.invoke.return_value = {"Payload": io.BytesIO(json.dumps(answer).encode())}

        status, body = _call(_event("POST", "/api/receipts/analyze", {**self._BODY, "force_store": True}))

        assert status == 200
        assert body["upload_id"] == _UPLOAD_ID
        payload = json.loads(mock_lambda.invoke.call_args.kwargs["Payload"])
        assert payload == {
            "source": "web-analyze",
            "key": "raw-uploads/abc.pdf",
            "content_type": "application/pdf",
            "filename": "r.pdf",
            "force_store": True,
            "store_only": False,
        }

    @patch("corderohq.hsa_api_handler.object_size", return_value=MAX_RECEIPT_BYTES + 1)
    @patch("corderohq.hsa_api_handler._LAMBDA_CLIENT")
    def test_a_file_too_large_never_reaches_the_receipt_lambda(
        self, mock_lambda: MagicMock, mock_size: MagicMock
    ) -> None:
        status, _ = _call(_event("POST", "/api/receipts/analyze", self._BODY))
        assert status == 413
        mock_lambda.invoke.assert_not_called()

    @pytest.mark.parametrize(
        "overrides",
        [
            {"key": "receipts/2026/1.pdf"},
            {"key": "raw-uploads/../ledger/hsa-receipts.csv"},
            {"force_store": True, "store_only": True},
            {"force_store": "yes"},
        ],
    )
    @patch("corderohq.hsa_api_handler._LAMBDA_CLIENT")
    def test_a_bad_request_gets_a_400(self, mock_lambda: MagicMock, overrides: dict[str, Any]) -> None:
        status, _ = _call(_event("POST", "/api/receipts/analyze", {**self._BODY, **overrides}))
        assert status == 400
        mock_lambda.invoke.assert_not_called()


_ENTRY = {
    "service_date": "2026-11-12",
    "payment_date": "",
    "provider": "Kaiser",
    "patient": "SAM",
    "category": "Medical",
    "description": "Visit",
    "amount": "35.00",
}


class TestCommit:
    @patch("corderohq.hsa_api_handler.delete_pending")
    @patch("corderohq.hsa_api_handler.append_ledger_entries")
    @patch("corderohq.hsa_api_handler.promote_pending", return_value="s3://bucket/receipts/2026/k.pdf")
    @patch("corderohq.hsa_api_handler.fetch_pending_metadata", return_value={"short_description": "Medical"})
    def test_moves_the_receipt_and_adds_the_rows(
        self, mock_meta: MagicMock, mock_promote: MagicMock, mock_append: MagicMock, mock_delete: MagicMock
    ) -> None:
        status, body = _call(
            _event("POST", "/api/receipts/commit", {"upload_id": _UPLOAD_ID, "entries": [_ENTRY, _ENTRY]})
        )

        assert (status, body) == (200, {"added": 2, "receipt_s3_uri": "s3://bucket/receipts/2026/k.pdf"})
        mock_promote.assert_called_once_with("bucket", _UPLOAD_ID, "2026-11-12", "Kaiser", "Medical")
        entries = mock_append.call_args.args[1]
        assert [e.receipt_s3_uri for e in entries] == ["s3://bucket/receipts/2026/k.pdf"] * 2
        assert entries[0].amount == 35.0
        mock_delete.assert_called_once_with("bucket", _UPLOAD_ID)

    @patch("corderohq.hsa_api_handler.promote_pending")
    @patch("corderohq.hsa_api_handler.fetch_pending_metadata", return_value=None)
    def test_an_expired_upload_gets_a_404(self, mock_meta: MagicMock, mock_promote: MagicMock) -> None:
        status, _ = _call(_event("POST", "/api/receipts/commit", {"upload_id": _UPLOAD_ID, "entries": [_ENTRY]}))
        assert status == 404
        mock_promote.assert_not_called()

    @pytest.mark.parametrize(
        ("overrides", "field"),
        [
            ({"provider": ""}, "provider"),
            ({"amount": ""}, "amount"),
            ({"amount": "12.345"}, "amount"),
            ({"service_date": "", "payment_date": ""}, "service_date"),
            ({"service_date": "2025-01-10"}, "service_date"),
            ({"patient": "CHRIS"}, "patient"),
            ({"category": "Groceries"}, "category"),
        ],
    )
    @patch("corderohq.hsa_api_handler.promote_pending")
    @patch("corderohq.hsa_api_handler.fetch_pending_metadata", return_value={"short_description": "Medical"})
    def test_a_bad_entry_gets_a_400(
        self, mock_meta: MagicMock, mock_promote: MagicMock, overrides: dict[str, str], field: str
    ) -> None:
        entry = {**_ENTRY, **overrides}
        status, body = _call(_event("POST", "/api/receipts/commit", {"upload_id": _UPLOAD_ID, "entries": [entry]}))
        assert status == 400
        assert field in {e["field"] for e in body["errors"]}
        mock_promote.assert_not_called()

    @pytest.mark.parametrize(
        "body",
        [
            {"upload_id": "../ledger", "entries": [_ENTRY]},
            {"upload_id": _UPLOAD_ID, "entries": []},
            {"upload_id": _UPLOAD_ID},
        ],
    )
    @patch("corderohq.hsa_api_handler.promote_pending")
    def test_a_bad_request_gets_a_400(self, mock_promote: MagicMock, body: dict[str, Any]) -> None:
        status, _ = _call(_event("POST", "/api/receipts/commit", body))
        assert status == 400
        mock_promote.assert_not_called()


class TestDrift:
    @patch("corderohq.hsa_api_handler.fetch_ledger_snapshot")
    @patch("corderohq.hsa_api_handler.list_receipt_keys")
    def test_finds_orphans_and_broken_references(self, mock_keys: MagicMock, mock_fetch: MagicMock) -> None:
        mock_keys.return_value = ["receipts/2026/1.pdf", "receipts/2026/orphan.pdf"]
        mock_fetch.return_value = _snapshot(_row(1), _row(2), _row(3, receipt_s3_uri=""))

        status, body = _call(_event("GET", "/api/drift"))

        assert status == 200
        assert body["receipt_count"] == 2
        assert body["row_count"] == 3
        assert body["orphaned"] == ["s3://bucket/receipts/2026/orphan.pdf"]
        assert [r["id"] for r in body["broken"]] == [2, 3]
