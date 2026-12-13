from __future__ import annotations

from typing import Iterable

from app.graph.state import AgentWorkflowState
from app.schemas.requests import AgentKind, WorkAllocationInput
from app.schemas.responses import (
    BackendMemberResponse,
    BackendOrderResponse,
    BackendWorkTaskResponse,
)


def allocate_order_quantity(
    *,
    order: BackendOrderResponse,
    members: Iterable[BackendMemberResponse],
    existing_tasks: Iterable[BackendWorkTaskResponse],
) -> tuple[list[tuple[BackendMemberResponse, int]], int, list[str]]:
    member_list = sorted(members, key=lambda member: (member.name.casefold(), member.id.lower()))
    if not member_list:
        return [], order.quantity, ["Add at least one active SHG member before preparing work allocation."]

    existing_for_order = [
        task for task in existing_tasks
        if task.order_id is not None and task.order_id.lower() == order.id.lower()
    ]
    already_allocated = sum(task.quantity for task in existing_for_order)
    remaining = order.quantity - already_allocated
    if remaining <= 0:
        return [], 0, ["The order quantity is already allocated to existing work tasks."]

    base_quantity, remainder = divmod(remaining, len(member_list))
    assignments: list[tuple[BackendMemberResponse, int]] = []
    for index, member in enumerate(member_list):
        quantity = base_quantity + (1 if index < remainder else 0)
        if quantity > 0:
            assignments.append((member, quantity))
    unallocated = remaining - sum(quantity for _, quantity in assignments)
    return assignments, unallocated, []


def _state_result(status: str, output: dict) -> dict:
    return {
        "selected_agent": AgentKind.WORK_ALLOCATION,
        "execution_status": status,
        "operation_performed": False,
        "agent_output": output,
    }


async def run_work_allocation_agent(state: AgentWorkflowState) -> dict:
    if state["agent"] != AgentKind.WORK_ALLOCATION:
        raise ValueError("Work allocation agent node does not match the selected workflow route.")

    payload = WorkAllocationInput.model_validate(state["payload"])
    if payload.order_id is None:
        return _state_result(
            "clarification_required",
            {
                "missing_information": ["order_id"],
                "validation_issues": [],
                "clarification_questions": ["Which order should receive the work allocation?"],
            },
        )
    if len(payload.order_id) != 24:
        return _state_result(
            "invalid_request",
            {"validation_issues": ["Order ID must be a 24-character MongoDB ObjectId."]},
        )
    return _state_result(
        "proposal_ready",
        {
            "order_id": payload.order_id,
            "title": payload.title or "Work allocation",
            "stage": payload.stage or "",
        },
    )
