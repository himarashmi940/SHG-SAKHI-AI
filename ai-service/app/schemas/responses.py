from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.schemas.requests import AgentKind


class StrictResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class HealthResponse(StrictResponse):
    status: Literal["ok"] = "ok"
    service: str


class OrderValidationOutput(StrictResponse):
    normalized_requirements: str
    missing_information: list[str]
    validation_notes: list[str]


class OrderProposalData(StrictResponse):
    order_number: Annotated[str, StringConstraints(min_length=1, max_length=80)] = Field(alias="orderNumber")
    product: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    quantity: int = Field(strict=True, gt=0, le=9_007_199_254_740_991)
    deadline: date | None = None


class OrderProposalInput(StrictResponse):
    order_number: Annotated[str, StringConstraints(min_length=1, max_length=80)] | None = Field(
        default=None,
        alias="orderNumber",
    )
    product: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    quantity: int = Field(strict=True, gt=0, le=9_007_199_254_740_991)
    deadline: date | None = None


class OrderAuditChangeResponse(StrictResponse):
    field: str
    before: Any = None
    after: Any = None


class OrderAuditEntryResponse(StrictResponse):
    action: str
    actor_id: str = Field(alias="actorId")
    timestamp: datetime
    changes: list[OrderAuditChangeResponse]


