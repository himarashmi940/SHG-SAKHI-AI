
from __future__ import annotations

from dataclasses import dataclass
from ipaddress import ip_address
from typing import Protocol
from urllib.parse import urlparse

import httpx

from app.config import Settings, get_settings


def _is_loopback_url(value: str) -> bool:
    hostname = urlparse(value).hostname
    if hostname == "localhost":
        return True
    if hostname:
        try:
            return ip_address(hostname).is_loopback
        except ValueError:
            return False
    return False


class ProviderNotConfiguredError(RuntimeError):
    """Raised when an LLM call is requested without explicit configuration."""


class ProviderRequestError(RuntimeError):
    """Raised when a configured LLM provider cannot complete a request."""


class ChatProvider(Protocol):
    async def generate(
        self,
        prompt: str,
        schema: dict[str, object] | None = None,
    ) -> str:
        ...


@dataclass(slots=True)
class HuggingFaceProvider:
    settings: Settings

    async def generate(
        self,
        prompt: str,
        schema: dict[str, object] | None = None,
    ) -> str:

        model = self.settings.huggingface_model
        token = self.settings.huggingface_api_token

        missing_remote_token = not token and not _is_loopback_url(
            self.settings.huggingface_base_url
        )
        if not model or missing_remote_token:
            raise ProviderNotConfiguredError(
                "Model configuration is missing."
            )

        request_data = {
            "model": model,
            "messages": [
                {
                    "role": "user",
                    "content": prompt,
                }
            ],
            "stream": False,
        }

        if schema:
            request_data["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": "order_extraction",
                    "schema": schema,
                },
            }

        try:
            async with httpx.AsyncClient(
                timeout=self.settings.huggingface_timeout_seconds,
                follow_redirects=False,
            ) as client:

                headers = {"Authorization": f"Bearer {token}"} if token else {}
                response = await client.post(
                    f"{self.settings.huggingface_base_url}/chat/completions",
                    headers=headers,
                    json=request_data,
                )

                response.raise_for_status()

                content = response.json()["choices"][0]["message"]["content"]

                if not isinstance(content, str):
                    raise ProviderRequestError(
                        "The configured model returned an invalid response."
                    )

                return content

        except (
            httpx.HTTPError,
            KeyError,
            IndexError,
            TypeError,
            ValueError,
        ) as error:

            raise ProviderRequestError(
                "The configured model provider request failed."
            ) from error


def get_chat_provider() -> HuggingFaceProvider:
    return HuggingFaceProvider(settings=get_settings())
