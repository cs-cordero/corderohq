from __future__ import annotations

import logging
import time
from enum import Enum, auto
from typing import TYPE_CHECKING, assert_never

# The anthropic package takes seconds to import. The personal finance API imports this module on each cold start,
# so the anthropic types are for the type checker only.
if TYPE_CHECKING:
    import anthropic
    from anthropic.types import ModelInfo

LOGGER = logging.getLogger(__name__)

_LINE = "haiku"
_CACHE_SECONDS = 60 * 60


class Capability(Enum):
    """A capability that a request needs from the model."""

    IMAGE_INPUT = auto()
    PDF_INPUT = auto()
    LOW_EFFORT = auto()


# The model that latest_haiku() selected for each set of needs, and the time of the selection.
_SELECTED: dict[frozenset[Capability], tuple[str, float]] = {}


class NoModelError(RuntimeError):
    """The Models API lists no active model in the Haiku line with the necessary capabilities."""


def latest_haiku(client: anthropic.Anthropic, needs: frozenset[Capability] = frozenset()) -> str:
    """Return the ID of the newest active model in the Haiku line that has each capability in `needs`.

    The Models API decides the model, so the app moves to a new Haiku without a code change. The result stays in
    memory for one hour, so a warm Lambda container calls the Models API at most one time each hour for each set of
    needs. An error from the Models API goes to the caller. Raise NoModelError if no model qualifies.
    """

    now = time.monotonic()
    cached = _SELECTED.get(needs)
    if cached is not None and now - cached[1] < _CACHE_SECONDS:
        return cached[0]

    candidates = [
        model for model in client.models.list(lifecycle=["active"]) if model.line == _LINE and _has_all(model, needs)
    ]
    if not candidates:
        names = ", ".join(sorted(need.name for need in needs)) or "none"
        raise NoModelError(f"The Models API lists no active {_LINE} model with these capabilities: {names}")

    newest = max(candidates, key=lambda model: model.created_at)
    LOGGER.info("Selected the Claude model %s (%s)", newest.id, newest.display_name)
    _SELECTED[needs] = (newest.id, now)
    return newest.id


def _has_all(model: ModelInfo, needs: frozenset[Capability]) -> bool:
    capabilities = model.capabilities
    if capabilities is None:
        return not needs
    for need in needs:
        match need:
            case Capability.IMAGE_INPUT:
                supported = capabilities.image_input.supported
            case Capability.PDF_INPUT:
                supported = capabilities.pdf_input.supported
            case Capability.LOW_EFFORT:
                supported = capabilities.effort.low.supported
            case _:
                assert_never(need)
        if not supported:
            return False
    return True
