from __future__ import annotations

from datetime import date
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator


class AgentKind(StrEnum):
    ORDER_MANAGEMENT = "order_management"
    WORK_ALLOCATION = "work_allocation"
    COST_PRICING = "cost_pricing"
    QUALITY_MONITORING = "quality_monitoring"
    PAYMENT_SETTLEMENT = "payment_settlement"


NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Identifier = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class OrderRequirementsInput(StrictModel):
    customer_requirements: NonEmptyText
    requested_delivery_date: date | None = None
    constraints: list[ShortText] = Field(default_factory=list, max_length=30)


class WorkItemInput(StrictModel):
    work_item_id: Identifier
    required_skills: list[ShortText] = Field(default_factory=list, max_length=50)
    estimated_hours: float = Field(gt=0, le=500)


class MemberCapacityInput(StrictModel):
    member_reference: Identifier
    skills: list[ShortText] = Field(default_factory=list, max_length=100)
    available_hours: float = Field(ge=0, le=1000)
    current_workload_hours: float = Field(ge=0, le=1000)


class WorkAllocationInput(StrictModel):
    order_id: Identifier | None = None
    title: ShortText | None = None
    stage: ShortText | None = None
    work_items: list[WorkItemInput] = Field(default_factory=list, max_length=100)
    members: list[MemberCapacityInput] = Field(default_factory=list, max_length=200)


class MaterialCostInput(StrictModel):
    item: ShortText | None = None
    unit: ShortText | None = None
    quantity: Decimal | None = Field(default=None, gt=0, le=1_000_000, max_digits=12, decimal_places=6)
    unit_cost_minor: int | None = Field(default=None, ge=0, le=10**12, strict=True)

    @field_validator("quantity")
    @classmethod
    def quantity_must_be_finite(cls, value: Decimal | None) -> Decimal | None:
        if value is not None and not value.is_finite():
            raise ValueError("Material quantity must be finite.")
        return value


class LabourCostInput(StrictModel):
    description: ShortText | None = None
    hours: Decimal | None = Field(default=None, gt=0, le=10_000, max_digits=12, decimal_places=6)
    hourly_rate_minor: int | None = Field(default=None, ge=0, le=10**12, strict=True)

    @field_validator("hours")
    @classmethod
    def hours_must_be_finite(cls, value: Decimal | None) -> Decimal | None:
        if value is not None and not value.is_finite():
            raise ValueError("Labour hours must be finite.")
        return value


class OverheadCostInput(StrictModel):
    description: ShortText | None = None
    cost_minor: int | None = Field(default=None, ge=0, le=10**12, strict=True)


class CostPricingInput(StrictModel):
    order_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = None
    quantity: int | None = Field(default=None, gt=0, le=9_007_199_254_740_991, strict=True)
    materials: list[MaterialCostInput] = Field(default_factory=list, max_length=500)
    labour: list[LabourCostInput] = Field(default_factory=list, max_length=500)
    overheads: list[OverheadCostInput] = Field(default_factory=list, max_length=500)
    desired_profit_margin_percent: Decimal | None = Field(
        default=None,
        ge=0,
        le=1000,
        max_digits=7,
        decimal_places=2,
    )
    currency: Literal["INR"] = "INR"

    @field_validator("desired_profit_margin_percent")
    @classmethod
    def margin_must_be_finite(cls, value: Decimal | None) -> Decimal | None:
        if value is not None and not value.is_finite():
            raise ValueError("Profit margin must be finite.")
        return value


QualityDefectCategory = Literal[
    "stitching_defect",
    "measurement_mismatch",
    "material_defect",
    "colour_mismatch",
    "finishing_defect",
    "damaged_product",
    "packaging_defect",
    "other",
]


class QualityDefectInput(StrictModel):
    category: QualityDefectCategory | None = None
    quantity: int | None = Field(default=None, ge=0, le=9_007_199_254_740_991, strict=True)


class QualityMonitoringInput(StrictModel):
    order_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = None
    work_task_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = None
    previous_inspection_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = None
    inspection_reference: ShortText | None = None
    inspected_quantity: int | None = Field(default=None, ge=0, le=9_007_199_254_740_991, strict=True)
    accepted_quantity: int | None = Field(default=None, ge=0, le=9_007_199_254_740_991, strict=True)
    rejected_quantity: int | None = Field(default=None, ge=0, le=9_007_199_254_740_991, strict=True)
    defects: list[QualityDefectInput] = Field(default_factory=list, max_length=20)
    notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] | None = None


