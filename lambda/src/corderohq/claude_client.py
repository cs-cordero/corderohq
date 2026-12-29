"""Claude API client for HSA eligibility determination."""

import base64
import json
import logging
from dataclasses import dataclass
from typing import Literal, cast, get_args

import anthropic
from anthropic.types import (
    Base64ImageSourceParam,
    Base64PDFSourceParam,
    DocumentBlockParam,
    ImageBlockParam,
    TextBlock,
    TextBlockParam,
)

from corderohq.claude_models import Capability, latest_haiku
from corderohq.hsa.fields import UNKNOWN_PATIENT, Category
from corderohq.hsa.images import prepare_image_for_claude
from corderohq.hsa.limits import ReceiptLimitError

logger = logging.getLogger(__name__)

# A receipt comes as an image or as a PDF, so the model must accept both.
_RECEIPT_NEEDS = frozenset({Capability.IMAGE_INPUT, Capability.PDF_INPUT})

# The default of the SDK is 10 minutes, and the receipt Lambda stops after 5.
_CLAUDE_TIMEOUT_SECONDS = 60.0
_CLAUDE_RETRIES = 1

_SYSTEM_PROMPT_TEMPLATE = """\
You are an HSA (Health Savings Account) eligibility expert. Analyze the provided receipt \
or statement and determine which expenses are HSA-eligible.

A document may contain multiple transactions. Extract EACH out-of-pocket transaction as a \
separate line item. The "amount" field must ONLY reflect what the patient personally owes — \
the patient responsibility, copay, coinsurance, or deductible amount. \
NEVER include amounts paid by insurance, plan discounts, adjustments, writedowns, \
contractual allowances, or "amount billed" / "plan paid" figures. \
If a line item shows $0.00 patient responsibility, skip it entirely.

Respond with a JSON array of objects. Each object must contain exactly these fields:
- "is_eligible": boolean
- "description": string describing the item or service
- "short_description": one or two words for a filename, e.g. "Medical", "Dental", "Vision", \
"Pharmacy", or a drug name like "Tylenol". Use underscores between words.
- "category": one of {categories}
- "amount": number or null if not visible
- "provider": string (provider or business name) or null if not visible
- "service_date": string in YYYY-MM-DD format for when the medical service was performed, \
or null if not determinable
- "payment_date": string in YYYY-MM-DD format for when the payment was made, \
or null if not determinable
- "patient": one of {patients}, or "{unknown}" if the patient cannot be determined
- "reasoning": string explaining your determination

If the document contains only one transaction, still return a JSON array with one element.

If the page or document is empty, blank, or contains no transaction information, return an empty JSON array: []

You MUST always respond with a valid JSON array. Respond ONLY with the JSON array, no other text."""


def _system_prompt(patients: tuple[str, ...]) -> str:
    """Build the system prompt. The patient names come from SSM, so they stay out of the repo."""
    named = [p for p in patients if p != UNKNOWN_PATIENT]
    return _SYSTEM_PROMPT_TEMPLATE.format(
        categories=", ".join(f'"{c.value}"' for c in Category),
        patients=", ".join(f'"{p}"' for p in named),
        unknown=UNKNOWN_PATIENT,
    )


ImageMediaType = Literal["image/jpeg", "image/png", "image/gif", "image/webp"]
IMAGE_CONTENT_TYPES: frozenset[str] = frozenset(get_args(ImageMediaType))


@dataclass
class EligibilityResult:
    is_eligible: bool
    description: str
    short_description: str
    category: str
    amount: float | None
    provider: str | None
    service_date: str | None
    payment_date: str | None
    patient: str | None
    reasoning: str


def _parse_json_response(text: str) -> list[dict[str, object]]:
    """Parse the JSON response from Claude. It accepts an array, and objects on separate lines."""
    if not text.strip():
        raise ValueError("Claude returned an empty response — no JSON to parse")

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        # Claude sometimes returns newline-delimited JSON objects instead of an array
        items: list[dict[str, object]] = []
        decoder = json.JSONDecoder()
        pos = 0
        while pos < len(text):
            text = text[pos:].lstrip()
            if not text:
                break
            obj, end = decoder.raw_decode(text)
            items.append(obj)
            pos = end
        if not items:
            logger.error("Failed to parse Claude response as JSON: %s", text)
            raise
        return items

    if isinstance(parsed, dict):
        return [parsed]
    return parsed


