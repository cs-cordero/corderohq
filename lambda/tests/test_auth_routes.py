import base64
import io
import json
import os
import urllib.error
from collections.abc import Iterator
from email.message import Message
from typing import Any
from unittest.mock import MagicMock, patch

import pytest
from botocore.exceptions import ClientError

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")

from corderohq.access import groups_grant_access
from corderohq.auth_routes import AuthSettings, handle_auth, is_auth_path

_SETTINGS = AuthSettings(client_id="client-1", hosted_origin="https://auth.example.com", app_name="hsa", stage="dev")
_COOKIE = "chq-refresh-dev"
_CALLBACK_BODY = {"code": "c-1", "codeVerifier": "v-1", "redirectUri": "https://dev.hsa.corderohq.com/callback"}


def _token(groups: list[str] | None) -> str:
    claims: dict[str, Any] = {"sub": "sub-1"}
    if groups is not None:
        claims["cognito:groups"] = groups
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"header.{payload}.signature"


def _result(groups: list[str] | None = None, refresh: str | None = "refresh-1") -> dict[str, Any]:
    result: dict[str, Any] = {
        "AccessToken": _token(["all-access-dev"] if groups is None else groups),
        "IdToken": "id-1",
        "ExpiresIn": 900,
    }
    if refresh is not None:
        result["RefreshToken"] = refresh
    return result


def _event(
    route: str,
    body: object = None,
    method: str = "POST",
    content_type: str | None = "application/json",
    cookies: list[str] | None = None,
) -> dict[str, Any]:
    event: dict[str, Any] = {
        "requestContext": {"http": {"method": method}},
        "rawPath": f"/api/auth/{route}",
        "headers": {"content-type": content_type} if content_type else {},
        "body": json.dumps({} if body is None else body),
    }
    if cookies is not None:
        event["cookies"] = cookies
    return event


def _client_error(code: str, message: str = "refused") -> ClientError:
    return ClientError({"Error": {"Code": code, "Message": message}}, "InitiateAuth")


def _body(response: dict[str, Any]) -> dict[str, Any]:
    return json.loads(response["body"])


@pytest.fixture
def cognito() -> Iterator[MagicMock]:
    with patch("corderohq.auth_routes._COGNITO_CLIENT") as client:
        yield client


class TestRequestRules:
    def test_is_auth_path(self) -> None:
        assert is_auth_path("/api/auth/refresh")
        assert not is_auth_path("/api/ledger")

    def test_an_unknown_route_is_404(self, cognito: MagicMock) -> None:
        assert handle_auth(_event("nothing"), _SETTINGS)["statusCode"] == 404

    def test_only_post_is_accepted(self, cognito: MagicMock) -> None:
        assert handle_auth(_event("refresh", method="GET"), _SETTINGS)["statusCode"] == 405

    @pytest.mark.parametrize("content_type", [None, "text/plain", "application/x-www-form-urlencoded"])
    def test_a_body_that_is_not_json_is_refused(self, cognito: MagicMock, content_type: str | None) -> None:
        response = handle_auth(_event("refresh", content_type=content_type, cookies=[f"{_COOKIE}=r"]), _SETTINGS)

        assert response["statusCode"] == 400
        cognito.initiate_auth.assert_not_called()

    def test_the_content_type_can_have_a_charset(self, cognito: MagicMock) -> None:
        cognito.initiate_auth.return_value = {"AuthenticationResult": _result(refresh=None)}

        event = _event("refresh", content_type="application/json; charset=utf-8", cookies=[f"{_COOKIE}=r"])

        response = handle_auth(event, _SETTINGS)

        assert response["statusCode"] == 200

    def test_a_missing_field_is_400(self, cognito: MagicMock) -> None:
        response = handle_auth(_event("sign-in", {"email": "a@example.com"}), _SETTINGS)

        assert response["statusCode"] == 400
        cognito.initiate_auth.assert_not_called()


class TestSignIn:
    def test_the_password_with_mfa_returns_the_code_step(self, cognito: MagicMock) -> None:
        cognito.initiate_auth.return_value = {
            "ChallengeName": "SOFTWARE_TOKEN_MFA",
            "Session": "s-1",
            "ChallengeParameters": {"USER_ID_FOR_SRP": "user-1"},
        }

        response = handle_auth(_event("sign-in", {"email": "a@example.com", "password": "pw"}), _SETTINGS)

        assert _body(response) == {"step": "code", "session": "s-1", "username": "user-1"}
        assert "cookies" not in response
        kwargs = cognito.initiate_auth.call_args.kwargs
        assert kwargs["AuthFlow"] == "USER_PASSWORD_AUTH"
        assert kwargs["ClientId"] == "client-1"

    def test_a_password_reset_goes_to_the_hosted_page(self, cognito: MagicMock) -> None:
        cognito.initiate_auth.side_effect = _client_error("PasswordResetRequiredException")

        response = handle_auth(_event("sign-in", {"email": "a@example.com", "password": "pw"}), _SETTINGS)

        assert _body(response) == {"step": "hosted"}

    def test_a_new_password_challenge_goes_to_the_hosted_page(self, cognito: MagicMock) -> None:
        cognito.initiate_auth.return_value = {"ChallengeName": "NEW_PASSWORD_REQUIRED", "Session": "s-1"}

        response = handle_auth(_event("sign-in", {"email": "a@example.com", "password": "pw"}), _SETTINGS)

        assert _body(response) == {"step": "hosted"}

    def test_a_wrong_password_returns_the_cognito_type(self, cognito: MagicMock) -> None:
        message = "Incorrect username or password."
        cognito.initiate_auth.side_effect = _client_error("NotAuthorizedException", message)

        response = handle_auth(_event("sign-in", {"email": "a@example.com", "password": "pw"}), _SETTINGS)

        assert response["statusCode"] == 401
        assert _body(response) == {"type": "NotAuthorizedException", "message": message}


