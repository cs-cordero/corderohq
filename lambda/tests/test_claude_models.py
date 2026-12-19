from collections.abc import Iterator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from corderohq import claude_models
from corderohq.claude_models import Capability, NoModelError, latest_haiku

_RECEIPT_NEEDS = frozenset({Capability.IMAGE_INPUT, Capability.PDF_INPUT})


@pytest.fixture(autouse=True)
def _empty_cache() -> Iterator[None]:
    claude_models._SELECTED.clear()
    yield
    claude_models._SELECTED.clear()


def _model(
    model_id: str, line: str | None, year: int, images: bool = True, pdfs: bool = True, low_effort: bool = True
) -> SimpleNamespace:
    return SimpleNamespace(
        id=model_id,
        display_name=model_id,
        line=line,
        created_at=datetime(year, 1, 1, tzinfo=UTC),
        capabilities=SimpleNamespace(
            image_input=SimpleNamespace(supported=images),
            pdf_input=SimpleNamespace(supported=pdfs),
            effort=SimpleNamespace(low=SimpleNamespace(supported=low_effort)),
        ),
    )


def _client(*models: SimpleNamespace) -> Any:
    client: Any = MagicMock()
    client.models.list.return_value = list(models)
    return client


def test_selects_the_newest_active_haiku() -> None:
    client = _client(
        _model("claude-haiku-5-5", "haiku", 2026),
        _model("claude-haiku-6-5", "haiku", 2027),
        _model("claude-opus-9", "opus", 2028),
        _model("claude-other", None, 2029),
    )

    assert latest_haiku(client) == "claude-haiku-6-5"
    client.models.list.assert_called_once_with(lifecycle=["active"])


def test_skips_a_newer_haiku_without_the_needed_capabilities() -> None:
    client = _client(
        _model("claude-haiku-5-5", "haiku", 2026),
        _model("claude-haiku-6-5", "haiku", 2027, pdfs=False),
    )

    assert latest_haiku(client, _RECEIPT_NEEDS) == "claude-haiku-5-5"
    assert latest_haiku(client) == "claude-haiku-6-5"


def test_low_effort_need_skips_a_haiku_without_low_effort() -> None:
    client = _client(
        _model("claude-haiku-5-5", "haiku", 2026),
        _model("claude-haiku-6-5", "haiku", 2027, low_effort=False),
    )

    assert latest_haiku(client, frozenset({Capability.LOW_EFFORT})) == "claude-haiku-5-5"


def test_fails_when_no_active_haiku_exists() -> None:
    client = _client(_model("claude-opus-9", "opus", 2028))

    with pytest.raises(NoModelError):
        latest_haiku(client)


def test_a_models_api_error_goes_to_the_caller() -> None:
    client: Any = MagicMock()
    client.models.list.side_effect = ConnectionError("the Models API is down")

    with pytest.raises(ConnectionError):
        latest_haiku(client)


def test_keeps_the_selection_for_one_hour(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [1000.0]
    monkeypatch.setattr(claude_models.time, "monotonic", lambda: clock[0])
    client = _client(_model("claude-haiku-5-5", "haiku", 2026))

    latest_haiku(client)
    clock[0] += 60 * 60 - 1
    latest_haiku(client)
    assert client.models.list.call_count == 1

    client.models.list.return_value = [_model("claude-haiku-6-5", "haiku", 2027)]
    clock[0] += 2
    assert latest_haiku(client) == "claude-haiku-6-5"
    assert client.models.list.call_count == 2
