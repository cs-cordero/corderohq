"""Tests for the app access check."""

from typing import Any

import pytest

from corderohq.access import has_app_access, user_groups


def _event_with_groups(groups: Any) -> dict[str, Any]:
    return {"requestContext": {"authorizer": {"jwt": {"claims": {"cognito:groups": groups}}}}}


class TestUserGroups:
    def test_an_event_with_no_claims_has_no_groups(self) -> None:
        assert user_groups({}) == frozenset()

    def test_a_list(self) -> None:
        assert user_groups(_event_with_groups(["a", "b"])) == {"a", "b"}

    def test_a_json_list_string(self) -> None:
        assert user_groups(_event_with_groups('["a", "b"]')) == {"a", "b"}

    def test_the_http_api_list_string(self) -> None:
        assert user_groups(_event_with_groups("[all-access-dev personal-finance-admin-dev]")) == frozenset(
            {"all-access-dev", "personal-finance-admin-dev"}
        )

    def test_the_http_api_list_string_with_one_group(self) -> None:
        assert user_groups(_event_with_groups("[all-access-dev]")) == frozenset({"all-access-dev"})

    def test_a_comma_separated_string(self) -> None:
        assert user_groups(_event_with_groups(" a , b ,")) == {"a", "b"}

    @pytest.mark.parametrize("raw", ["", "   ", "[]", '["unclosed', '{"key": "value"}', 5])
    def test_a_claim_that_cannot_be_read_gives_no_groups(self, raw: object) -> None:
        assert user_groups(_event_with_groups(raw)) == frozenset()


class TestHasAppAccess:
    @pytest.mark.parametrize(
        ("groups", "app", "stage"),
        [
            (["all-access-dev"], "hsa", "dev"),
            (["all-access-prod"], "personal-finance", "prod"),
            (["hsa-dev"], "hsa", "dev"),
            (["other", "hsa-prod"], "hsa", "prod"),
        ],
    )
    def test_a_matching_group_gives_access(self, groups: list[str], app: str, stage: str) -> None:
        assert has_app_access(_event_with_groups(groups), app, stage) is True

    @pytest.mark.parametrize(
        ("groups", "app", "stage"),
        [
            # A grant on one stage gives nothing on the other stage.
            (["all-access-dev"], "hsa", "prod"),
            (["all-access-prod"], "hsa", "dev"),
            (["hsa-prod"], "hsa", "dev"),
            (["hsa-dev"], "hsa", "prod"),
            # A grant for one app gives nothing in another app.
            (["hsa-dev"], "personal-finance", "dev"),
            # A role group is not an access group.
            (["personal-finance-admin-dev"], "personal-finance", "dev"),
            ([], "hsa", "dev"),
        ],
    )
    def test_no_matching_group_gives_no_access(self, groups: list[str], app: str, stage: str) -> None:
        assert has_app_access(_event_with_groups(groups), app, stage) is False

    def test_an_event_with_no_claims_gives_no_access(self) -> None:
        assert has_app_access({}, "hsa", "dev") is False
