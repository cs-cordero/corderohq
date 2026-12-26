"""Tests for the call to the render Lambda."""

import io
import json
from unittest.mock import MagicMock, patch

import pytest

from corderohq.aws.email_renderer import RenderError, render_html_to_pdf


@patch("corderohq.aws.s3._S3_CLIENT")
@patch("corderohq.aws.email_renderer._LAMBDA_CLIENT")
def test_returns_the_pdf(mock_lambda: MagicMock, mock_s3: MagicMock) -> None:
    mock_lambda.invoke.return_value = {"Payload": io.BytesIO(b"{}")}
    mock_s3.generate_presigned_url.side_effect = ["https://read", "https://write"]
    mock_s3.get_object.return_value = {"Body": io.BytesIO(b"pdf")}

    assert render_html_to_pdf("renderer", "bucket", "msg-1", "<p>caf\u00e9</p>") == b"pdf"

    assert mock_s3.put_object.call_args[1]["Key"] == "render/msg-1.html"
    assert mock_s3.put_object.call_args[1]["Body"] == "<p>caf\u00e9</p>".encode()
    assert json.loads(mock_lambda.invoke.call_args[1]["Payload"]) == {
        "html_url": "https://read",
        "pdf_url": "https://write",
    }
    mock_s3.get_object.assert_called_once_with(Bucket="bucket", Key="render/msg-1.pdf")


@patch("corderohq.aws.s3._S3_CLIENT")
@patch("corderohq.aws.email_renderer._LAMBDA_CLIENT")
def test_a_function_error_raises(mock_lambda: MagicMock, mock_s3: MagicMock) -> None:
    mock_s3.generate_presigned_url.return_value = "https://url"
    mock_lambda.invoke.return_value = {"FunctionError": "Unhandled", "Payload": io.BytesIO(b"Task timed out")}

    with pytest.raises(RenderError, match="Task timed out"):
        render_html_to_pdf("renderer", "bucket", "msg-1", "<p>Hi</p>")
    mock_s3.get_object.assert_not_called()
