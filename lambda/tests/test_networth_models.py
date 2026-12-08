import pytest

from corderohq.networth.models import validate_birth_year_month


class TestValidateBirthYearMonth:
    def test_accepts_year_month(self) -> None:
        assert validate_birth_year_month("1985-07") == "1985-07"

    def test_accepts_the_first_month(self) -> None:
        assert validate_birth_year_month("1900-01") == "1900-01"

    @pytest.mark.parametrize("bad", ["1985-7", "1985", "1985-07-01", "", None, 198507, "1985-00", "1985-13", "1899-12"])
    def test_rejects_bad_format(self, bad: object) -> None:
        with pytest.raises(ValueError, match="birthYearMonth"):
            validate_birth_year_month(bad)
