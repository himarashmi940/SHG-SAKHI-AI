from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from pydantic import ValidationError

from app.graph.state import AgentWorkflowState
from app.schemas.requests import AgentKind, CostPricingInput

_WHOLE_MINOR_UNIT = Decimal("1")
_PERCENT = Decimal("100")
_PERCENT_QUANTUM = Decimal("0.01")
_MAX_SAFE_INTEGER = 9_007_199_254_740_991
_FORMULAS = [
    "Material cost = sum of each material quantity multiplied by its unit cost; each line is rounded half-up to the nearest paise.",
    "Labour cost = sum of each labour hour multiplied by its hourly rate; each line is rounded half-up to the nearest paise.",
    "Total production cost = material cost + labour cost + overhead cost.",
    "Cost per unit = total production cost divided by the linked order quantity; displayed to the nearest paise.",
    "Suggested selling price per unit = unrounded cost per unit multiplied by (1 + desired percentage / 100), rounded half-up to the nearest paise.",
    "Expected revenue = rounded suggested selling price per unit multiplied by order quantity.",
    "Expected profit = expected revenue - total production cost.",
    "Calculated profit margin = expected profit / expected revenue * 100; it is not defined when expected revenue is zero.",
]


def _rounded_minor(value: Decimal) -> int:
    rounded = int(value.quantize(_WHOLE_MINOR_UNIT, rounding=ROUND_HALF_UP))
    if rounded < 0 or rounded > _MAX_SAFE_INTEGER:
        raise ValueError("A calculated amount exceeds the safe integer range.")
    return rounded


def _safe_minor(value: int) -> int:
    if value < 0 or value > _MAX_SAFE_INTEGER:
        raise ValueError("A calculated amount exceeds the safe integer range.")
    return value


def _decimal_text(value: Decimal) -> str:
    return format(value, "f")


def calculate_costing(payload: CostPricingInput) -> dict[str, Any]:
    """Calculate rupee amounts in exact paise; all returned money is integer minor units."""
    if payload.quantity is None or payload.quantity <= 0:
        raise ValueError("A positive order quantity is required.")

    materials = []
    material_cost_minor = 0
    for item in payload.materials:
        if item.item is None or item.unit is None or item.quantity is None or item.unit_cost_minor is None:
            raise ValueError("Every material line must include a name, unit, quantity, and unit cost.")
        line_cost_minor = _rounded_minor(item.quantity * item.unit_cost_minor)
        material_cost_minor += line_cost_minor
        materials.append({
            "item": item.item,
            "unit": item.unit,
            "quantity": _decimal_text(item.quantity),
            "unit_cost_minor": item.unit_cost_minor,
            "line_cost_minor": line_cost_minor,
        })

    labour = []
    labour_cost_minor = 0
    for item in payload.labour:
        if item.description is None or item.hours is None or item.hourly_rate_minor is None:
            raise ValueError("Every labour line must include a description, hours, and hourly rate.")
        line_cost_minor = _rounded_minor(item.hours * item.hourly_rate_minor)
        labour_cost_minor += line_cost_minor
        labour.append({
            "description": item.description,
            "hours": _decimal_text(item.hours),
            "hourly_rate_minor": item.hourly_rate_minor,
            "line_cost_minor": line_cost_minor,
        })

    overheads = []
    overhead_cost_minor = 0
    for item in payload.overheads:
        if item.description is None or item.cost_minor is None:
            raise ValueError("Every overhead line must include a description and amount.")
        overhead_cost_minor += item.cost_minor
        overheads.append({
            "description": item.description,
            "cost_minor": item.cost_minor,
        })

    if payload.desired_profit_margin_percent is None:
        raise ValueError("A desired profit percentage is required.")

    total_production_cost_minor = material_cost_minor + labour_cost_minor + overhead_cost_minor
    _safe_minor(total_production_cost_minor)
    unit_cost_exact_minor = Decimal(total_production_cost_minor) / Decimal(payload.quantity)
    cost_per_unit_minor = _rounded_minor(unit_cost_exact_minor)
    desired_factor = Decimal("1") + payload.desired_profit_margin_percent / _PERCENT
    suggested_selling_price_per_unit_minor = _rounded_minor(unit_cost_exact_minor * desired_factor)
    expected_total_revenue_minor = _safe_minor(suggested_selling_price_per_unit_minor * payload.quantity)
    expected_profit_minor = expected_total_revenue_minor - total_production_cost_minor

    profit_margin_percent = None
    if expected_total_revenue_minor > 0:
        profit_margin_percent = _decimal_text(
            (Decimal(expected_profit_minor) / Decimal(expected_total_revenue_minor) * _PERCENT)
            .quantize(_PERCENT_QUANTUM, rounding=ROUND_HALF_UP)
        )

    return {
        "quantity": payload.quantity,
        "currency": payload.currency,
        "order_id": payload.order_id,
        "materials": materials,
        "labour": labour,
        "overheads": overheads,
        "desired_profit_margin_percent": _decimal_text(payload.desired_profit_margin_percent),
        "calculations": {
            "material_cost_minor": _safe_minor(material_cost_minor),
            "labour_cost_minor": _safe_minor(labour_cost_minor),
            "overhead_cost_minor": _safe_minor(overhead_cost_minor),
            "total_production_cost_minor": total_production_cost_minor,
            "cost_per_unit_minor": cost_per_unit_minor,
            "suggested_selling_price_per_unit_minor": suggested_selling_price_per_unit_minor,
            "expected_total_revenue_minor": expected_total_revenue_minor,
            "expected_profit_minor": expected_profit_minor,
            "profit_margin_percent": profit_margin_percent,
            "rounding_rule": "INR amounts use paise; line costs and per-unit selling prices are rounded half-up to the nearest paise.",
        },
        "formulas": _FORMULAS.copy(),
    }


