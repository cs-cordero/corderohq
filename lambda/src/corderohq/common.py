from __future__ import annotations

from dataclasses import dataclass
from typing import Any, assert_never


@dataclass(frozen=True)
class Keep:
    """A change that leaves a field as it is."""


@dataclass(frozen=True)
class SetTo[T]:
    """A change that sets a field to `value`."""

    value: T


@dataclass(frozen=True)
class Remove:
    """A change that removes an optional field."""


type FieldChange[T] = Keep | SetTo[T] | Remove


def resolve_change[T](change: FieldChange[T], current: T | None) -> T | None:
    """Return the value of a field after `change`: `current` for Keep, the new value for SetTo, and None for Remove."""

    match change:
        case Keep():
            return current
        case SetTo(value=value):
            return value
        case Remove():
            return None
        case _:
            assert_never(change)


NAME_MAX_LENGTH = 100
EXPLANATION_MAX_LENGTH = 1000


def parse_name(value: Any, name: str) -> str:
    """Return a required name, such as the name of a category, without outer white space.

    Raise ValueError if the value is not a string, is empty, or is longer than NAME_MAX_LENGTH.
    """

    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} is required")
    text = value.strip()
    if len(text) > NAME_MAX_LENGTH:
        raise ValueError(f"{name} must be at most {NAME_MAX_LENGTH} characters")
    return text


def parse_explanation(value: Any, name: str = "explanation") -> str | None:
    """Return an optional explanation without outer white space. None and an empty string give None.

    Raise ValueError if the value is not a string, or is longer than EXPLANATION_MAX_LENGTH.
    """

    text = parse_optional_str(value, name)
    if text is not None and len(text) > EXPLANATION_MAX_LENGTH:
        raise ValueError(f"{name} must be at most {EXPLANATION_MAX_LENGTH} characters")
    return text


def parse_optional_str(value: Any, name: str) -> str | None:
    """Return the value without outer white space. None and an empty string give None.

    Raise ValueError if the value is not a string.
    """

    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{name} must be a string")
    return value.strip() or None
