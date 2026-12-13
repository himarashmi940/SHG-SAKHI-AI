from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from ipaddress import ip_address
import math
from pathlib import Path
import re
from urllib.parse import urlparse

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[1] / ".env")


@dataclass(frozen=True, slots=True)
class Settings:
    service_name: str
    frontend_origin: str
    backend_api_base_url: str
    backend_session_cookie_name: str
    backend_timeout_seconds: float
    huggingface_model: str | None
    huggingface_api_token: str | None
    huggingface_base_url: str
    huggingface_timeout_seconds: float


def _validated_base_url(value: str, name: str) -> str:
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"{name} must be an absolute HTTP(S) URL.")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError(f"{name} must not contain credentials, query parameters, or fragments.")
    is_loopback = parsed.hostname in {"localhost"}
    if parsed.hostname:
        try:
            is_loopback = is_loopback or ip_address(parsed.hostname).is_loopback
        except ValueError:
            pass
    if parsed.scheme != "https" and not (parsed.scheme == "http" and is_loopback):
        raise ValueError(f"{name} must use HTTPS except for a loopback development URL.")
    return value.rstrip("/")


def _validated_origin(value: str, name: str) -> str:
    validated = _validated_base_url(value, name)
    parsed = urlparse(value)
    if parsed.path not in {"", "/"}:
        raise ValueError(f"{name} must not contain a path.")
    return validated


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    import os

    backend_timeout = float(os.getenv("BACKEND_TIMEOUT_SECONDS", "3"))
    llm_timeout = float(os.getenv("HUGGINGFACE_TIMEOUT_SECONDS", "30"))
    if not math.isfinite(backend_timeout) or not math.isfinite(llm_timeout) or backend_timeout <= 0 or llm_timeout <= 0:
        raise ValueError("Service timeouts must be positive.")

    cookie_name = os.getenv("BACKEND_SESSION_COOKIE_NAME", "shg_session")
    if not re.fullmatch(r"[A-Za-z0-9_-]+", cookie_name):
        raise ValueError("BACKEND_SESSION_COOKIE_NAME is invalid.")

    return Settings(
        service_name=os.getenv("SERVICE_NAME", "shg-sakhi-ai-service"),
        frontend_origin=_validated_origin(
            os.getenv("FRONTEND_ORIGIN", "http://localhost:5173"),
            "FRONTEND_ORIGIN",
        ),
        backend_api_base_url=_validated_base_url(
            os.getenv("BACKEND_API_BASE_URL", "http://localhost:4000"),
            "BACKEND_API_BASE_URL",
        ),
        backend_session_cookie_name=cookie_name,
        backend_timeout_seconds=backend_timeout,
        huggingface_model=os.getenv("HUGGINGFACE_MODEL") or None,
        huggingface_api_token=os.getenv("HUGGINGFACE_API_TOKEN") or None,
        huggingface_base_url=_validated_base_url(
            os.getenv("HUGGINGFACE_BASE_URL", "https://router.huggingface.co/v1"),
            "HUGGINGFACE_BASE_URL",
        ),
        huggingface_timeout_seconds=llm_timeout,
    )
