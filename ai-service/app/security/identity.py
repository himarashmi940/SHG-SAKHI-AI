from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints


class VerifiedIdentity(BaseModel):
    """Identity and tenant claims confirmed by the main backend."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    user_id: Annotated[str, StringConstraints(min_length=1, max_length=128)]
    role: Literal["leader", "member"]
    shg_id: Annotated[str, StringConstraints(min_length=1, max_length=128)]
