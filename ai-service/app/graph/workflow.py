from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

from langgraph.graph import END, START, StateGraph

from app.agents.cost_pricing_agent import run_cost_pricing_agent
from app.agents.order_agent import run_order_management_agent
from app.agents.payment_agent import run_payment_settlement_agent
from app.agents.quality_agent import run_quality_monitoring_agent
from app.agents.work_allocation_agent import run_work_allocation_agent
from app.graph.state import AgentWorkflowState
from app.schemas.requests import AgentKind
from app.security.identity import VerifiedIdentity

AgentNode = Callable[[AgentWorkflowState], Awaitable[dict[str, Any]]]

_agent_nodes: dict[AgentKind, tuple[str, AgentNode]] = {
    AgentKind.ORDER_MANAGEMENT: ("order_management", run_order_management_agent),
    AgentKind.WORK_ALLOCATION: ("work_allocation", run_work_allocation_agent),
    AgentKind.COST_PRICING: ("cost_pricing", run_cost_pricing_agent),
    AgentKind.QUALITY_MONITORING: ("quality_monitoring", run_quality_monitoring_agent),
    AgentKind.PAYMENT_SETTLEMENT: ("payment_settlement", run_payment_settlement_agent),
}


def select_agent(state: AgentWorkflowState) -> str:
    """Select exactly one specialist node; unknown routing values fail closed."""
    try:
        return _agent_nodes[state["agent"]][0]
    except KeyError as error:
        raise ValueError("Unsupported agent route.") from error


def build_workflow():
    graph = StateGraph(AgentWorkflowState)
    for node_name, node in _agent_nodes.values():
        graph.add_node(node_name, node)
        graph.add_edge(node_name, END)

    graph.add_conditional_edges(START, select_agent, {
        node_name: node_name for node_name, _ in _agent_nodes.values()
    })
    return graph.compile()


agent_workflow = build_workflow()


async def run_agent_workflow(
    *,
    agent: AgentKind,
    payload: dict,
    identity: VerifiedIdentity,
    trace_id: UUID,
    backend_context: dict[str, Any] | None = None,
) -> AgentWorkflowState:
    initial_state: AgentWorkflowState = {
        "agent": agent,
        "payload": payload,
        "backend_context": backend_context,
        "identity": identity,
        "trace_id": trace_id,
        "execution_status": "routed",
        "operation_performed": False,
        "agent_output": None,
    }
    return await agent_workflow.ainvoke(initial_state)