class BackendOrderResponse(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    source_proposal_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = Field(
        default=None,
        alias="sourceProposalId",
    )
    order_number: str = Field(alias="orderNumber")
    product: str
    quantity: int = Field(strict=True, gt=0)
    deadline: datetime | None
    status: Literal[
        "received",
        "accepted",
        "in_production",
        "quality_check",
        "ready",
        "completed",
        "cancelled",
    ]
    assigned_member_ids: list[str] = Field(alias="assignedMemberIds")
    created_at: datetime = Field(alias="createdAt")
    updated_at: datetime = Field(alias="updatedAt")
    audit_history: list[OrderAuditEntryResponse] = Field(default_factory=list, alias="auditHistory")


class OrderListPagination(StrictResponse):
    page: int = Field(strict=True, ge=1)
    limit: int = Field(strict=True, ge=1, le=100)
    total: int = Field(strict=True, ge=0)
    total_pages: int = Field(strict=True, ge=0, alias="totalPages")


class BackendOrderListResponse(StrictResponse):
    orders: list[BackendOrderResponse]
    pagination: OrderListPagination


class BackendProposalOrderResponse(StrictResponse):
    order_number: str = Field(alias="orderNumber")
    product: str
    quantity: int = Field(strict=True, gt=0)
    deadline: datetime | None


class BackendProposalResponse(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    trace_id: UUID = Field(alias="traceId")
    state: Literal["pending", "approving", "consumed", "expired", "failed"]
    order: BackendProposalOrderResponse
    expires_at: datetime = Field(alias="expiresAt")
    created_at: datetime = Field(alias="createdAt")
    order_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = Field(
        default=None,
        alias="orderId",
    )
    generated_order_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] = Field(
        alias="generatedOrderId",
    )


class OrderAgentResponse(StrictResponse):
    agent: Literal[AgentKind.ORDER_MANAGEMENT] = AgentKind.ORDER_MANAGEMENT
    trace_id: UUID
    execution_status: Literal[
        "clarification_required",
        "invalid_request",
        "awaiting_approval",
        "approval_in_progress",
        "proposal_expired",
        "approved_and_persisted",
        "outcome_uncertain",
    ]
    operation_performed: bool | None
    order_created: bool | None
    proposal_id: str | None = None
    generated_order_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = None
    proposal: OrderProposalData | None = None
    order: BackendOrderResponse | None = None
    missing_information: list[str] = Field(default_factory=list)
    ambiguities: list[str] = Field(default_factory=list)
    validation_issues: list[str] = Field(default_factory=list)
    clarification_questions: list[str] = Field(default_factory=list)
    message: str


class ProposedAssignment(StrictResponse):
    work_item_id: str
    member_reference: str
    allocated_hours: float


class WorkAllocationOutput(StrictResponse):
    assignments: list[ProposedAssignment]
    unallocated_work_item_ids: list[str]
    requires_leader_approval: Literal[True] = True


class BackendMemberResponse(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    name: str
    email: str
    phone: str = ""
    joined_at: datetime = Field(alias="joinedAt")


class BackendMemberListResponse(StrictResponse):
    members: list[BackendMemberResponse]


class BackendWorkTaskResponse(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    order_id: str | None = Field(default=None, alias="orderId")
    allocation_proposal_id: str | None = Field(default=None, alias="allocationProposalId")
    quality_rework_proposal_id: str | None = Field(default=None, alias="qualityReworkProposalId")
    title: str
    stage: str
    quantity: int = Field(strict=True, gt=0)
    status: Literal["assigned", "in_progress", "quality_check", "completed"]
    progress: int = Field(strict=True, ge=0, le=100)
    assigned_to: dict[str, Any] | None = Field(default=None, alias="assignedTo")
    due_at: datetime | None = Field(default=None, alias="dueAt")
    created_at: datetime = Field(alias="createdAt")
    updated_at: datetime = Field(alias="updatedAt")


class BackendWorkTaskListResponse(StrictResponse):
    tasks: list[BackendWorkTaskResponse]


class WorkAllocationAssignmentResponse(StrictResponse):
    member_id: str = Field(alias="memberId")
    member_name: str = Field(alias="memberName")
    quantity: int = Field(strict=True, gt=0)
    title: str
    stage: str


class WorkAllocationProposalResponse(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    trace_id: UUID = Field(alias="traceId")
    state: Literal["pending", "approving", "consumed", "expired", "failed"]
    order_id: str = Field(alias="orderId")
    title: str
    stage: str
    assignments: list[WorkAllocationAssignmentResponse]
    expires_at: datetime = Field(alias="expiresAt")
    created_at: datetime = Field(alias="createdAt")
    task_ids: list[str] = Field(default_factory=list, alias="taskIds")


class WorkAllocationAgentResponse(StrictResponse):
    agent: Literal[AgentKind.WORK_ALLOCATION] = AgentKind.WORK_ALLOCATION
    trace_id: UUID
    execution_status: Literal[
        "clarification_required",
        "invalid_request",
        "awaiting_approval",
        "approval_in_progress",
        "proposal_expired",
        "approved_and_persisted",
        "outcome_uncertain",
    ]
    operation_performed: bool | None
    tasks_created: bool | None
    proposal_id: str | None = None
    order_id: str | None = None
    assignments: list[WorkAllocationAssignmentResponse] = Field(default_factory=list)
    tasks: list[BackendWorkTaskResponse] = Field(default_factory=list)
    missing_information: list[str] = Field(default_factory=list)
    validation_issues: list[str] = Field(default_factory=list)
    clarification_questions: list[str] = Field(default_factory=list)
    message: str


class BackendWorkAllocationAssignment(StrictResponse):
    member_id: str = Field(alias="memberId")
    quantity: int = Field(strict=True, gt=0)


class BackendWorkAllocationProposal(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    trace_id: UUID = Field(alias="traceId")
    state: Literal["pending", "approving", "consumed", "expired", "failed"]
    order_id: str = Field(alias="orderId")
    title: str
    stage: str
    assignments: list[BackendWorkAllocationAssignment]
    expires_at: datetime = Field(alias="expiresAt")
    created_at: datetime = Field(alias="createdAt")
    task_ids: list[str] = Field(default_factory=list, alias="taskIds")


class CostPricingMaterialLine(StrictResponse):
    item: str
    unit: str
    quantity: str
    unit_cost_minor: int = Field(alias="unitCostMinor")
    line_cost_minor: int = Field(alias="lineCostMinor")


class CostPricingLabourLine(StrictResponse):
    description: str
    hours: str
    hourly_rate_minor: int = Field(alias="hourlyRateMinor")
    line_cost_minor: int = Field(alias="lineCostMinor")


class CostPricingOverheadLine(StrictResponse):
    description: str
    cost_minor: int = Field(alias="costMinor")


class CostPricingCalculation(StrictResponse):
    material_cost_minor: int = Field(alias="materialCostMinor")
    labour_cost_minor: int = Field(alias="labourCostMinor")
    overhead_cost_minor: int = Field(alias="overheadCostMinor")
    total_production_cost_minor: int = Field(alias="totalProductionCostMinor")
    cost_per_unit_minor: int = Field(alias="costPerUnitMinor")
    suggested_selling_price_per_unit_minor: int = Field(alias="suggestedSellingPricePerUnitMinor")
    expected_total_revenue_minor: int = Field(alias="expectedTotalRevenueMinor")
    expected_profit_minor: int = Field(alias="expectedProfitMinor")
    profit_margin_percent: str | None = Field(alias="profitMarginPercent")
    rounding_rule: str = Field(alias="roundingRule")


class CostPricingAuditEntry(StrictResponse):
    action: Literal["created", "approved", "rejected"]
    actor_id: str = Field(alias="actorId")
    timestamp: datetime
    reason: str | None = None


class CostPricingProposalData(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    trace_id: UUID = Field(alias="traceId")
    state: Literal["pending", "approved", "rejected", "expired"]
    order_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = Field(
        default=None,
        alias="orderId",
    )
    order_number: str | None = Field(default=None, alias="orderNumber")
    product: str | None = None
    quantity: int = Field(strict=True, gt=0)
    currency: Literal["INR"]
    materials: list[CostPricingMaterialLine]
    labour: list[CostPricingLabourLine]
    overheads: list[CostPricingOverheadLine]
    desired_profit_margin_percent: str = Field(alias="desiredProfitMarginPercent")
    calculations: CostPricingCalculation
    formulas: list[str]
    expires_at: datetime = Field(alias="expiresAt")
    created_at: datetime = Field(alias="createdAt")
    approved_at: datetime | None = Field(default=None, alias="approvedAt")
    approved_by: str | None = Field(default=None, alias="approvedBy")
    rejected_at: datetime | None = Field(default=None, alias="rejectedAt")
    rejected_by: str | None = Field(default=None, alias="rejectedBy")
    rejection_reason: str | None = Field(default=None, alias="rejectionReason")
    audit_history: list[CostPricingAuditEntry] = Field(default_factory=list, alias="auditHistory")


class CostPricingProposalHistoryItem(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    order_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")] | None = Field(
        default=None,
        alias="orderId",
    )
    order_number: str | None = Field(default=None, alias="orderNumber")
    product: str | None = None
    quantity: int = Field(strict=True, gt=0)
    state: Literal["pending", "approved", "rejected", "expired"]
    created_at: datetime = Field(alias="createdAt")


class CostPricingProposalHistoryPagination(StrictResponse):
    page: int = Field(strict=True, ge=1)
    limit: int = Field(strict=True, ge=1, le=100)
    has_more: bool = Field(alias="hasMore")


class CostPricingProposalHistoryResponse(StrictResponse):
    proposals: list[CostPricingProposalHistoryItem]
    pagination: CostPricingProposalHistoryPagination


class CostPricingAgentResponse(StrictResponse):
    agent: Literal[AgentKind.COST_PRICING] = AgentKind.COST_PRICING
    trace_id: UUID
    execution_status: Literal[
        "clarification_required",
        "invalid_request",
        "awaiting_approval",
        "approved",
        "rejected",
        "proposal_expired",
        "outcome_uncertain",
    ]
    operation_performed: bool | None
    proposal_id: str | None = None
    proposal: CostPricingProposalData | None = None
    missing_information: list[str] = Field(default_factory=list)
    validation_issues: list[str] = Field(default_factory=list)
    clarification_questions: list[str] = Field(default_factory=list)
    message: str


class QualityDefectData(StrictResponse):
    category: Literal[
        "stitching_defect",
        "measurement_mismatch",
        "material_defect",
        "colour_mismatch",
        "finishing_defect",
        "damaged_product",
        "packaging_defect",
        "other",
    ]
    quantity: int = Field(strict=True, gt=0)


class QualityAuditEntry(StrictResponse):
    action: Literal["created", "approved", "rejected", "expired"]
    actor_id: str = Field(alias="actorId")
    timestamp: datetime
    reason: str | None = None


class QualityReworkAssignment(StrictResponse):
    member_id: str = Field(alias="memberId")
    quantity: int = Field(strict=True, gt=0)


class QualityReworkProposalData(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    trace_id: UUID = Field(alias="traceId")
    inspection_id: str = Field(alias="inspectionId")
    order_id: str = Field(alias="orderId")
    title: str
    stage: str
    assignments: list[QualityReworkAssignment]
    state: Literal["pending", "approving", "consumed", "rejected", "expired", "failed"]
    expires_at: datetime = Field(alias="expiresAt")
    created_at: datetime = Field(alias="createdAt")
    approved_at: datetime | None = Field(default=None, alias="approvedAt")
    approved_by: str | None = Field(default=None, alias="approvedBy")
    rejected_at: datetime | None = Field(default=None, alias="rejectedAt")
    rejected_by: str | None = Field(default=None, alias="rejectedBy")
    rejection_reason: str | None = Field(default=None, alias="rejectionReason")
    task_ids: list[str] = Field(default_factory=list, alias="taskIds")
    audit_history: list[QualityAuditEntry] = Field(default_factory=list, alias="auditHistory")


class QualityInspectionData(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    trace_id: UUID = Field(alias="traceId")
    order_id: str = Field(alias="orderId")
    work_task_id: str | None = Field(default=None, alias="workTaskId")
    previous_inspection_id: str | None = Field(default=None, alias="previousInspectionId")
    inspection_reference: str = Field(alias="inspectionReference")
    inspected_quantity: int = Field(strict=True, gt=0, alias="inspectedQuantity")
    accepted_quantity: int = Field(strict=True, ge=0, alias="acceptedQuantity")
    rejected_quantity: int = Field(strict=True, ge=0, alias="rejectedQuantity")
    defects: list[QualityDefectData]
    notes: str
    inspector_id: str = Field(alias="inspectorId")
    inspection_date: datetime = Field(alias="inspectionDate")
    status: Literal[
        "pending_approval",
        "passed",
        "rework_required",
        "reinspection_required",
        "rejected",
        "expired",
    ]
    state: Literal["pending", "approved", "rejected", "expired"]
    expires_at: datetime = Field(alias="expiresAt")
    created_at: datetime = Field(alias="createdAt")
    approved_at: datetime | None = Field(default=None, alias="approvedAt")
    approved_by: str | None = Field(default=None, alias="approvedBy")
    rejected_at: datetime | None = Field(default=None, alias="rejectedAt")
    rejected_by: str | None = Field(default=None, alias="rejectedBy")
    rejection_reason: str | None = Field(default=None, alias="rejectionReason")
    audit_history: list[QualityAuditEntry] = Field(default_factory=list, alias="auditHistory")
    rework_proposals: list[QualityReworkProposalData] = Field(default_factory=list, alias="reworkProposals")


class QualityInspectionListResponse(StrictResponse):
    inspections: list[QualityInspectionData]


class QualityInspectionAgentResponse(StrictResponse):
    agent: Literal[AgentKind.QUALITY_MONITORING] = AgentKind.QUALITY_MONITORING
    trace_id: UUID
    execution_status: Literal[
        "clarification_required",
        "invalid_request",
        "awaiting_approval",
        "approved",
        "rejected",
        "proposal_expired",
        "outcome_uncertain",
    ]
    operation_performed: bool | None
    proposal_id: str | None = None
    inspection: QualityInspectionData | None = None
    missing_information: list[str] = Field(default_factory=list)
    validation_issues: list[str] = Field(default_factory=list)
    clarification_questions: list[str] = Field(default_factory=list)
    message: str


class CustomerReceiptData(StrictResponse):
    trace_id: UUID = Field(alias="traceId")
    amount_minor: int = Field(strict=True, gt=0, alias="amountMinor")
    paid_at: datetime = Field(alias="paidAt")
    payment_method: Literal["cash", "upi", "bank_transfer", "cheque", "other"] = Field(alias="paymentMethod")
    transaction_reference: str | None = Field(default=None, alias="transactionReference")
    evidence_note: str | None = Field(default=None, alias="evidenceNote")
    recorded_by: str = Field(alias="recordedBy")
    recorded_at: datetime = Field(alias="recordedAt")


class CustomerReceivableAuditEntry(StrictResponse):
    action: Literal["created", "receipt_recorded", "voided"]
    actor_id: str = Field(alias="actorId")
    timestamp: datetime
    trace_id: UUID = Field(alias="traceId")
    reason: str | None = None


class CustomerReceivableData(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    trace_id: UUID = Field(alias="traceId")
    order_id: str = Field(alias="orderId")
    order_number: str = Field(alias="orderNumber")
    product: str
    invoice_reference: str = Field(alias="invoiceReference")
    currency: Literal["INR"]
    amount_due_minor: int = Field(strict=True, gt=0, alias="amountDueMinor")
    amount_received_minor: int = Field(strict=True, ge=0, alias="amountReceivedMinor")
    outstanding_minor: int = Field(strict=True, ge=0, alias="outstandingMinor")
    state: Literal["pending", "partially_paid", "paid", "voided"]
    receipts: list[CustomerReceiptData]
    created_at: datetime = Field(alias="createdAt")
    created_by: str = Field(alias="createdBy")
    voided_at: datetime | None = Field(default=None, alias="voidedAt")
    void_reason: str | None = Field(default=None, alias="voidReason")
    audit_history: list[CustomerReceivableAuditEntry] = Field(default_factory=list, alias="auditHistory")


class SettlementMemberData(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    name: str | None


class SettlementWorkEvidence(StrictResponse):
    task_id: str = Field(alias="taskId")
    order_id: str = Field(alias="orderId")
    title: str
    quantity: int = Field(strict=True, gt=0)
    is_rework: bool = Field(alias="isRework")


class SettlementQualityEvidence(StrictResponse):
    inspection_id: str = Field(alias="inspectionId")
    task_id: str = Field(alias="taskId")
    inspection_reference: str = Field(alias="inspectionReference")
    accepted_quantity: int = Field(strict=True, gt=0, alias="acceptedQuantity")
    rejected_quantity: int = Field(strict=True, ge=0, alias="rejectedQuantity")


class SettlementPaymentData(StrictResponse):
    trace_id: UUID = Field(alias="traceId")
    amount_minor: int = Field(strict=True, gt=0, alias="amountMinor")
    paid_at: datetime = Field(alias="paidAt")
    payment_method: Literal["cash", "upi", "bank_transfer", "cheque", "other"] = Field(alias="paymentMethod")
    transaction_reference: str | None = Field(default=None, alias="transactionReference")
    evidence_description: str = Field(alias="evidenceDescription")
    actor_id: str = Field(alias="actorId")
    recorded_at: datetime = Field(alias="recordedAt")


class SettlementAuditEntry(StrictResponse):
    action: Literal["created", "approved", "rejected", "payment_recorded", "expired"]
    actor_id: str = Field(alias="actorId")
    timestamp: datetime
    trace_id: UUID = Field(alias="traceId")
    reason: str | None = None


class MemberSettlementProposalData(StrictResponse):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{24}$")]
    trace_id: UUID = Field(alias="traceId")
    member: SettlementMemberData
    proposed_amount_minor: int = Field(strict=True, gt=0, alias="proposedAmountMinor")
    approved_amount_minor: int | None = Field(default=None, strict=True, gt=0, alias="approvedAmountMinor")
    settled_amount_minor: int = Field(strict=True, ge=0, alias="settledAmountMinor")
    remaining_approved_minor: int | None = Field(default=None, strict=True, ge=0, alias="remainingApprovedMinor")
    currency: Literal["INR"]
    basis_description: str = Field(alias="basisDescription")
    rework_treatment: str | None = Field(default=None, alias="reworkTreatment")
    work_evidence: list[SettlementWorkEvidence] = Field(alias="workEvidence")
    quality_evidence: list[SettlementQualityEvidence] = Field(alias="qualityEvidence")
    state: Literal["pending", "approved", "partially_settled", "settled", "rejected", "expired"]
    expires_at: datetime = Field(alias="expiresAt")
    created_at: datetime = Field(alias="createdAt")
    approved_at: datetime | None = Field(default=None, alias="approvedAt")
    approved_by: str | None = Field(default=None, alias="approvedBy")
    rejected_at: datetime | None = Field(default=None, alias="rejectedAt")
    rejected_by: str | None = Field(default=None, alias="rejectedBy")
    rejection_reason: str | None = Field(default=None, alias="rejectionReason")
    payments: list[SettlementPaymentData]
    audit_history: list[SettlementAuditEntry] = Field(alias="auditHistory")


class PaymentSettlementAgentResponse(StrictResponse):
    agent: Literal[AgentKind.PAYMENT_SETTLEMENT] = AgentKind.PAYMENT_SETTLEMENT
    trace_id: UUID
    workflow: Literal["customer_receivable", "member_settlement"]
    execution_status: Literal[
        "clarification_required",
        "invalid_request",
        "customer_receivable_created",
        "awaiting_approval",
        "approved",
        "rejected",
        "proposal_expired",
        "payment_recorded",
        "partially_settled",
        "settled",
        "outcome_uncertain",
    ]
    operation_performed: bool | None
    receivable_id: str | None = None
    proposal_id: str | None = None
    receivable: CustomerReceivableData | None = None
    proposal: MemberSettlementProposalData | None = None
    missing_information: list[str] = Field(default_factory=list)
    validation_issues: list[str] = Field(default_factory=list)
    clarification_questions: list[str] = Field(default_factory=list)
    message: str


class AgentNotImplementedDetail(StrictResponse):
    code: Literal["AGENT_NOT_IMPLEMENTED"]
    message: str
    agent: AgentKind
    trace_id: UUID
    operation_performed: Literal[False]


class AgentNotImplementedResponse(StrictResponse):
    error: AgentNotImplementedDetail
