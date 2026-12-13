from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from app.graph.state import AgentWorkflowState
from app.schemas.requests import AgentKind, QualityMonitoringInput

_INSPECTABLE_STATUSES = {"in_production", "quality_check"}


def _result(*, status: str, output: dict[str, Any]) -> dict[str, Any]:
    return {
        "selected_agent": AgentKind.QUALITY_MONITORING,
        "execution_status": status,
        "operation_performed": False,
        "agent_output": output,
    }


def _clarifications(payload: QualityMonitoringInput) -> list[str]:
    missing: list[str] = []
    if not payload.order_id:
        missing.append("existing order")
    if not payload.inspection_reference:
        missing.append("inspection reference")
    if payload.inspected_quantity is None:
        missing.append("inspected quantity")
    if payload.accepted_quantity is None:
        missing.append("accepted quantity")
    if payload.rejected_quantity is None:
        missing.append("rejected quantity")
    if payload.rejected_quantity and not payload.defects:
        missing.append("at least one defect category and quantity")
    for index, defect in enumerate(payload.defects, start=1):
        if not defect.category:
            missing.append(f"defect {index} category")
        if defect.quantity is None:
            missing.append(f"defect {index} quantity")
    return missing


async def run_quality_monitoring_agent(state: AgentWorkflowState) -> dict[str, Any]:
    if state["agent"] != AgentKind.QUALITY_MONITORING:
        raise ValueError("Quality monitoring agent node does not match the selected workflow route.")

    try:
        payload = QualityMonitoringInput.model_validate(state["payload"])
    except ValidationError:
        return _result(
            status="invalid_request",
            output={"validation_issues": ["Inspection fields must use supported categories and non-negative whole-number quantities."]},
        )

    missing = _clarifications(payload)
    if missing:
        return _result(
            status="clarification_required",
            output={
                "missing_information": missing,
                "clarification_questions": [f"Please provide {field}." for field in missing],
            },
        )

    context = state.get("backend_context")
    if not context:
        return _result(
            status="clarification_required",
            output={
                "missing_information": ["verified order and allocated work task information"],
                "clarification_questions": ["Select an order that belongs to your SHG and has allocated work tasks."],
            },
        )

    order = context.get("order") or {}
    tasks = context.get("tasks") or []
    if order.get("status") not in _INSPECTABLE_STATUSES:
        return _result(
            status="invalid_request",
            output={"validation_issues": ["The order must be in production or quality check before it can be inspected."]},
        )
    if not tasks:
        return _result(
            status="clarification_required",
            output={
                "missing_information": ["allocated work tasks for this order"],
                "clarification_questions": ["Allocate production work to this order before recording an inspection."],
            },
        )
    if payload.work_task_id:
        task = next((item for item in tasks if item.get("id") == payload.work_task_id), None)
        if task is None:
            return _result(
                status="invalid_request",
                output={"validation_issues": ["The selected work task is not allocated to this order."]},
            )
        if payload.inspected_quantity is not None and payload.inspected_quantity > task.get("quantity", 0):
            return _result(
                status="invalid_request",
                output={"validation_issues": ["Inspected quantity cannot exceed the selected work task quantity."]},
            )

    inspected = payload.inspected_quantity
    accepted = payload.accepted_quantity
    rejected = payload.rejected_quantity
    if inspected is None or inspected < 1:
        return _result(
            status="invalid_request",
            output={"validation_issues": ["Inspected quantity must be greater than zero."]},
        )
    if accepted is None or rejected is None or accepted + rejected != inspected:
        return _result(
            status="invalid_request",
            output={"validation_issues": ["Accepted and rejected quantities must add up to the inspected quantity."]},
        )
    if inspected > order.get("quantity", 0):
        return _result(
            status="invalid_request",
            output={"validation_issues": ["Inspected quantity cannot exceed the actual order quantity."]},
        )

    categories = [defect.category for defect in payload.defects]
    if len(set(categories)) != len(categories):
        return _result(
            status="invalid_request",
            output={"validation_issues": ["Each defect category can be recorded only once per inspection."]},
        )
    if any(
        defect.category is None
        or defect.quantity is None
        or defect.quantity < 1
        or defect.quantity > rejected
        for defect in payload.defects
    ):
        return _result(
            status="invalid_request",
            output={"validation_issues": ["Defect quantities must be positive and cannot exceed rejected quantity."]},
        )
    if rejected == 0 and payload.defects:
        return _result(
            status="invalid_request",
            output={"validation_issues": ["Defects cannot be recorded when no products were rejected."]},
        )

    inspection = {
        "orderId": payload.order_id,
        "workTaskId": payload.work_task_id,
        "previousInspectionId": payload.previous_inspection_id,
        "inspectionReference": payload.inspection_reference,
        "inspectedQuantity": inspected,
        "acceptedQuantity": accepted,
        "rejectedQuantity": rejected,
        "defects": [
            {"category": defect.category, "quantity": defect.quantity}
            for defect in payload.defects
        ],
        "notes": payload.notes or "",
    }
    return _result(status="proposal_ready", output={"inspection": inspection})
