import pytest

from corderohq.util import YEAR_MONTH_PATTERN


class TestYearMonthPattern:
    @pytest.mark.parametrize("value", ["2026-01", "2026-09", "2026-12", "1900-01"])
    def test_accepts_a_real_month(self, value: str) -> None:
        assert YEAR_MONTH_PATTERN.match(value)

    @pytest.mark.parametrize("value", ["2026-00", "2026-13", "2026-1", "2026-001", "26-01", "2026/01", "2026-01-01"])
    def test_refuses_a_month_that_does_not_exist_or_has_the_wrong_form(self, value: str) -> None:
        assert not YEAR_MONTH_PATTERN.match(value)