def check_hsa_eligibility(
    api_key: str, attachment_data: bytes, content_type: str, patients: tuple[str, ...]
) -> list[EligibilityResult]:
    """Send a receipt to Claude and determine HSA eligibility.

    Returns a list of results — one per transaction found in the document.
    Supports both images and PDFs. `patients` is the patient list from `parse_patients`.
    """
    client = anthropic.Anthropic(api_key=api_key, timeout=_CLAUDE_TIMEOUT_SECONDS, max_retries=_CLAUDE_RETRIES)

    if content_type in IMAGE_CONTENT_TYPES:
        attachment_data, content_type = prepare_image_for_claude(attachment_data, content_type)

    data_b64 = base64.standard_b64encode(attachment_data).decode("ascii")

    content_block: ImageBlockParam | DocumentBlockParam
    if content_type in IMAGE_CONTENT_TYPES:
        content_block = ImageBlockParam(
            type="image",
            source=Base64ImageSourceParam(
                type="base64",
                media_type=cast(ImageMediaType, content_type),
                data=data_b64,
            ),
        )
    else:
        content_block = DocumentBlockParam(
            type="document",
            source=Base64PDFSourceParam(type="base64", media_type="application/pdf", data=data_b64),
        )

    prompt = TextBlockParam(
        type="text",
        text="Please analyze this receipt or statement for HSA eligibility."
        " Extract each out-of-pocket transaction separately.",
    )

    logger.info("Calling Claude API: content_type=%s, data_size=%d bytes", content_type, len(attachment_data))

    # The token limit also holds the thinking of the model, so it is much larger than the answer.
    response = client.messages.create(
        model=latest_haiku(client, _RECEIPT_NEEDS),
        max_tokens=16000,
        system=_system_prompt(patients),
        messages=[{"role": "user", "content": [content_block, prompt]}],
    )

    logger.info(
        "Claude API returned: model=%s, stop_reason=%s, content_blocks=%d",
        response.model,
        response.stop_reason,
        len(response.content),
    )

    if response.stop_reason == "refusal":
        raise ValueError("Claude refused to analyze the document")

    response_text = ""
    for block in response.content:
        if isinstance(block, TextBlock):
            response_text = block.text
            break

    logger.info("Claude response: %s", response_text)

    if not response_text.strip():
        logger.error("Claude returned empty response. Stop reason: %s", response.stop_reason)
        raise ValueError("Claude returned an empty response")

    if response.stop_reason == "max_tokens":
        logger.error("Claude response truncated (max_tokens reached)")
        raise ReceiptLimitError(
            "Claude response was truncated — the document may contain too many transactions. "
            "Claude Haiku is unreliable when extracting this many transactions from a single "
            "receipt and cannot be trusted. Manual entry for this receipt is required."
        )

    # Strip markdown code fences if present
    stripped = response_text.strip()
    if stripped.startswith("```"):
        lines = stripped.split("\n")
        # Remove first line (```json) and last line (```)
        lines = [line for line in lines[1:] if line.strip() != "```"]
        stripped = "\n".join(lines)

    items: list[dict[str, object]] = _parse_json_response(stripped)

    results: list[EligibilityResult] = []
    for item in items:
        amount = item.get("amount")
        provider = item.get("provider")
        service_date = item.get("service_date")
        payment_date = item.get("payment_date")
        patient = item.get("patient")
        is_eligible = item["is_eligible"]
        reasoning = str(item["reasoning"])

        if amount is None or provider is None or (service_date is None and payment_date is None):
            is_eligible = False
            reasoning += " Additionally, required fields (amount, provider, or date) could not be determined."

        results.append(
            EligibilityResult(
                is_eligible=bool(is_eligible),
                description=str(item["description"]),
                short_description=str(item["short_description"]),
                category=str(item.get("category", "Other")),
                amount=float(amount) if isinstance(amount, int | float | str) else None,
                provider=str(provider) if provider is not None else None,
                service_date=str(service_date) if service_date is not None else None,
                payment_date=str(payment_date) if payment_date is not None else None,
                patient=str(patient) if patient is not None else None,
                reasoning=reasoning,
            )
        )

    return results