class TestCode:
    def test_a_good_code_sets_the_cookie_and_returns_the_tokens(self, cognito: MagicMock) -> None:
        cognito.respond_to_auth_challenge.return_value = {"AuthenticationResult": _result()}

        response = handle_auth(_event("code", {"session": "s-1", "username": "user-1", "code": "123456"}), _SETTINGS)

        assert response["statusCode"] == 200
        body = _body(response)
        assert body["step"] == "done"
        assert body["idToken"] == "id-1"
        assert body["expiresIn"] == 900
        assert "refresh-1" not in response["body"]
        cookie = response["cookies"][0]
        assert cookie.startswith(f"{_COOKIE}=refresh-1;")
        parts = ["Domain=.corderohq.com", "Path=/api/auth", "Max-Age=86400", "Secure", "HttpOnly", "SameSite=Strict"]
        for part in parts:
            assert part in cookie

    def test_a_user_with_no_access_gets_403_and_no_cookie(self, cognito: MagicMock) -> None:
        cognito.respond_to_auth_challenge.return_value = {"AuthenticationResult": _result(groups=["hsa-prod"])}

        response = handle_auth(_event("code", {"session": "s-1", "username": "user-1", "code": "123456"}), _SETTINGS)

        assert response["statusCode"] == 403
        assert _body(response)["type"] == "NoAccess"
        assert "cookies" not in response
        cognito.revoke_token.assert_called_once_with(Token="refresh-1", ClientId="client-1")

    def test_the_app_group_of_the_stage_gives_access(self, cognito: MagicMock) -> None:
        cognito.respond_to_auth_challenge.return_value = {"AuthenticationResult": _result(groups=["hsa-dev"])}

        response = handle_auth(_event("code", {"session": "s-1", "username": "user-1", "code": "123456"}), _SETTINGS)

        assert response["statusCode"] == 200

    def test_a_token_with_no_groups_has_no_access(self, cognito: MagicMock) -> None:
        result = {**_result(), "AccessToken": _token(None)}
        cognito.respond_to_auth_challenge.return_value = {"AuthenticationResult": result}

        response = handle_auth(_event("code", {"session": "s-1", "username": "user-1", "code": "123456"}), _SETTINGS)

        assert response["statusCode"] == 403


class TestPasskey:
    def test_start_returns_the_options(self, cognito: MagicMock) -> None:
        cognito.initiate_auth.return_value = {
            "ChallengeName": "WEB_AUTHN",
            "Session": "s-1",
            "ChallengeParameters": {
                "CREDENTIAL_REQUEST_OPTIONS": '{"challenge": "abc"}',
                "USER_ID_FOR_SRP": "user-1",
            },
        }

        response = handle_auth(_event("passkey/start", {"email": "a@example.com"}), _SETTINGS)

        assert _body(response) == {"session": "s-1", "username": "user-1", "options": {"challenge": "abc"}}
        assert cognito.initiate_auth.call_args.kwargs["AuthParameters"]["PREFERRED_CHALLENGE"] == "WEB_AUTHN"

    def test_start_for_an_account_with_no_passkey(self, cognito: MagicMock) -> None:
        cognito.initiate_auth.return_value = {"ChallengeName": "PASSWORD", "Session": "s-1"}

        response = handle_auth(_event("passkey/start", {"email": "a@example.com"}), _SETTINGS)

        assert response["statusCode"] == 400
        assert _body(response)["type"] == "PasskeyUnavailable"

    def test_finish_sends_the_credential_and_sets_the_cookie(self, cognito: MagicMock) -> None:
        cognito.respond_to_auth_challenge.return_value = {"AuthenticationResult": _result()}
        credential = {"id": "cred-1", "response": {"signature": "sig"}}

        response = handle_auth(
            _event("passkey/finish", {"session": "s-1", "username": "user-1", "credential": credential}), _SETTINGS
        )

        assert response["statusCode"] == 200
        assert response["cookies"][0].startswith(f"{_COOKIE}=refresh-1;")
        responses = cognito.respond_to_auth_challenge.call_args.kwargs["ChallengeResponses"]
        assert json.loads(responses["CREDENTIAL"]) == credential

    def test_finish_needs_a_credential_object(self, cognito: MagicMock) -> None:
        response = handle_auth(
            _event("passkey/finish", {"session": "s-1", "username": "user-1", "credential": "text"}), _SETTINGS
        )

        assert response["statusCode"] == 400


