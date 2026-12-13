from __future__ import annotations

from typing import Any, Literal, TypedDict
from uuid import UUID

from app.schemas.requests import AgentKind
from app.security.identity import VerifiedIdentity


class AgentWorkflowState(TypedDict, total=False):
    trace_id: UUID
    agent: AgentKind
    payload: dict[str, Any]
    backend_context: dict[str, Any] | None
    identity: VerifiedIdentity
    selected_agent: AgentKind
    execution_status: Literal[
        "routed",
        "not_implemented",
        "clarification_required",
        "invalid_request",
        "proposal_ready",
        "model_not_configured",
        "model_error",
        "invalid_model_output",
        "customer_receivable_ready",
    ]
    operation_performed: bool | None
    agent_output: dict[str, Any] | None
