"""Groq-based re-verification for the Lancer AI "Deep Verify" check.

Gemini stays the engine for the original Auto-Fill scan
(receipt_gemini_extractor.py) — this module does NOT touch that flow.
Deep Verify re-reads the SAME attached file through a second, independent
vision model (Groq) right before Save, so Lancer AI's mismatch check isn't
just comparing the form against a cached result from the model that
already filled it in — it gets an independent second read of the document.

Reuses the Gemini extractor's prompt text and plain-text parser so both
engines return the exact same JSON shape and the frontend's comparison
logic (billMatch.js) needs no changes to consume either one.

Known limitation (verified against a real invoice, not assumed): the
Groq vision model (qwen/qwen3.8-27b, the only vision-capable model on
this account) extracted every quantity/rate/amount/total correctly,
including a handwritten note — but misread a GSTIN and fabricated a
transporter name not present on the document. Treat its output as a
second opinion worth surfacing to the operator, not as ground truth.

On the HTTP client: direct calls via `requests` to api.groq.com measured
a real, intermittent connection failure (SSLEOFError) on large-image
POSTs — not correlated with payload size in testing, so most likely a
Cloudflare-edge / TLS-handshake-level flake, not a code bug. This module
now uses the official `groq` SDK (httpx transport) instead of raw
`requests`, which has its own connection handling and bounded retry/
backoff built in — expected to be more reliable, but NOT yet confirmed
on Render's Linux environment. VERIFY THE ACTUAL FAILURE RATE THERE.

Retry safety: a dropped connection can happen AFTER Groq has already
processed the request — retrying blindly risks a second billed
inference for one receipt. The SDK's own retries only fire for errors
it can determine are safe to retry (timeouts, connection errors before
a response, 408/409/429/5xx) — no extra retry loop is layered on top
here to avoid stacking retries past what's safe to assume idempotent.
"""

from __future__ import annotations

import base64
import logging
import os
from typing import Any, Dict

import httpx
from groq import Groq

from .receipt_gemini_extractor import (
    EXTRACTION_PROMPT,
    HEADER_FIELDS,
    _guess_mime,
    _is_usable,
    _missing_required,
    _parse_plain_text_response,
)

logger = logging.getLogger(__name__)

GROQ_MODEL = 'qwen/qwen3.8-27b'  # only vision-capable model on this Groq account


def _empty_result(status: str, warning: str) -> Dict[str, Any]:
    return {
        **{f: '' for f in HEADER_FIELDS},
        'items': [],
        'extraction_status': status,
        'missing_fields': [],
        'model_used': GROQ_MODEL,
        'warnings': [warning],
    }


def extract_receipt_groq(file_bytes: bytes, filename: str) -> Dict[str, Any]:
    """Deep Verify entry point. Same return contract as extract_receipt()
    in receipt_gemini_extractor.py — a drop-in second opinion."""
    api_key = os.environ.get('GROQ_API_KEY', '').strip()
    if not api_key:
        return _empty_result('failed', 'GROQ_API_KEY not configured in backend/.env')

    mime = _guess_mime(filename)
    b64 = base64.b64encode(file_bytes).decode()

    client = Groq(
        api_key=api_key,
        max_retries=1,  # at most 2 attempts total per invoice — bounded wait, no retry pile-up
        timeout=httpx.Timeout(connect=15.0, read=60.0, write=30.0, pool=15.0),
    )
    try:
        response = client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[{
                'role': 'user',
                'content': [
                    {'type': 'text', 'text': EXTRACTION_PROMPT},
                    {'type': 'image_url', 'image_url': {'url': f'data:{mime};base64,{b64}'}},
                ],
            }],
            temperature=0,
            max_tokens=2000,
        )
        text = response.choices[0].message.content
    except Exception as exc:  # noqa: BLE001
        logger.error('Groq deep-verify call failed', exc_info=exc)
        return _empty_result('failed', f'Groq request failed: {exc}')

    parsed = _parse_plain_text_response(text)
    status = 'success' if _is_usable(parsed) else 'failed'
    missing = _missing_required(parsed)
    if status == 'success' and missing:
        status = 'partial'
    return {
        **parsed,
        'extraction_status': status,
        'missing_fields': missing,
        'model_used': GROQ_MODEL,
        'warnings': [],
        'raw_response': text,
    }