class TestCallback:
    def test_the_exchange_sets_the_cookie(self, cognito: MagicMock) -> None:
        tokens = {
            "access_token": _token(["all-access-dev"]),
            "id_token": "id-1",
            "refresh_token": "refresh-1",
            "expires_in": 900,
        }
        with patch("corderohq.auth_routes.urllib.request.urlopen") as urlopen:
            urlopen.return_value.__enter__.return_value.read.return_value = json.dumps(tokens).encode()

            response = handle_auth(_event("callback", _CALLBACK_BODY), _SETTINGS)

        assert response["statusCode"] == 200
        assert response["cookies"][0].startswith(f"{_COOKIE}=refresh-1;")
        request = urlopen.call_args.args[0]
        assert request.full_url == "https://auth.example.com/oauth2/token"
        assert b"code_verifier=v-1" in request.data
        assert b"client_id=client-1" in request.data

    def test_a_failed_exchange_returns_400(self, cognito: MagicMock) -> None:
        error = urllib.error.HTTPError("url", 400, "Bad Request", Message(), io.BytesIO(b'{"error":"invalid_grant"}'))
        with patch("corderohq.auth_routes.urllib.request.urlopen", side_effect=error):
            response = handle_auth(_event("callback", _CALLBACK_BODY), _SETTINGS)

        assert response["statusCode"] == 400
        assert _body(response)["type"] == "TokenExchangeFailed"


class TestRefresh:
    def test_no_cookie_is_401(self, cognito: MagicMock) -> None:
        response = handle_auth(_event("refresh"), _SETTINGS)

        assert response["statusCode"] == 401
        cognito.initiate_auth.assert_not_called()

    def test_the_cookie_of_another_stage_is_not_used(self, cognito: MagicMock) -> None:
        response = handle_auth(_event("refresh", cookies=["chq-refresh-prod=r"]), _SETTINGS)

        assert response["statusCode"] == 401

    def test_a_good_cookie_returns_new_tokens(self, cognito: MagicMock) -> None:
        cognito.initiate_auth.return_value = {"AuthenticationResult": _result(refresh=None)}

        response = handle_auth(_event("refresh", cookies=["other=x", f"{_COOKIE}=refresh-1"]), _SETTINGS)

        assert response["statusCode"] == 200
        assert _body(response)["idToken"] == "id-1"
        assert "cookies" not in response
        kwargs = cognito.initiate_auth.call_args.kwargs
        assert kwargs["AuthFlow"] == "REFRESH_TOKEN_AUTH"
        assert kwargs["AuthParameters"] == {"REFRESH_TOKEN": "refresh-1"}

    def test_a_refused_refresh_token_clears_the_cookie(self, cognito: MagicMock) -> None:
        cognito.initiate_auth.side_effect = _client_error("NotAuthorizedException")

        response = handle_auth(_event("refresh", cookies=[f"{_COOKIE}=old"]), _SETTINGS)

        assert response["statusCode"] == 401
        assert "Max-Age=0" in response["cookies"][0]

    def test_no_access_keeps_the_cookie(self, cognito: MagicMock) -> None:
        result = _result(groups=["personal-finance-dev"], refresh=None)
        cognito.initiate_auth.return_value = {"AuthenticationResult": result}

        response = handle_auth(_event("refresh", cookies=[f"{_COOKIE}=refresh-1"]), _SETTINGS)

        assert response["statusCode"] == 403
        assert "cookies" not in response
        cognito.revoke_token.assert_not_called()


class TestSignOut:
    def test_sign_out_revokes_and_clears_the_cookie(self, cognito: MagicMock) -> None:
        response = handle_auth(_event("sign-out", cookies=[f"{_COOKIE}=refresh-1"]), _SETTINGS)

        assert response["statusCode"] == 200
        cognito.revoke_token.assert_called_once_with(Token="refresh-1", ClientId="client-1")
        assert response["cookies"][0].startswith(f"{_COOKIE}=;")
        assert "Max-Age=0" in response["cookies"][0]

    def test_sign_out_continues_when_the_revoke_fails(self, cognito: MagicMock) -> None:
        cognito.revoke_token.side_effect = _client_error("UnsupportedTokenTypeException")

        response = handle_auth(_event("sign-out", cookies=[f"{_COOKIE}=refresh-1"]), _SETTINGS)

        assert response["statusCode"] == 200

    def test_sign_out_with_no_cookie(self, cognito: MagicMock) -> None:
        response = handle_auth(_event("sign-out"), _SETTINGS)

        assert response["statusCode"] == 200
        cognito.revoke_token.assert_not_called()


class TestGroupsGrantAccess:
    @pytest.mark.parametrize(
        ("groups", "expected"),
        [
            ({"all-access-dev"}, True),
            ({"hsa-dev"}, True),
            ({"all-access-prod", "hsa-prod"}, False),
            ({"personal-finance-dev"}, False),
            (set(), False),
        ],
    )
    def test_each_grant_is_for_one_app_and_one_stage(self, groups: set[str], expected: bool) -> None:
        assert groups_grant_access(frozenset(groups), "hsa", "dev") is expected
