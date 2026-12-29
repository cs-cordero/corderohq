import json

import boto3
from botocore.config import Config

from corderohq.aws.s3 import (
    fetch_rendered_pdf,
    generate_presigned_render_urls,
    store_render_input,
)

# The render Lambda stops after 60 seconds, so this client waits a little longer. A second try after a timeout would
# use the time that the receipt Lambda needs for its other steps.
_LAMBDA_CLIENT = boto3.client("lambda", config=Config(read_timeout=70, retries={"total_max_attempts": 1}))


class RenderError(RuntimeError):
    """The render Lambda did not make a PDF."""


def render_html_to_pdf(function_name: str, bucket: str, render_id: str, html: str) -> bytes:
    """Return the PDF that the render Lambda makes from an HTML document.

    The HTML and the PDF go through render/ in S3, because a direct Lambda call has a limit of 6 MB. A lifecycle
    rule deletes them.
    """

    store_render_input(bucket, render_id, html)
    response = _LAMBDA_CLIENT.invoke(
        FunctionName=function_name,
        InvocationType="RequestResponse",
        Payload=json.dumps(generate_presigned_render_urls(bucket, render_id)).encode("utf-8"),
    )
    if response.get("FunctionError"):
        detail = response["Payload"].read().decode("utf-8", errors="replace")
        raise RenderError(f"The render Lambda failed: {detail}")
    return fetch_rendered_pdf(bucket, render_id)
