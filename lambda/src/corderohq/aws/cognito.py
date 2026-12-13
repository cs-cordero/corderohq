import logging

import boto3
from botocore.exceptions import ClientError

_LOGGER = logging.getLogger(__name__)
_COGNITO_CLIENT = boto3.client("cognito-idp")
_DISPLAY_NAME_CACHE: dict[tuple[str, str], str] = {}


def get_user_display_name(user_pool_id: str, username: str, fallback: str) -> str:
    """Return the name of a user for display: the `given_name` attribute, else `email`, else the username.

    The value stays in memory between calls to the Lambda. If Cognito returns an error, log it and return `fallback`,
    so that the caller can continue without the name.
    """

    key = (user_pool_id, username)
    if key in _DISPLAY_NAME_CACHE:
        return _DISPLAY_NAME_CACHE[key]
    try:
        response = _COGNITO_CLIENT.admin_get_user(UserPoolId=user_pool_id, Username=username)
    except ClientError:
        _LOGGER.exception("Cannot read the Cognito user %s", username)
        return fallback

    attributes = {attribute["Name"]: attribute.get("Value", "") for attribute in response.get("UserAttributes", [])}
    name = attributes.get("given_name") or attributes.get("email") or username
    _DISPLAY_NAME_CACHE[key] = name
    return name