class PaymentSettlementInput(StrictModel):
    workflow: Literal["customer_receivable", "member_settlement"]
    currency: Literal["INR"] = "INR"
    order_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = None
    invoice_reference: ShortText | None = None
    amount_due_minor: int | None = Field(default=None, gt=0, le=10**12, strict=True)
    member_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = None
    proposed_amount_minor: int | None = Field(default=None, gt=0, le=10**12, strict=True)
    basis_description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)] | None = None
    completed_task_ids: list[Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]] = Field(default_factory=list, max_length=200)
    rework_task_ids: list[Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]] = Field(default_factory=list, max_length=200)
    rework_treatment: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)] | None = None

    @model_validator(mode="after")
    def validate_workflow_fields(self) -> "PaymentSettlementInput":
        invoice_fields = (self.order_id, self.invoice_reference, self.amount_due_minor)
        settlement_fields = (
            self.member_id,
            self.proposed_amount_minor,
            self.basis_description,
            self.completed_task_ids,
            self.rework_task_ids,
            self.rework_treatment,
        )
        if self.workflow == "customer_receivable":
            if any(value is None for value in invoice_fields):
                raise ValueError("Customer receivables require an order, invoice reference, and actual invoice amount.")
            if any(value not in (None, [], "") for value in settlement_fields):
                raise ValueError("Member settlement fields are not accepted in a customer receivable request.")
        else:
            if self.member_id is None or self.proposed_amount_minor is None or self.basis_description is None:
                raise ValueError("Member settlement requests require a member, leader-entered amount, and supporting basis.")
            if not self.completed_task_ids and not self.rework_task_ids:
                raise ValueError("Select completed work or corrective rework tasks for evidence.")
            if any(value is not None for value in invoice_fields):
                raise ValueError("Invoice fields are not accepted in a member settlement request.")
            all_task_ids = self.completed_task_ids + self.rework_task_ids
            if len(set(all_task_ids)) != len(all_task_ids):
                raise ValueError("A task cannot be selected more than once.")
            if self.rework_task_ids and self.rework_treatment is None:
                raise ValueError("Describe the agreed treatment for corrective rework.")
            if not self.rework_task_ids and self.rework_treatment is not None:
                raise ValueError("Rework treatment is only accepted when rework tasks are selected.")
        return self


PaymentMethod = Literal["cash", "upi", "bank_transfer", "cheque", "other"]


class CustomerReceiptInput(StrictModel):
    trace_id: UUID
    amount_minor: int = Field(gt=0, le=10**12, strict=True)
    currency: Literal["INR"]
    paid_at: date
    payment_method: PaymentMethod
    transaction_reference: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)] | None = None
    evidence_note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)] | None = None


class SettlementPaymentInput(StrictModel):
    trace_id: UUID
    amount_minor: int = Field(gt=0, le=10**12, strict=True)
    paid_at: date
    payment_method: PaymentMethod
    transaction_reference: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)] | None = None
    evidence_description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class AgentRequestBase(StrictModel):
    trace_id: UUID = Field(default_factory=uuid4)


class OrderAgentRequest(AgentRequestBase):
    agent: Literal[AgentKind.ORDER_MANAGEMENT]
    payload: OrderRequirementsInput


class WorkAllocationAgentRequest(AgentRequestBase):
    agent: Literal[AgentKind.WORK_ALLOCATION]
    payload: WorkAllocationInput


class CostPricingAgentRequest(AgentRequestBase):
    agent: Literal[AgentKind.COST_PRICING]
    payload: CostPricingInput


class QualityAgentRequest(AgentRequestBase):
    agent: Literal[AgentKind.QUALITY_MONITORING]
    payload: QualityMonitoringInput


class PaymentAgentRequest(AgentRequestBase):
    agent: Literal[AgentKind.PAYMENT_SETTLEMENT]
    payload: PaymentSettlementInput


AgentRequest = Annotated[
    OrderAgentRequest
    | WorkAllocationAgentRequest
    | CostPricingAgentRequest
    | QualityAgentRequest
    | PaymentAgentRequest,
    Field(discriminator="agent"),
]