def _clarification(payload: CostPricingInput) -> list[str]:
    missing: list[str] = []
    if payload.quantity is None:
        missing.append("order quantity")
    if not payload.materials:
        missing.append("at least one material line")
    else:
        for index, item in enumerate(payload.materials, start=1):
            for field_name, value in (
                ("name", item.item),
                ("unit", item.unit),
                ("quantity", item.quantity),
                ("unit cost", item.unit_cost_minor),
            ):
                if value is None:
                    missing.append(f"material {index} {field_name}")
    if not payload.labour:
        missing.append("at least one labour line")
    else:
        for index, item in enumerate(payload.labour, start=1):
            for field_name, value in (
                ("description", item.description),
                ("hours", item.hours),
                ("hourly rate", item.hourly_rate_minor),
            ):
                if value is None:
                    missing.append(f"labour {index} {field_name}")
    if not payload.overheads:
        missing.append("overhead cost (enter zero if there is none)")
    else:
        for index, item in enumerate(payload.overheads, start=1):
            for field_name, value in (("description", item.description), ("amount", item.cost_minor)):
                if value is None:
                    missing.append(f"overhead {index} {field_name}")
    if payload.desired_profit_margin_percent is None:
        missing.append("desired profit percentage")
    return missing


def _state_result(*, status: str, output: dict[str, Any]) -> dict[str, Any]:
    return {
        "selected_agent": AgentKind.COST_PRICING,
        "execution_status": status,
        "operation_performed": False,
        "agent_output": output,
    }


async def run_cost_pricing_agent(state: AgentWorkflowState) -> dict:
    if state["agent"] != AgentKind.COST_PRICING:
        raise ValueError("Cost pricing agent node does not match the selected workflow route.")

    try:
        payload = CostPricingInput.model_validate(state["payload"])
    except ValidationError:
        return _state_result(
            status="invalid_request",
            output={"validation_issues": ["Costing values must use valid positive quantities and non-negative INR costs."]},
        )

    missing = _clarification(payload)
    if missing:
        return _state_result(
            status="clarification_required",
            output={
                "missing_information": missing,
                "clarification_questions": [
                    f"Please provide {field}." for field in missing
                ],
            },
        )

    try:
        proposal = calculate_costing(payload)
    except (ValueError, ArithmeticError):
        return _state_result(
            status="invalid_request",
            output={"validation_issues": ["The supplied values cannot produce a valid costing calculation."]},
        )
    return _state_result(status="proposal_ready", output={"proposal": proposal})
