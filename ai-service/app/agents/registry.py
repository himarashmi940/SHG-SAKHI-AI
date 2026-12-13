from __future__ import annotations

from pydantic import BaseModel

from app.schemas.requests import (
    AgentKind,
    AgentRequest,
    CostPricingAgentRequest,
    CostPricingInput,
    OrderAgentRequest,
    OrderRequirementsInput,
    PaymentAgentRequest,
    PaymentSettlementInput,
    QualityAgentRequest,
    QualityMonitoringInput,
    WorkAllocationAgentRequest,
    WorkAllocationInput,
)

_payload_types: dict[AgentKind, type[BaseModel]] = {
    AgentKind.ORDER_MANAGEMENT: OrderRequirementsInput,
    AgentKind.WORK_ALLOCATION: WorkAllocationInput,
    AgentKind.COST_PRICING: CostPricingInput,
    AgentKind.QUALITY_MONITORING: QualityMonitoringInput,
    AgentKind.PAYMENT_SETTLEMENT: PaymentSettlementInput,
}

_request_types: tuple[type[BaseModel], ...] = (
    OrderAgentRequest,
    WorkAllocationAgentRequest,
    CostPricingAgentRequest,
    QualityAgentRequest,
    PaymentAgentRequest,
)


def agent_requirements(agent: AgentKind) -> str:
    """Current authorization floor; all planned business workflows are leader-only."""
    if agent not in _payload_types:
        raise ValueError("Unsupported agent.")
    return "leader"


def validate_agent_payload(request: AgentRequest) -> BaseModel:
    payload_type = _payload_types.get(request.agent)
    if payload_type is None:
        raise ValueError("Unsupported agent.")
    return payload_type.model_validate(request.payload)


def supported_agent_request_types() -> tuple[type[BaseModel], ...]:
    return _request_types
