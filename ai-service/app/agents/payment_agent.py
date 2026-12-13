from __future__ import annotations

from typing import Any

from app.graph.state import AgentWorkflowState
from app.schemas.requests import PaymentSettlementInput

_RECEIVABLE_ORDER_STATUSES = {"accepted", "in_production", "quality_check", "ready", "completed"}


def _clarification(*, missing: list[str], questions: list[str]) -> dict[str, Any]:
    return {
        "execution_status": "clarification_required",
        "operation_performed": False,
        "agent_output": {
            "missing_information": missing,
            "clarification_questions": questions,
        },
    }


def _invalid(issues: list[str]) -> dict[str, Any]:
    return {
        "execution_status": "invalid_request",
        "operation_performed": False,
        "agent_output": {"validation_issues": issues},
    }


async def run_payment_settlement_agent(state: AgentWorkflowState) -> dict[str, Any]:
    request = PaymentSettlementInput.model_validate(state["payload"])
    context = state.get("backend_context") or {}

    if request.workflow == "customer_receivable":
        order = context.get("order")
        if not order:
            return _clarification(
                missing=["accepted order"],
                questions=["Select an existing accepted order before recording its actual invoice amount."],
            )
        if order.get("status") not in _RECEIVABLE_ORDER_STATUSES:
            return _invalid(["A customer receivable can only be recorded for an accepted, non-cancelled order."])
        return {
            "execution_status": "customer_receivable_ready",
            "operation_performed": False,
            "agent_output": {
                "receivable": {
                    "order_id": request.order_id,
                    "invoice_reference": request.invoice_reference,
                    "amount_due_minor": request.amount_due_minor,
                    "currency": request.currency,
                },
            },
        }

    members = context.get("members", [])
    if not any(member.get("id", "").lower() == (request.member_id or "").lower() for member in members):
        return _invalid(["Select an active member in the authenticated SHG."])

    task_by_id = {
        task.get("id", "").lower(): task
        for task in context.get("tasks", [])
    }
    selected_tasks = []
    task_categories = [
        *((task_id, False) for task_id in request.completed_task_ids),
        *((task_id, True) for task_id in request.rework_task_ids),
    ]
    for task_id, expected_rework in task_categories:
        task = task_by_id.get(task_id.lower())
        if not task or (task.get("assigned_to") or {}).get("id", "").lower() != (request.member_id or "").lower():
            return _invalid(["Selected tasks must belong to this member in the authenticated SHG."])
        if task.get("status") != "completed" or task.get("progress") != 100:
            return _clarification(
                missing=["completed work"],
                questions=["Only completed tasks can support a member settlement proposal."],
            )
        is_rework = bool(task.get("quality_rework_proposal_id"))
        if is_rework != expected_rework:
            return _invalid(["Separate ordinary completed tasks from corrective rework tasks."])
        selected_tasks.append((task, expected_rework))

    inspection_by_task: dict[str, list[dict[str, Any]]] = {}
    for inspection in context.get("inspections", []):
        if inspection.get("state") != "approved" or inspection.get("accepted_quantity", 0) <= 0:
            continue
        task_id = (inspection.get("work_task_id") or "").lower()
        if task_id:
            inspection_by_task.setdefault(task_id, []).append(inspection)

    for task, _is_rework in selected_tasks:
        evidence = inspection_by_task.get(task["id"].lower(), [])
        if not evidence:
            return _clarification(
                missing=["approved task-level quality evidence"],
                questions=[
                    "Record and approve an inspection linked to each selected task with accepted quantity. "
                    "The agent does not calculate the leader-entered proposed amount."
                ],
            )

    return {
        "execution_status": "proposal_ready",
        "operation_performed": False,
        "agent_output": {
            "proposal": {
                "member_id": request.member_id,
                "proposed_amount_minor": request.proposed_amount_minor,
                "currency": request.currency,
                "basis_description": request.basis_description,
                "completed_task_ids": request.completed_task_ids,
                "rework_task_ids": request.rework_task_ids,
                "rework_treatment": request.rework_treatment,
            },
        },
    }
