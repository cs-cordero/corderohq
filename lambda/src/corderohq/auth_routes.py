from __future__ import annotations

import base64
import binascii
import json
import logging
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, assert_never

import boto3
from botocore.exceptions import ClientError

from corderohq.access import groups_grant_access

_LOGGER = logging.getLogger(__name__)

_COGNITO_CLIENT = boto3.client("cognito-idp")

_AUTH_PATH_PREFIX = "/api/auth/"

# The cookie is on the parent domain, so that every site of the stage gets it. The Vite proxy of local dev
# changes the domain to localhost.
_COOKIE_DOMAIN = ".corderohq.com"
_COOKIE_PATH = "/api/auth"
# The same as the refresh token validity of the Cognito client in `Platform-{stage}-AuthStack`.
_COOKIE_MAX_AGE_SECONDS = 86_400

# The Cognito errors that only the hosted page can resolve: a password reset, and an account that is not confirmed.
_HOSTED_ERRORS = frozenset({"PasswordResetRequiredException", "UserNotConfirmedException"})

# The HTTP status for each Cognito error that the page shows to the user. Every other Cognito error gets 400.
_ERROR_STATUS = {
    "NotAuthorizedException": 401,
    "TooManyRequestsException": 429,
    "LimitExceededException": 429,
    "InternalErrorException": 502,
}

_TOKEN_TIMEOUT_SECONDS = 10

_HEADERS = {
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
    "Content-Type": "application/json",
}


class _AuthRoute(StrEnum):
    SIGN_IN = "sign-in"
    CODE = "code"
    PASSKEY_START = "passkey/start"
    PASSKEY_FINISH = "passkey/finish"
    CALLBACK = "callback"
    REFRESH = "refresh"
    SIGN_OUT = "sign-out"


@dataclass(frozen=True)
class AuthSettings:
    """The values that each API gives to the sign-in routes."""

    client_id: str
    # The origin of the Cognito hosted page, for example `https://auth.corderohq.com`.
    hosted_origin: str
    app_name: str
    stage: str

    @property
    def cookie_name(self) -> str:
        return f"chq-refresh-{self.stage}"


class _BadRequestError(ValueError):
    """The request is not valid. The route returns the message with a 400."""


def is_auth_path(path: str) -> bool:
    """Return True for a path of the sign-in routes."""

    return path.startswith(_AUTH_PATH_PREFIX)


