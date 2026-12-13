from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

import httpx

from app.config import Settings, get_settings


class ProviderNotConfiguredError(RuntimeError):
    """Raised when an LLM call is requested without explicit configuration."""


class ProviderRequestError(RuntimeError):
    """Raised when a configured LLM provider cannot complete a request."""


class ChatProvider(Protocol):
    async def generate(self, prompt: str) -> str: ...


@dataclass(slots=True)
class HuggingFaceProvider:
    settings: Settings

    async def generate(self, prompt: str) -> str:
        model = self.settings.huggingface_model
        token = self.settings.huggingface_api_token
        if not model or not token:
            raise ProviderNotConfiguredError(
                "Set HUGGINGFACE_MODEL and HUGGINGFACE_API_TOKEN before requesting model generation."
            )

        try:
            async with httpx.AsyncClient(
                timeout=self.settings.huggingface_timeout_seconds,
                follow_redirects=False,
            ) as client:
                response = await client.post(
                    f"{self.settings.huggingface_base_url}/chat/completions",
                    headers={"Authorization": f"Bearer {token}"},
                    json={
                        "model": model,
                        "messages": [{"role": "user", "content": prompt}],
                    },
                )
                response.raise_for_status()
                content = response.json()["choices"][0]["message"]["content"]
                if not isinstance(content, str):
                    raise ProviderRequestError("The configured model returned an invalid response.")
                return content
        except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as error:
            raise ProviderRequestError(
                "The configured model provider request failed."
            ) from error


def get_chat_provider() -> HuggingFaceProvider:
    return HuggingFaceProvider(settings=get_settings())
