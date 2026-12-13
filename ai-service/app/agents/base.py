from __future__ import annotations

from typing import Any

from app.graph.state import AgentWorkflowState
from app.schemas.requests import AgentKind


def not_implemented_result(
    state: AgentWorkflowState,
    agent: AgentKind,
) -> dict[str, Any]:
    """Return a traceable non-result until the agent has real authorized tools."""
    if state["agent"] != agent:
        raise ValueError("Agent node does not match the selected workflow route.")
    return {
        "selected_agent": agent,
        "execution_status": "not_implemented",
        "operation_performed": False,
        "agent_output": None,
    }