def handle_auth(event: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Route one request of the sign-in routes, `POST /api/auth/*`.

    The browser never holds the refresh token. These routes keep it in the cookie `chq-refresh-{stage}` on
    `.corderohq.com`, with `HttpOnly`, `Secure`, `SameSite=Strict`, and `Path=/api/auth`. Each site of a stage uses
    the same Cognito client, so one sign-in works on every site of that stage.

    API Gateway sends these routes with no JWT authorizer, because the user has no token yet. Each route accepts only
    `POST` with a JSON body. A form on another site cannot send a JSON body, so it cannot make a call with the cookie.
    A sign-in sets the cookie only if the groups of the user open this app on this stage.
    """

    method = event["requestContext"]["http"]["method"]
    try:
        route = _AuthRoute(event["rawPath"].removeprefix(_AUTH_PATH_PREFIX))
    except ValueError:
        return _error(404, "NotFound", "Not found")
    if method != "POST":
        return _error(405, "MethodNotAllowed", "Use POST")

    try:
        body = _json_body(event)
        match route:
            case _AuthRoute.SIGN_IN:
                return _sign_in(body, settings)
            case _AuthRoute.CODE:
                return _code(body, settings)
            case _AuthRoute.PASSKEY_START:
                return _passkey_start(body, settings)
            case _AuthRoute.PASSKEY_FINISH:
                return _passkey_finish(body, settings)
            case _AuthRoute.CALLBACK:
                return _callback(body, settings)
            case _AuthRoute.REFRESH:
                return _refresh(event, settings)
            case _AuthRoute.SIGN_OUT:
                return _sign_out(event, settings)
            case _:
                assert_never(route)
    except _BadRequestError as exc:
        return _error(400, "BadRequest", str(exc))
    except ClientError as exc:
        return _cognito_error(exc)


def _sign_in(body: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Send the email and the password. The next step is the TOTP code, or the hosted page."""

    email = _required_string(body, "email")
    password = _required_string(body, "password")
    try:
        response = _COGNITO_CLIENT.initiate_auth(
            AuthFlow="USER_PASSWORD_AUTH",
            ClientId=settings.client_id,
            AuthParameters={"USERNAME": email, "PASSWORD": password},
        )
    except ClientError as exc:
        if _error_code(exc) in _HOSTED_ERRORS:
            return _json(200, {"step": "hosted"})
        raise
    return _next_step(response, email, settings)


def _code(body: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Send the TOTP code of the authenticator app."""

    session = _required_string(body, "session")
    username = _required_string(body, "username")
    code = _required_string(body, "code")
    response = _COGNITO_CLIENT.respond_to_auth_challenge(
        ChallengeName="SOFTWARE_TOKEN_MFA",
        ClientId=settings.client_id,
        Session=session,
        ChallengeResponses={"USERNAME": username, "SOFTWARE_TOKEN_MFA_CODE": code},
    )
    return _next_step(response, username, settings)


def _passkey_start(body: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Start a passkey sign-in. Return the options for the browser prompt."""

    email = _required_string(body, "email")
    response = _COGNITO_CLIENT.initiate_auth(
        AuthFlow="USER_AUTH",
        ClientId=settings.client_id,
        AuthParameters={"USERNAME": email, "PREFERRED_CHALLENGE": "WEB_AUTHN"},
    )
    parameters = response.get("ChallengeParameters", {})
    options = parameters.get("CREDENTIAL_REQUEST_OPTIONS")
    session = response.get("Session")
    if response.get("ChallengeName") != "WEB_AUTHN" or not session or not options:
        return _error(400, "PasskeyUnavailable", "This account has no passkey.")
    return _json(
        200,
        {"session": session, "username": parameters.get("USER_ID_FOR_SRP") or email, "options": json.loads(options)},
    )


def _passkey_finish(body: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Send the signed answer of the passkey prompt."""

    session = _required_string(body, "session")
    username = _required_string(body, "username")
    credential = body.get("credential")
    if not isinstance(credential, dict):
        raise _BadRequestError("credential must be an object")
    response = _COGNITO_CLIENT.respond_to_auth_challenge(
        ChallengeName="WEB_AUTHN",
        ClientId=settings.client_id,
        Session=session,
        ChallengeResponses={"USERNAME": username, "CREDENTIAL": json.dumps(credential)},
    )
    return _next_step(response, username, settings)


def _callback(body: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Exchange the code from the hosted page for the tokens, with the PKCE verifier of the page.

    Cognito checks that `redirectUri` is the one of the sign-in, and that the client permits it.
    """

    form = urllib.parse.urlencode(
        {
            "grant_type": "authorization_code",
            "client_id": settings.client_id,
            "redirect_uri": _required_string(body, "redirectUri"),
            "code": _required_string(body, "code"),
            "code_verifier": _required_string(body, "codeVerifier"),
        }
    ).encode()
    request = urllib.request.Request(
        f"{settings.hosted_origin}/oauth2/token",
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=_TOKEN_TIMEOUT_SECONDS) as response:
            tokens = json.loads(response.read())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        _LOGGER.warning("The token exchange failed with %s: %s", exc.code, detail)
        return _error(400, "TokenExchangeFailed", f"The token exchange failed: {exc.code} {detail}".strip())
    return _signed_in(
        {
            "AccessToken": tokens["access_token"],
            "IdToken": tokens["id_token"],
            "RefreshToken": tokens.get("refresh_token"),
            "ExpiresIn": tokens["expires_in"],
        },
        settings,
    )


def _refresh(event: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Get new tokens with the refresh token of the cookie.

    A refresh token that Cognito refuses clears the cookie. A user with no access to this app gets a 403, and the
    cookie stays, because it can still open another app of the stage.
    """

    refresh_token = _cookie(event, settings.cookie_name)
    if refresh_token is None:
        return _error(401, "NoSession", "No session")
    try:
        response = _COGNITO_CLIENT.initiate_auth(
            AuthFlow="REFRESH_TOKEN_AUTH",
            ClientId=settings.client_id,
            AuthParameters={"REFRESH_TOKEN": refresh_token},
        )
    except ClientError as exc:
        if _error_code(exc) == "NotAuthorizedException":
            return _error(401, "NoSession", "The session ended", cookies=[_expired_cookie(settings)])
        raise
    result = response.get("AuthenticationResult")
    if not result:
        return _error(401, "NoSession", "The session ended", cookies=[_expired_cookie(settings)])
    if not groups_grant_access(_token_groups(result["AccessToken"]), settings.app_name, settings.stage):
        return _no_access()
    # With refresh token rotation on, Cognito returns a new refresh token. Without it, the old one stays.
    cookies = [_refresh_cookie(result["RefreshToken"], settings)] if result.get("RefreshToken") else []
    return _json(200, _tokens_body(result), cookies=cookies)


def _sign_out(event: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Revoke the refresh token of the cookie, and clear the cookie."""

    refresh_token = _cookie(event, settings.cookie_name)
    if refresh_token is not None:
        _revoke(refresh_token, settings)
    return _json(200, {}, cookies=[_expired_cookie(settings)])


def _next_step(response: dict[str, Any], username: str, settings: AuthSettings) -> dict[str, Any]:
    """Return the next step of a sign-in: the tokens, the TOTP code, or the hosted page."""

    result = response.get("AuthenticationResult")
    if result:
        return _signed_in(result, settings)
    session = response.get("Session")
    if response.get("ChallengeName") == "SOFTWARE_TOKEN_MFA" and session:
        cognito_name = response.get("ChallengeParameters", {}).get("USER_ID_FOR_SRP") or username
        return _json(200, {"step": "code", "session": session, "username": cognito_name})
    # NEW_PASSWORD_REQUIRED, MFA_SETUP, and each other challenge.
    return _json(200, {"step": "hosted"})


def _signed_in(result: dict[str, Any], settings: AuthSettings) -> dict[str, Any]:
    """Finish a sign-in: check the access, set the cookie, and return the tokens.

    A user with no access to this app gets a 403 and no cookie. The new refresh token is revoked, so that nobody can
    use it.
    """

    refresh_token = result.get("RefreshToken")
    if not groups_grant_access(_token_groups(result["AccessToken"]), settings.app_name, settings.stage):
        if refresh_token:
            _revoke(refresh_token, settings)
        return _no_access()
    cookies = [_refresh_cookie(refresh_token, settings)] if refresh_token else []
    return _json(200, {"step": "done", **_tokens_body(result)}, cookies=cookies)


def _tokens_body(result: dict[str, Any]) -> dict[str, Any]:
    return {"accessToken": result["AccessToken"], "idToken": result["IdToken"], "expiresIn": result["ExpiresIn"]}


def _token_groups(token: str) -> frozenset[str]:
    """Return the `cognito:groups` claim of a token.

    The token comes straight from Cognito over TLS, so this reads the payload with no check of the signature. The API
    Gateway authorizer checks the signature of each token that the page sends later.
    """

    parts = token.split(".")
    if len(parts) != 3:
        return frozenset()
    payload_part = parts[1] + "=" * (-len(parts[1]) % 4)
    try:
        payload = json.loads(base64.urlsafe_b64decode(payload_part))
    except (binascii.Error, ValueError):
        return frozenset()
    groups = payload.get("cognito:groups") if isinstance(payload, dict) else None
    if not isinstance(groups, list):
        return frozenset()
    return frozenset(str(group) for group in groups)


def _revoke(refresh_token: str, settings: AuthSettings) -> None:
    """Revoke a refresh token. A failure is only logged, because the token expires on its own."""

    try:
        _COGNITO_CLIENT.revoke_token(Token=refresh_token, ClientId=settings.client_id)
    except ClientError:
        _LOGGER.exception("Cannot revoke a refresh token")


def _cookie(event: dict[str, Any], name: str) -> str | None:
    """Return the value of one cookie of the request, or None."""

    for cookie in event.get("cookies") or []:
        key, separator, value = cookie.partition("=")
        if separator and key.strip() == name and value:
            return value.strip()
    return None


def _refresh_cookie(refresh_token: str, settings: AuthSettings) -> str:
    return (
        f"{settings.cookie_name}={refresh_token}; Domain={_COOKIE_DOMAIN}; Path={_COOKIE_PATH}; "
        f"Max-Age={_COOKIE_MAX_AGE_SECONDS}; Secure; HttpOnly; SameSite=Strict"
    )


def _expired_cookie(settings: AuthSettings) -> str:
    return (
        f"{settings.cookie_name}=; Domain={_COOKIE_DOMAIN}; Path={_COOKIE_PATH}; Max-Age=0; "
        "Secure; HttpOnly; SameSite=Strict"
    )


def _json_body(event: dict[str, Any]) -> dict[str, Any]:
    """Return the JSON object of the body. Refuse any other content type, so that a form cannot call the route."""

    headers = {str(key).lower(): str(value) for key, value in (event.get("headers") or {}).items()}
    content_type = headers.get("content-type", "").split(";")[0].strip().lower()
    if content_type != "application/json":
        raise _BadRequestError("The body must be JSON")
    raw = event.get("body") or ""
    if event.get("isBase64Encoded") and raw:
        raw = base64.b64decode(raw).decode("utf-8")
    try:
        body = json.loads(raw)
    except json.JSONDecodeError:
        raise _BadRequestError("The body is not valid JSON") from None
    if not isinstance(body, dict):
        raise _BadRequestError("The body must be a JSON object")
    return body


def _required_string(body: dict[str, Any], field: str) -> str:
    value = body.get(field)
    if not isinstance(value, str) or not value:
        raise _BadRequestError(f"{field} must be a string that is not empty")
    return value


def _error_code(exc: ClientError) -> str:
    return str(exc.response.get("Error", {}).get("Code", "UnknownError"))


def _cognito_error(exc: ClientError) -> dict[str, Any]:
    """Return a Cognito error to the page. The page reads `type` to choose its message."""

    code = _error_code(exc)
    message = str(exc.response.get("Error", {}).get("Message", code))
    _LOGGER.info("Cognito refused a sign-in step: %s", code)
    return _error(_ERROR_STATUS.get(code, 400), code, message)


def _no_access() -> dict[str, Any]:
    return _error(403, "NoAccess", "This account has no access to this app.")


def _error(status: int, error_type: str, message: str, cookies: list[str] | None = None) -> dict[str, Any]:
    return _json(status, {"type": error_type, "message": message}, cookies=cookies)


def _json(status: int, body: dict[str, Any], cookies: list[str] | None = None) -> dict[str, Any]:
    response: dict[str, Any] = {"statusCode": status, "headers": dict(_HEADERS), "body": json.dumps(body)}
    if cookies:
        response["cookies"] = cookies
    return response
