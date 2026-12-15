from __future__ import annotations

import asyncio
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from fastapi.responses import JSONResponse

from app.agents.registry import agent_requirements, validate_agent_payload
from app.agents.work_allocation_agent import allocate_order_quantity
from app.config import get_settings
from app.graph.workflow import run_agent_workflow
from app.schemas.requests import (
    AgentKind,
    AgentRequest,
    CostPricingInput,
    CustomerReceiptInput,
    PaymentSettlementInput,
    QualityMonitoringInput,
    SettlementPaymentInput,
)
from app.schemas.responses import (
    AgentNotImplementedResponse,
    BackendOrderResponse,
    BackendProposalResponse,
    CostPricingAgentResponse,
    CostPricingProposalData,
    CostPricingProposalHistoryResponse,
    CustomerReceivableData,
    MemberSettlementProposalData,
    OrderAgentResponse,
    OrderProposalData,
    OrderProposalInput,
    PaymentSettlementAgentResponse,
    QualityInspectionAgentResponse,
    QualityInspectionData,
    WorkAllocationAgentResponse,
    WorkAllocationAssignmentResponse,
)
from app.security.authentication import get_verified_identity
from app.security.csrf import require_frontend_origin
from app.security.identity import VerifiedIdentity
from app.tools.backend_client import (
    BackendAuthenticationError,
    BackendAuthorizationError,
    BackendClient,
    BackendConflictError,
    BackendNotFoundError,
    BackendProposalExpiredError,
    BackendUnavailableError,
    BackendValidationError,
    get_backend_client,
)

router = APIRouter(prefix="/agents", tags=["agents"])
_OBJECT_ID_PATTERN = r"^[0-9a-fA-F]{24}$"


def _session_cookie(request: Request) -> str:
    cookie = request.cookies.get(get_settings().backend_session_cookie_name)
    if not cookie:
        raise HTTPException(
            status_code=401,
            detail={"code": "AUTHENTICATION_REQUIRED", "message": "A valid backend session is required."},
        )
    return cookie


def _backend_exception(error: Exception) -> HTTPException:
    if isinstance(error, BackendAuthenticationError):
        return HTTPException(
            401,
            detail={"code": "INVALID_SESSION", "message": "The backend rejected this session."},
        )
    if isinstance(error, BackendAuthorizationError):
        return HTTPException(
            403,
            detail={"code": "BACKEND_FORBIDDEN", "message": "The backend denied this operation."},
        )
    if isinstance(error, BackendValidationError):
        return HTTPException(
            422,
            detail={"code": "BACKEND_VALIDATION_ERROR", "message": "The backend rejected the order data."},
        )
    if isinstance(error, BackendConflictError):
        return HTTPException(
            409,
            detail={"code": "BACKEND_CONFLICT", "message": "The proposal cannot be used in its current state."},
        )
    if isinstance(error, BackendProposalExpiredError):
        return HTTPException(
            410,
            detail={"code": "PROPOSAL_EXPIRED", "message": "This proposal has expired."},
        )
    if isinstance(error, BackendNotFoundError):
        return HTTPException(
            404,
            detail={"code": "PROPOSAL_NOT_FOUND", "message": "The proposal could not be found."},
        )
    if isinstance(error, BackendUnavailableError):
        return HTTPException(
            503,
            detail={"code": "BACKEND_UNAVAILABLE", "message": "The backend could not confirm the operation."},
        )
    return HTTPException(
        502,
        detail={"code": "BACKEND_RESPONSE_INVALID", "message": "The backend returned an invalid response."},
    )


def _proposal_order(proposal: BackendProposalResponse) -> OrderProposalData:
    return OrderProposalData(
        order_number=proposal.order.order_number,
        product=proposal.order.product,
        quantity=proposal.order.quantity,
        deadline=proposal.order.deadline.date() if proposal.order.deadline else None,
    )


def _make_agent_response(
    *,
    trace_id: UUID,
    execution_status: str,
    operation_performed: bool | None,
    order_created: bool | None,
    message: str,
    proposal_id: str | None = None,
    generated_order_id: str | None = None,
    proposal: OrderProposalData | None = None,
    order: BackendOrderResponse | None = None,
    missing_information: list[str] | None = None,
    ambiguities: list[str] | None = None,
    validation_issues: list[str] | None = None,
    clarification_questions: list[str] | None = None,
) -> OrderAgentResponse:
    return OrderAgentResponse(
        trace_id=trace_id,
        execution_status=execution_status,
        operation_performed=operation_performed,
        order_created=order_created,
        message=message,
        proposal_id=proposal_id,
        generated_order_id=generated_order_id,
        proposal=proposal,
        order=order,
        missing_information=missing_information or [],
        ambiguities=ambiguities or [],
        validation_issues=validation_issues or [],
        clarification_questions=clarification_questions or [],
    )


def _domain_error_response(status_code: int, response: OrderAgentResponse) -> JSONResponse:
    return JSONResponse(status_code=status_code, content=response.model_dump(mode="json", by_alias=True))


def _payment_proposal_response(
    proposal: MemberSettlementProposalData,
) -> PaymentSettlementAgentResponse:
    status_by_state = {
        "pending": ("awaiting_approval", False, "The leader-entered amount is awaiting explicit approval. It has not been paid."),
        "approved": ("approved", False, "The proposed amount is approved. Approval is not proof of transfer; no payment is recorded yet."),
        "partially_settled": ("partially_settled", True, "A partial actual settlement was recorded; the remaining approved amount is still outstanding."),
        "settled": ("settled", True, "The backend confirms the approved settlement amount has been recorded as paid."),
        "rejected": ("rejected", False, "The settlement proposal was rejected. No payment was recorded."),
        "expired": ("proposal_expired", False, "The settlement proposal expired and cannot be approved."),
    }
    execution_status, operation_performed, message = status_by_state[proposal.state]
    return PaymentSettlementAgentResponse(
        trace_id=proposal.trace_id,
        workflow="member_settlement",
        execution_status=execution_status,
        operation_performed=operation_performed,
        proposal_id=proposal.id,
        proposal=proposal,
        message=message,
    )


def _payment_receivable_response(
    receivable: CustomerReceivableData,
    *,
    message: str,
) -> PaymentSettlementAgentResponse:
    return PaymentSettlementAgentResponse(
        trace_id=receivable.trace_id,
        workflow="customer_receivable",
        execution_status="customer_receivable_created",
        operation_performed=True,
        receivable_id=receivable.id,
        receivable=receivable,
        message=message,
    )


def _order_matches_proposal(order: BackendOrderResponse, proposal: BackendProposalResponse) -> bool:
    return (
        proposal.order_id is not None
        and order.id.lower() == proposal.order_id.lower()
        and order.source_proposal_id is not None
        and order.source_proposal_id.lower() == proposal.id.lower()
    )


@router.post(
    "/{agent_name}/run",
    response_model=OrderAgentResponse | WorkAllocationAgentResponse | CostPricingAgentResponse | QualityInspectionAgentResponse | PaymentSettlementAgentResponse,
    responses={501: {"model": AgentNotImplementedResponse}},
    dependencies=[Depends(require_frontend_origin)],
)
async def run_agent(
    agent_name: str,
    agent_request: AgentRequest,
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> OrderAgentResponse | WorkAllocationAgentResponse | CostPricingAgentResponse | QualityInspectionAgentResponse | PaymentSettlementAgentResponse | JSONResponse:
    if agent_request.agent.value != agent_name:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "AGENT_MISMATCH",
                "message": "The path agent and request agent must match.",
            },
        )

    required_role = agent_requirements(agent_request.agent)
    if identity.role != required_role:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "ROLE_NOT_ALLOWED",
                "message": "This workflow is not available for your verified role.",
            },
        )

    validated_payload = validate_agent_payload(agent_request)
    agent_payload = validated_payload.model_dump(mode="json")
    if agent_request.agent == AgentKind.COST_PRICING:
        costing_input = CostPricingInput.model_validate(agent_payload)
        if costing_input.order_id:
            try:
                linked_order = await backend.get_order(_session_cookie(http_request), costing_input.order_id)
            except (
                BackendAuthenticationError,
                BackendAuthorizationError,
                BackendValidationError,
                BackendConflictError,
                BackendProposalExpiredError,
                BackendNotFoundError,
                BackendUnavailableError,
            ) as error:
                raise _backend_exception(error) from None
            if costing_input.quantity is not None and costing_input.quantity != linked_order.quantity:
                raise HTTPException(
                    status_code=409,
                    detail={"code": "ORDER_QUANTITY_MISMATCH", "message": "Costing quantity must match the linked order quantity."},
                )
            agent_payload["quantity"] = linked_order.quantity

    backend_context = None
    if agent_request.agent == AgentKind.QUALITY_MONITORING:
        quality_input = QualityMonitoringInput.model_validate(agent_payload)
        if quality_input.order_id:
            session_cookie = _session_cookie(http_request)
            try:
                order = await backend.get_order(session_cookie, quality_input.order_id)
                task_list = await backend.list_work_tasks(session_cookie)
            except (
                BackendAuthenticationError,
                BackendAuthorizationError,
                BackendValidationError,
                BackendConflictError,
                BackendProposalExpiredError,
                BackendNotFoundError,
                BackendUnavailableError,
            ) as error:
                raise _backend_exception(error) from None
            order_tasks = [
                task for task in task_list.tasks
                if task.order_id is not None and task.order_id.lower() == order.id.lower()
            ]
            backend_context = {
                "order": {"id": order.id, "quantity": order.quantity, "status": order.status},
                "tasks": [
                    {"id": task.id, "quantity": task.quantity, "status": task.status}
                    for task in order_tasks
                ],
            }

    if agent_request.agent == AgentKind.PAYMENT_SETTLEMENT:
        payment_input = PaymentSettlementInput.model_validate(agent_payload)
        session_cookie = _session_cookie(http_request)
        try:
            if payment_input.workflow == "customer_receivable":
                order = await backend.get_order(session_cookie, payment_input.order_id or "")
                backend_context = {
                    "order": {"id": order.id, "status": order.status},
                }
            else:
                members, task_list = await asyncio.gather(
                    backend.list_members(session_cookie),
                    backend.list_work_tasks(session_cookie),
                )
                selected_ids = {
                    value.lower()
                    for value in payment_input.completed_task_ids + payment_input.rework_task_ids
                }
                selected_tasks = [
                    task for task in task_list.tasks
                    if task.id.lower() in selected_ids
                ]
                order_ids = {
                    task.order_id for task in selected_tasks
                    if task.order_id is not None
                }
                inspection_lists = await asyncio.gather(*[
                    backend.list_quality_inspections(session_cookie, order_id)
                    for order_id in sorted(order_ids)
                ])
                backend_context = {
                    "members": [{"id": member.id} for member in members.members],
                    "tasks": [
                        {
                            "id": task.id,
                            "order_id": task.order_id,
                            "quality_rework_proposal_id": task.quality_rework_proposal_id,
                            "status": task.status,
                            "progress": task.progress,
                            "assigned_to": task.assigned_to,
                        }
                        for task in selected_tasks
                    ],
                    "inspections": [
                        {
                            "id": inspection.id,
                            "state": inspection.state,
                            "work_task_id": inspection.work_task_id,
                            "previous_inspection_id": inspection.previous_inspection_id,
                            "accepted_quantity": inspection.accepted_quantity,
                        }
                        for result in inspection_lists
                        for inspection in result.inspections
                    ],
                }
        except (
            BackendAuthenticationError,
            BackendAuthorizationError,
            BackendValidationError,
            BackendConflictError,
            BackendProposalExpiredError,
            BackendNotFoundError,
            BackendUnavailableError,
        ) as error:
            raise _backend_exception(error) from None

    workflow_state = await run_agent_workflow(
        agent=agent_request.agent,
        payload=agent_payload,
        identity=identity,
        trace_id=agent_request.trace_id,
        backend_context=backend_context,
    )

    if agent_request.agent == AgentKind.WORK_ALLOCATION:
        trace_id = workflow_state["trace_id"]
        execution_status = workflow_state["execution_status"]
        output = workflow_state.get("agent_output") or {}

        if execution_status == "clarification_required":
            return WorkAllocationAgentResponse(
                trace_id=trace_id,
                execution_status="clarification_required",
                operation_performed=False,
                tasks_created=False,
                missing_information=output.get("missing_information", []),
                clarification_questions=output.get("clarification_questions", []),
                validation_issues=output.get("validation_issues", []),
                message="More information is needed before work assignments can be proposed.",
            )
        if execution_status == "invalid_request":
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "VALIDATION_ERROR",
                    "message": "The work allocation request contains invalid values.",
                    "trace_id": str(trace_id),
                    "operation_performed": False,
                },
            )
        if execution_status != "proposal_ready":
            raise HTTPException(
                status_code=502,
                detail={"code": "AGENT_EXECUTION_INVALID", "message": "The work agent returned an invalid execution state."},
            )

        session_cookie = _session_cookie(http_request)
        try:
            order = await backend.get_order(session_cookie, output["order_id"])
            members = await backend.list_members(session_cookie)
            existing_tasks = await backend.list_work_tasks(session_cookie)
        except (
            BackendAuthenticationError,
            BackendAuthorizationError,
            BackendValidationError,
            BackendConflictError,
            BackendProposalExpiredError,
            BackendNotFoundError,
            BackendUnavailableError,
        ) as error:
            raise _backend_exception(error) from None

        if order.status in {"completed", "cancelled"}:
            raise HTTPException(
                status_code=409,
                detail={"code": "INVALID_WORK_ALLOCATION", "message": "Work cannot be allocated to a terminal order."},
            )

        assignments, unallocated, issues = allocate_order_quantity(
            order=order,
            members=members.members,
            existing_tasks=existing_tasks.tasks,
        )
        if issues:
            return WorkAllocationAgentResponse(
                trace_id=trace_id,
                execution_status="clarification_required",
                operation_performed=False,
                tasks_created=False,
                order_id=order.id,
                missing_information=["active SHG members"] if not members.members else ["order quantity allocation"],
                clarification_questions=issues,
                message="Essential work allocation information is unavailable.",
            )
        if unallocated != 0:
            raise HTTPException(
                status_code=409,
                detail={"code": "WORK_ALLOCATION_UNBALANCED", "message": "The allocation could not cover the order quantity."},
            )

        assignment_payload = [
            {"memberId": member.id, "quantity": quantity}
            for member, quantity in assignments
        ]
        try:
            proposal = await backend.create_work_allocation_proposal(
                session_cookie,
                trace_id=trace_id,
                order_id=order.id,
                title=output["title"],
                stage=output["stage"],
                assignments=assignment_payload,
            )
        except BackendUnavailableError:
            raise HTTPException(
                status_code=503,
                detail={
                    "code": "PROPOSAL_PERSISTENCE_UNCERTAIN",
                    "message": "The backend did not confirm whether the proposal was saved.",
                    "trace_id": str(trace_id),
                    "operation_performed": False,
                    "tasks_created": False,
                },
            ) from None
        except (
            BackendAuthenticationError,
            BackendAuthorizationError,
            BackendValidationError,
            BackendConflictError,
            BackendProposalExpiredError,
            BackendNotFoundError,
        ) as error:
            raise _backend_exception(error) from None

        member_names = {member.id: member.name for member in members.members}
        proposal_assignments = [
            WorkAllocationAssignmentResponse(
                memberId=assignment.member_id,
                memberName=member_names.get(assignment.member_id, "SHG member"),
                quantity=assignment.quantity,
                title=proposal.title,
                stage=proposal.stage,
            )
            for assignment in proposal.assignments
        ]
        return WorkAllocationAgentResponse(
            trace_id=trace_id,
            execution_status="awaiting_approval",
            operation_performed=False,
            tasks_created=False,
            proposal_id=proposal.id,
            order_id=order.id,
            assignments=proposal_assignments,
            message="The work allocation proposal is awaiting explicit leader approval. No tasks have been created.",
        )

    if agent_request.agent == AgentKind.COST_PRICING:
        trace_id = workflow_state["trace_id"]
        output = workflow_state.get("agent_output") or {}
        execution_status = workflow_state["execution_status"]
        if execution_status == "clarification_required":
            return CostPricingAgentResponse(
                trace_id=trace_id,
                execution_status="clarification_required",
                operation_performed=False,
                missing_information=output.get("missing_information", []),
                clarification_questions=output.get("clarification_questions", []),
                message="More costing information is needed. No proposal has been saved.",
            )
        if execution_status == "invalid_request":
            return JSONResponse(
                status_code=422,
                content=CostPricingAgentResponse(
                    trace_id=trace_id,
                    execution_status="invalid_request",
                    operation_performed=False,
                    validation_issues=output.get("validation_issues", []),
                    message="The costing request contains invalid values.",
                ).model_dump(mode="json"),
            )
        if execution_status != "proposal_ready":
            raise HTTPException(
                status_code=502,
                detail={"code": "AGENT_EXECUTION_INVALID", "message": "The cost pricing agent returned an invalid execution state."},
            )

        try:
            proposal = await backend.create_cost_pricing_proposal(
                _session_cookie(http_request),
                trace_id=trace_id,
                proposal=output["proposal"],
            )
        except BackendUnavailableError:
            return JSONResponse(
                status_code=503,
                content={
                    "error": {
                        "code": "PROPOSAL_PERSISTENCE_UNCERTAIN",
                        "message": "The backend could not confirm whether the costing proposal was saved. Retry with the same trace ID.",
                        "trace_id": str(trace_id),
                        "execution_status": "outcome_uncertain",
                        "operation_performed": None,
                    },
                },
            )
        except (
            BackendAuthenticationError,
            BackendAuthorizationError,
            BackendValidationError,
            BackendConflictError,
            BackendProposalExpiredError,
            BackendNotFoundError,
        ) as error:
            raise _backend_exception(error) from None

        return CostPricingAgentResponse(
            trace_id=trace_id,
            execution_status="awaiting_approval",
            operation_performed=False,
            proposal_id=proposal.id,
            proposal=proposal,
            message="The costing proposal is saved for review. No order price or payment record was changed.",
        )

    if agent_request.agent == AgentKind.QUALITY_MONITORING:
        trace_id = workflow_state["trace_id"]
        output = workflow_state.get("agent_output") or {}
        execution_status = workflow_state["execution_status"]
        if execution_status == "clarification_required":
            return QualityInspectionAgentResponse(
                trace_id=trace_id,
                execution_status="clarification_required",
                operation_performed=False,
                missing_information=output.get("missing_information", []),
                clarification_questions=output.get("clarification_questions", []),
                message="More inspection information is needed. No inspection proposal has been saved.",
            )
        if execution_status == "invalid_request":
            return JSONResponse(
                status_code=422,
                content=QualityInspectionAgentResponse(
                    trace_id=trace_id,
                    execution_status="invalid_request",
                    operation_performed=False,
                    validation_issues=output.get("validation_issues", []),
                    message="The inspection request contains invalid values.",
                ).model_dump(mode="json"),
            )
        if execution_status != "proposal_ready":
            raise HTTPException(
                status_code=502,
                detail={"code": "AGENT_EXECUTION_INVALID", "message": "The quality monitoring agent returned an invalid execution state."},
            )
        try:
            proposal = await backend.create_quality_inspection(
                _session_cookie(http_request),
                trace_id=trace_id,
                inspection=output["inspection"],
            )
        except BackendUnavailableError:
            return JSONResponse(
                status_code=503,
                content={
                    "error": {
                        "code": "INSPECTION_PERSISTENCE_UNCERTAIN",
                        "message": "The backend could not confirm whether the inspection proposal was saved. Retry with the same trace ID.",
                        "trace_id": str(trace_id),
                        "execution_status": "outcome_uncertain",
                        "operation_performed": None,
                    },
                },
            )
        except (
            BackendAuthenticationError,
            BackendAuthorizationError,
            BackendValidationError,
            BackendConflictError,
            BackendProposalExpiredError,
            BackendNotFoundError,
        ) as error:
            raise _backend_exception(error) from None
        return _quality_inspection_response(proposal)

    if agent_request.agent == AgentKind.PAYMENT_SETTLEMENT:
        trace_id = workflow_state["trace_id"]
        output = workflow_state.get("agent_output") or {}
        execution_status = workflow_state["execution_status"]
        if execution_status == "clarification_required":
            return PaymentSettlementAgentResponse(
                trace_id=trace_id,
                workflow=payment_input.workflow,
                execution_status="clarification_required",
                operation_performed=False,
                missing_information=output.get("missing_information", []),
                clarification_questions=output.get("clarification_questions", []),
                message="More verified payment information is needed. No receivable or settlement proposal was saved.",
            )
        if execution_status == "invalid_request":
            return JSONResponse(
                status_code=422,
                content=PaymentSettlementAgentResponse(
                    trace_id=trace_id,
                    workflow=payment_input.workflow,
                    execution_status="invalid_request",
                    operation_performed=False,
                    validation_issues=output.get("validation_issues", []),
                    message="The payment request did not pass evidence validation.",
                ).model_dump(mode="json"),
            )

        session_cookie = _session_cookie(http_request)
        if execution_status == "customer_receivable_ready":
            try:
                receivable = await backend.create_customer_receivable(
                    session_cookie,
                    trace_id=trace_id,
                    receivable=output["receivable"],
                )
            except BackendUnavailableError:
                return JSONResponse(
                    status_code=503,
                    content={
                        "error": {
                            "code": "RECEIVABLE_PERSISTENCE_UNCERTAIN",
                            "message": "The backend could not confirm whether the invoice was recorded. Retry with the same trace ID.",
                            "trace_id": str(trace_id),
                            "execution_status": "outcome_uncertain",
                            "operation_performed": None,
                        },
                    },
                )
            except (
                BackendAuthenticationError,
                BackendAuthorizationError,
                BackendValidationError,
                BackendConflictError,
                BackendProposalExpiredError,
                BackendNotFoundError,
            ) as error:
                raise _backend_exception(error) from None
            return _payment_receivable_response(
                receivable,
                message="The leader-entered invoice amount is recorded as a customer receivable. No customer payment was recorded.",
            )

        if execution_status != "proposal_ready":
            raise HTTPException(
                status_code=502,
                detail={"code": "AGENT_EXECUTION_INVALID", "message": "The payment agent returned an invalid execution state."},
            )
        try:
            proposal = await backend.create_member_settlement_proposal(
                session_cookie,
                trace_id=trace_id,
                proposal=output["proposal"],
            )
        except BackendUnavailableError:
            return JSONResponse(
                status_code=503,
                content={
                    "error": {
                        "code": "SETTLEMENT_PERSISTENCE_UNCERTAIN",
                        "message": "The backend could not confirm whether the proposal was saved. Retry with the same trace ID.",
                        "trace_id": str(trace_id),
                        "execution_status": "outcome_uncertain",
                        "operation_performed": None,
                    },
                },
            )
        except (
            BackendAuthenticationError,
            BackendAuthorizationError,
            BackendValidationError,
            BackendConflictError,
            BackendProposalExpiredError,
            BackendNotFoundError,
        ) as error:
            raise _backend_exception(error) from None
        return _payment_proposal_response(proposal)

    if agent_request.agent != AgentKind.ORDER_MANAGEMENT:
        raise HTTPException(
            status_code=501,
            detail={
                "code": "AGENT_NOT_IMPLEMENTED",
                "message": "The workflow is routed, but agent execution is not implemented. No business operation was performed.",
                "agent": agent_request.agent.value,
                "trace_id": str(workflow_state["trace_id"]),
                "operation_performed": workflow_state["operation_performed"],
            },
        )

    output = workflow_state.get("agent_output") or {}
    trace_id = workflow_state["trace_id"]
    execution_status = workflow_state["execution_status"]

    if execution_status == "model_not_configured":
        raise HTTPException(
            status_code=503,
            detail={
                "code": "MODEL_NOT_CONFIGURED",
                "message": output["message"],
                "trace_id": str(trace_id),
                "operation_performed": False,
            },
        )
    if execution_status == "model_error":
        raise HTTPException(
            status_code=502,
            detail={
                "code": "MODEL_PROVIDER_ERROR",
                "message": output["message"],
                "trace_id": str(trace_id),
                "operation_performed": False,
            },
        )
    if execution_status == "invalid_model_output":
        raise HTTPException(
            status_code=502,
            detail={
                "code": "INVALID_MODEL_OUTPUT",
                "message": output["message"],
                "trace_id": str(trace_id),
                "operation_performed": False,
            },
        )
    if execution_status == "invalid_request":
        result = _make_agent_response(
            trace_id=trace_id,
            execution_status="invalid_request",
            operation_performed=False,
            order_created=False,
            message="The supplied order requirements contain invalid values.",
            validation_issues=output.get("validation_issues", []),
        )
        return _domain_error_response(422, result)
    if execution_status == "clarification_required":
        return _make_agent_response(
            trace_id=trace_id,
            execution_status="clarification_required",
            operation_performed=False,
            order_created=False,
            message="More information is needed before an order proposal can be prepared.",
            missing_information=output.get("missing_information", []),
            ambiguities=output.get("ambiguities", []),
            clarification_questions=output.get("clarification_questions", []),
        )
    if execution_status != "proposal_ready":
        raise HTTPException(
            status_code=502,
            detail={"code": "AGENT_EXECUTION_INVALID", "message": "The order agent returned an invalid execution state."},
        )

    proposal = OrderProposalInput.model_validate(output["proposal"])
    try:
        stored_proposal = await backend.create_order_proposal(
            _session_cookie(http_request),
            trace_id=trace_id,
            proposal=proposal,
        )
    except BackendUnavailableError:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "PROPOSAL_PERSISTENCE_UNCERTAIN",
                "message": "The backend did not confirm whether the proposal was saved. Retry with the same trace ID.",
                "trace_id": str(trace_id),
                "operation_performed": False,
                "order_created": False,
            },
        ) from None
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None

    return _make_agent_response(
        trace_id=trace_id,
        execution_status="awaiting_approval",
        operation_performed=False,
        order_created=False,
        message="The order proposal is saved and awaiting explicit leader approval. No order has been created.",
        proposal_id=stored_proposal.id,
        generated_order_id=stored_proposal.generated_order_id,
        proposal=_proposal_order(stored_proposal),
    )


@router.post(
    "/order_management/proposals/{proposal_id}/approve",
    response_model=OrderAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def approve_order_proposal(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> OrderAgentResponse | JSONResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may approve an order proposal."},
        )

    raw_body = (await http_request.body()).strip()
    if raw_body not in {b"", b"{}"}:
        raise HTTPException(
            status_code=400,
            detail={"code": "APPROVAL_BODY_NOT_ALLOWED", "message": "Approval accepts no order data; approve the saved proposal only."},
        )

    session_cookie = _session_cookie(http_request)
    saved_proposal: BackendProposalResponse | None = None
    try:
        saved_proposal = await backend.get_order_proposal(session_cookie, proposal_id)
        if saved_proposal.state == "consumed":
            raise HTTPException(
                status_code=409,
                detail={"code": "PROPOSAL_ALREADY_CONSUMED", "message": "This proposal has already been used."},
            )
        if saved_proposal.state == "expired":
            raise HTTPException(
                status_code=410,
                detail={"code": "PROPOSAL_EXPIRED", "message": "This proposal has expired."},
            )
        if saved_proposal.state == "failed":
            raise HTTPException(
                status_code=409,
                detail={"code": "PROPOSAL_FAILED", "message": "This proposal cannot be approved."},
            )
        proposal, order = await backend.approve_order_proposal(session_cookie, proposal_id)
    except HTTPException:
        raise
    except BackendUnavailableError:
        return await _reconcile_uncertain_approval(
            backend=backend,
            session_cookie=session_cookie,
            proposal_id=proposal_id,
            trace_id=saved_proposal.trace_id if saved_proposal else None,
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None

    return _make_agent_response(
        trace_id=proposal.trace_id,
        execution_status="approved_and_persisted",
        operation_performed=True,
        order_created=True,
        message="The backend confirmed that the approved order was created.",
        proposal_id=proposal.id,
        generated_order_id=proposal.generated_order_id,
        proposal=_proposal_order(proposal),
        order=order,
    )


async def _reconcile_uncertain_approval(
    *,
    backend: BackendClient,
    session_cookie: str,
    proposal_id: str,
    trace_id: UUID | None,
) -> OrderAgentResponse | JSONResponse:
    try:
        proposal = await backend.get_order_proposal(session_cookie, proposal_id)
        if proposal.state == "consumed" and proposal.order_id:
            order = await backend.get_order(session_cookie, proposal.order_id)
            if not _order_matches_proposal(order, proposal):
                raise HTTPException(
                    status_code=502,
                    detail={"code": "BACKEND_RESPONSE_INVALID", "message": "The backend order did not match its saved proposal."},
                )
            return _make_agent_response(
                trace_id=proposal.trace_id,
                execution_status="approved_and_persisted",
                operation_performed=True,
                order_created=True,
                message="The backend confirmed the order while reconciling the approval request.",
                proposal_id=proposal.id,
                generated_order_id=proposal.generated_order_id,
                proposal=_proposal_order(proposal),
                order=order,
            )
        if proposal.state == "expired":
            raise HTTPException(
                status_code=410,
                detail={"code": "PROPOSAL_EXPIRED", "message": "This proposal has expired."},
            )
        if proposal.state == "failed":
            raise HTTPException(
                status_code=409,
                detail={"code": "PROPOSAL_FAILED", "message": "This proposal could not be converted into an order."},
            )
    except HTTPException:
        raise
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
        BackendUnavailableError,
    ):
        pass

    return JSONResponse(
        status_code=503,
        content={
            "error": {
                "code": "ORDER_APPROVAL_OUTCOME_UNCERTAIN",
                "message": "The backend could not confirm whether the order was created. Check proposal status before retrying.",
                "proposal_id": proposal_id,
                "trace_id": str(trace_id) if trace_id else None,
                "execution_status": "outcome_uncertain",
                "operation_performed": None,
                "order_created": None,
            },
        },
    )


@router.get(
    "/order_management/proposals/{proposal_id}",
    response_model=OrderAgentResponse,
)
async def get_order_proposal_status(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> OrderAgentResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may view order proposals."},
        )
    try:
        proposal = await backend.get_order_proposal(_session_cookie(http_request), proposal_id)
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
        BackendUnavailableError,
    ) as error:
        raise _backend_exception(error) from None

    if proposal.state == "consumed" and proposal.order_id:
        try:
            order = await backend.get_order(_session_cookie(http_request), proposal.order_id)
        except (
            BackendAuthenticationError,
            BackendAuthorizationError,
            BackendValidationError,
            BackendConflictError,
            BackendProposalExpiredError,
            BackendNotFoundError,
            BackendUnavailableError,
        ) as error:
            raise _backend_exception(error) from None
        if not _order_matches_proposal(order, proposal):
            raise HTTPException(
                status_code=502,
                detail={"code": "BACKEND_RESPONSE_INVALID", "message": "The backend order did not match its saved proposal."},
            )
        return _make_agent_response(
            trace_id=proposal.trace_id,
            execution_status="approved_and_persisted",
            operation_performed=True,
            order_created=True,
            message="The backend confirms that this proposal created an order.",
            proposal_id=proposal.id,
            generated_order_id=proposal.generated_order_id,
            proposal=_proposal_order(proposal),
            order=order,
        )
    if proposal.state == "expired":
        return _make_agent_response(
            trace_id=proposal.trace_id,
            execution_status="proposal_expired",
            operation_performed=False,
            order_created=False,
            message="This proposal has expired and cannot be approved.",
            proposal_id=proposal.id,
            generated_order_id=proposal.generated_order_id,
            proposal=_proposal_order(proposal),
        )
    if proposal.state in {"approving", "failed"}:
        if proposal.state == "failed":
            raise HTTPException(
                status_code=409,
                detail={"code": "PROPOSAL_FAILED", "message": "This proposal could not be converted into an order."},
            )
        return _make_agent_response(
            trace_id=proposal.trace_id,
            execution_status="approval_in_progress",
            operation_performed=None,
            order_created=None,
            message="Approval has started, but the backend has not confirmed the final order state.",
            proposal_id=proposal.id,
            generated_order_id=proposal.generated_order_id,
            proposal=_proposal_order(proposal),
        )
    return _make_agent_response(
        trace_id=proposal.trace_id,
        execution_status="awaiting_approval",
        operation_performed=False,
        order_created=False,
        message="This proposal is still awaiting explicit leader approval.",
        proposal_id=proposal.id,
        generated_order_id=proposal.generated_order_id,
        proposal=_proposal_order(proposal),
    )


@router.post(
    "/work_allocation/proposals/{proposal_id}/approve",
    response_model=WorkAllocationAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def approve_work_allocation_proposal(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> WorkAllocationAgentResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may approve work allocations."},
        )

    raw_body = (await http_request.body()).strip()
    if raw_body not in {b"", b"{}"}:
        raise HTTPException(
            status_code=400,
            detail={"code": "APPROVAL_BODY_NOT_ALLOWED", "message": "Approval accepts no altered allocation data."},
        )

    session_cookie = _session_cookie(http_request)
    try:
        proposal = await backend.get_work_allocation_proposal(session_cookie, proposal_id)
        if proposal.state == "expired":
            raise HTTPException(
                status_code=410,
                detail={"code": "PROPOSAL_EXPIRED", "message": "This proposal has expired."},
            )
        if proposal.state == "consumed":
            raise HTTPException(
                status_code=409,
                detail={"code": "PROPOSAL_ALREADY_CONSUMED", "message": "This proposal has already been used."},
            )
        approved, tasks = await backend.approve_work_allocation_proposal(session_cookie, proposal_id)
    except HTTPException:
        raise
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    except BackendUnavailableError:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "WORK_APPROVAL_OUTCOME_UNCERTAIN",
                "message": "The backend could not confirm whether work tasks were created. Check proposal status before retrying.",
                "trace_id": str(proposal.trace_id),
                "operation_performed": None,
                "tasks_created": None,
            },
        ) from None

    members = await backend.list_members(session_cookie)
    member_names = {member.id: member.name for member in members.members}
    assignments = [
        WorkAllocationAssignmentResponse(
            memberId=assignment.member_id,
            memberName=member_names.get(assignment.member_id, "SHG member"),
            quantity=assignment.quantity,
            title=approved.title,
            stage=approved.stage,
        )
        for assignment in approved.assignments
    ]
    return WorkAllocationAgentResponse(
        trace_id=approved.trace_id,
        execution_status="approved_and_persisted",
        operation_performed=True,
        tasks_created=True,
        proposal_id=approved.id,
        order_id=approved.order_id,
        assignments=assignments,
        tasks=tasks,
        message="The backend confirmed that the approved work tasks were created.",
    )


@router.get(
    "/work_allocation/proposals/{proposal_id}",
    response_model=WorkAllocationAgentResponse,
)
async def get_work_allocation_proposal_status(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> WorkAllocationAgentResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may view work allocation proposals."},
        )

    session_cookie = _session_cookie(http_request)
    try:
        proposal = await backend.get_work_allocation_proposal(session_cookie, proposal_id)
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
        BackendUnavailableError,
    ) as error:
        raise _backend_exception(error) from None

    if proposal.state == "consumed":
        tasks = await backend.list_work_tasks(session_cookie)
        matching_tasks = [
            task for task in tasks.tasks
            if task.allocation_proposal_id is not None
            and task.allocation_proposal_id.lower() == proposal.id.lower()
        ]
        return WorkAllocationAgentResponse(
            trace_id=proposal.trace_id,
            execution_status="approved_and_persisted",
            operation_performed=True,
            tasks_created=True,
            proposal_id=proposal.id,
            order_id=proposal.order_id,
            tasks=matching_tasks,
            message="The backend confirms that this proposal created work tasks.",
        )
    if proposal.state == "expired":
        status = "proposal_expired"
        message = "This proposal has expired and cannot be approved."
    elif proposal.state in {"approving", "failed"}:
        status = "approval_in_progress" if proposal.state == "approving" else "invalid_request"
        message = "Approval is being processed." if proposal.state == "approving" else "This proposal cannot be approved."
    else:
        status = "awaiting_approval"
        message = "This proposal is awaiting explicit leader approval."

    if status == "invalid_request":
        raise HTTPException(
            status_code=409,
            detail={"code": "PROPOSAL_FAILED", "message": message},
        )
    return WorkAllocationAgentResponse(
        trace_id=proposal.trace_id,
        execution_status=status,
        operation_performed=False if status != "approval_in_progress" else None,
        tasks_created=False if status != "approval_in_progress" else None,
        proposal_id=proposal.id,
        order_id=proposal.order_id,
        message=message,
    )


def _cost_pricing_response(
    proposal: CostPricingProposalData,
) -> CostPricingAgentResponse:
    if proposal.state == "approved":
        status = "approved"
        operation_performed = True
        message = "The costing proposal was approved and recorded. No order price or payment was changed."
    elif proposal.state == "rejected":
        status = "rejected"
        operation_performed = True
        message = "The costing proposal was rejected and recorded."
    elif proposal.state == "expired":
        status = "proposal_expired"
        operation_performed = False
        message = "This costing proposal has expired and cannot be decided."
    else:
        status = "awaiting_approval"
        operation_performed = False
        message = "This costing proposal is awaiting explicit leader review."
    return CostPricingAgentResponse(
        trace_id=proposal.trace_id,
        execution_status=status,
        operation_performed=operation_performed,
        proposal_id=proposal.id,
        proposal=proposal,
        message=message,
    )


async def _owned_cost_pricing_proposal(
    proposal_id: str,
    http_request: Request,
    identity: VerifiedIdentity,
    backend: BackendClient,
) -> CostPricingProposalData:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may access costing proposals."},
        )
    try:
        return await backend.get_cost_pricing_proposal(_session_cookie(http_request), proposal_id)
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
        BackendUnavailableError,
    ) as error:
        raise _backend_exception(error) from None


@router.get(
    "/cost_pricing/proposals",
    response_model=CostPricingProposalHistoryResponse,
)
async def list_cost_pricing_proposals(
    http_request: Request,
    order_id: Annotated[str | None, Query(alias="order_id", pattern=_OBJECT_ID_PATTERN)] = None,
    page: Annotated[int, Query(ge=1, le=100_000)] = 1,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> CostPricingProposalHistoryResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may access costing proposals."},
        )
    try:
        return await backend.list_cost_pricing_proposals(
            _session_cookie(http_request),
            order_id=order_id,
            page=page,
            limit=limit,
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
        BackendUnavailableError,
    ) as error:
        raise _backend_exception(error) from None


@router.get(
    "/cost_pricing/proposals/{proposal_id}",
    response_model=CostPricingAgentResponse,
)
async def get_cost_pricing_proposal_status(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> CostPricingAgentResponse:
    proposal = await _owned_cost_pricing_proposal(proposal_id, http_request, identity, backend)
    return _cost_pricing_response(proposal)


@router.post(
    "/cost_pricing/proposals/{proposal_id}/approve",
    response_model=CostPricingAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def approve_cost_pricing_proposal(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> CostPricingAgentResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may approve costing proposals."},
        )
    raw_body = (await http_request.body()).strip()
    if raw_body not in {b"", b"{}"}:
        raise HTTPException(
            status_code=400,
            detail={"code": "APPROVAL_BODY_NOT_ALLOWED", "message": "Approval accepts no altered costing data."},
        )
    session_cookie = _session_cookie(http_request)
    try:
        proposal = await backend.approve_cost_pricing_proposal(session_cookie, proposal_id)
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "COSTING_DECISION_OUTCOME_UNCERTAIN",
                    "message": "The backend could not confirm whether the approval was recorded. Check proposal status before retrying.",
                    "proposal_id": proposal_id,
                    "execution_status": "outcome_uncertain",
                    "operation_performed": None,
                },
            },
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    return _cost_pricing_response(proposal)


@router.post(
    "/cost_pricing/proposals/{proposal_id}/reject",
    response_model=CostPricingAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def reject_cost_pricing_proposal(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> CostPricingAgentResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may reject costing proposals."},
        )
    try:
        body = await http_request.json()
    except ValueError:
        body = {}
    if not isinstance(body, dict) or set(body) - {"reason"}:
        raise HTTPException(
            status_code=400,
            detail={"code": "REJECTION_BODY_INVALID", "message": "Only an optional rejection reason is accepted."},
        )
    reason = body.get("reason")
    if reason is not None and (not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 500):
        raise HTTPException(
            status_code=422,
            detail={"code": "VALIDATION_ERROR", "message": "Rejection reason must be 1 to 500 characters."},
        )
    try:
        proposal = await backend.reject_cost_pricing_proposal(
            _session_cookie(http_request),
            proposal_id,
            reason=reason.strip() if reason else None,
        )
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "COSTING_DECISION_OUTCOME_UNCERTAIN",
                    "message": "The backend could not confirm whether rejection was recorded. Check proposal status before retrying.",
                    "proposal_id": proposal_id,
                    "execution_status": "outcome_uncertain",
                    "operation_performed": None,
                },
            },
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    return _cost_pricing_response(proposal)


def _quality_inspection_response(
    inspection: QualityInspectionData,
) -> QualityInspectionAgentResponse:
    if inspection.state == "approved":
        status = "approved"
        operation_performed = True
        message = "The inspection result was explicitly approved and recorded."
    elif inspection.state == "rejected":
        status = "rejected"
        operation_performed = True
        message = "The inspection proposal was rejected and recorded."
    elif inspection.state == "expired":
        status = "proposal_expired"
        operation_performed = False
        message = "This inspection proposal has expired and cannot be decided."
    else:
        status = "awaiting_approval"
        operation_performed = False
        message = "The inspection proposal is saved for explicit leader review."
    return QualityInspectionAgentResponse(
        trace_id=inspection.trace_id,
        execution_status=status,
        operation_performed=operation_performed,
        proposal_id=inspection.id,
        inspection=inspection,
        message=message,
    )


async def _owned_quality_inspection(
    inspection_id: str,
    http_request: Request,
    identity: VerifiedIdentity,
    backend: BackendClient,
) -> QualityInspectionData:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may access inspection proposals."},
        )
    try:
        return await backend.get_quality_inspection(_session_cookie(http_request), inspection_id)
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
        BackendUnavailableError,
    ) as error:
        raise _backend_exception(error) from None


@router.get(
    "/quality_monitoring/proposals/{inspection_id}",
    response_model=QualityInspectionAgentResponse,
)
async def get_quality_inspection_status(
    inspection_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> QualityInspectionAgentResponse:
    inspection = await _owned_quality_inspection(inspection_id, http_request, identity, backend)
    return _quality_inspection_response(inspection)


@router.post(
    "/quality_monitoring/proposals/{inspection_id}/approve",
    response_model=QualityInspectionAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def approve_quality_inspection(
    inspection_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> QualityInspectionAgentResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may approve inspection results."},
        )
    raw_body = (await http_request.body()).strip()
    if raw_body not in {b"", b"{}"}:
        raise HTTPException(
            status_code=400,
            detail={"code": "APPROVAL_BODY_NOT_ALLOWED", "message": "Approval accepts no altered inspection data."},
        )
    try:
        inspection = await backend.approve_quality_inspection(_session_cookie(http_request), inspection_id)
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "INSPECTION_DECISION_OUTCOME_UNCERTAIN",
                    "message": "The backend could not confirm whether the decision was recorded. Check inspection status before retrying.",
                    "inspection_id": inspection_id,
                    "execution_status": "outcome_uncertain",
                    "operation_performed": None,
                },
            },
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    return _quality_inspection_response(inspection)


@router.post(
    "/quality_monitoring/proposals/{inspection_id}/reject",
    response_model=QualityInspectionAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def reject_quality_inspection(
    inspection_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> QualityInspectionAgentResponse:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": "Only a verified SHG leader may reject inspection proposals."},
        )
    try:
        body = await http_request.json()
    except ValueError:
        body = {}
    if not isinstance(body, dict) or set(body) - {"reason"}:
        raise HTTPException(
            status_code=400,
            detail={"code": "REJECTION_BODY_INVALID", "message": "Only an optional rejection reason is accepted."},
        )
    reason = body.get("reason")
    if reason is not None and (not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 500):
        raise HTTPException(
            status_code=422,
            detail={"code": "VALIDATION_ERROR", "message": "Rejection reason must be 1 to 500 characters."},
        )
    try:
        inspection = await backend.reject_quality_inspection(
            _session_cookie(http_request),
            inspection_id,
            reason=reason.strip() if reason else None,
        )
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "INSPECTION_DECISION_OUTCOME_UNCERTAIN",
                    "message": "The backend could not confirm whether rejection was recorded. Check inspection status before retrying.",
                    "inspection_id": inspection_id,
                    "execution_status": "outcome_uncertain",
                    "operation_performed": None,
                },
            },
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    return _quality_inspection_response(inspection)


def _require_payment_leader(identity: VerifiedIdentity, action: str) -> None:
    if identity.role != "leader":
        raise HTTPException(
            status_code=403,
            detail={"code": "ROLE_NOT_ALLOWED", "message": f"Only a verified SHG leader may {action}."},
        )


async def _owned_payment_proposal(
    proposal_id: str,
    http_request: Request,
    identity: VerifiedIdentity,
    backend: BackendClient,
) -> MemberSettlementProposalData:
    _require_payment_leader(identity, "access member settlement proposals")
    try:
        return await backend.get_member_settlement_proposal(_session_cookie(http_request), proposal_id)
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
        BackendUnavailableError,
    ) as error:
        raise _backend_exception(error) from None


async def _owned_customer_receivable(
    receivable_id: str,
    http_request: Request,
    identity: VerifiedIdentity,
    backend: BackendClient,
) -> CustomerReceivableData:
    _require_payment_leader(identity, "access customer receivables")
    try:
        return await backend.get_customer_receivable(_session_cookie(http_request), receivable_id)
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
        BackendUnavailableError,
    ) as error:
        raise _backend_exception(error) from None


@router.get(
    "/payment_settlement/receivables/{receivable_id}",
    response_model=PaymentSettlementAgentResponse,
)
async def get_payment_receivable(
    receivable_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> PaymentSettlementAgentResponse:
    receivable = await _owned_customer_receivable(receivable_id, http_request, identity, backend)
    return _payment_receivable_response(receivable, message="Current customer receivable and receipt history loaded.")


@router.post(
    "/payment_settlement/receivables/{receivable_id}/receipts",
    response_model=PaymentSettlementAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def record_payment_receipt(
    receivable_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    receipt: CustomerReceiptInput,
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> PaymentSettlementAgentResponse:
    _require_payment_leader(identity, "record customer receipts")
    try:
        receivable = await backend.record_customer_receipt(
            _session_cookie(http_request),
            receivable_id,
            trace_id=receipt.trace_id,
            receipt=receipt.model_dump(mode="json"),
        )
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "RECEIPT_OUTCOME_UNCERTAIN",
                    "message": "The backend could not confirm whether the receipt was recorded. Retry with the same trace ID.",
                    "trace_id": str(receipt.trace_id),
                    "execution_status": "outcome_uncertain",
                    "operation_performed": None,
                },
            },
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    return PaymentSettlementAgentResponse(
        trace_id=receipt.trace_id,
        workflow="customer_receivable",
        execution_status="payment_recorded",
        operation_performed=True,
        receivable_id=receivable.id,
        receivable=receivable,
        message="The backend confirmed that the actual customer receipt was recorded.",
    )


@router.get(
    "/payment_settlement/proposals/{proposal_id}",
    response_model=PaymentSettlementAgentResponse,
)
async def get_member_settlement_status(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> PaymentSettlementAgentResponse:
    proposal = await _owned_payment_proposal(proposal_id, http_request, identity, backend)
    return _payment_proposal_response(proposal)


@router.post(
    "/payment_settlement/proposals/{proposal_id}/approve",
    response_model=PaymentSettlementAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def approve_member_settlement(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> PaymentSettlementAgentResponse:
    _require_payment_leader(identity, "approve member settlements")
    raw_body = (await http_request.body()).strip()
    if raw_body not in {b"", b"{}"}:
        raise HTTPException(
            status_code=400,
            detail={"code": "APPROVAL_BODY_NOT_ALLOWED", "message": "Approval accepts no altered settlement data."},
        )
    try:
        proposal = await backend.approve_member_settlement_proposal(
            _session_cookie(http_request),
            proposal_id,
        )
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "SETTLEMENT_DECISION_OUTCOME_UNCERTAIN",
                    "message": "The backend could not confirm whether approval was recorded. Check proposal status before retrying.",
                    "proposal_id": proposal_id,
                    "execution_status": "outcome_uncertain",
                    "operation_performed": None,
                },
            },
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    return _payment_proposal_response(proposal)


@router.post(
    "/payment_settlement/proposals/{proposal_id}/reject",
    response_model=PaymentSettlementAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def reject_member_settlement(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> PaymentSettlementAgentResponse:
    _require_payment_leader(identity, "reject member settlements")
    try:
        body = await http_request.json()
    except ValueError:
        body = {}
    if not isinstance(body, dict) or set(body) - {"reason"}:
        raise HTTPException(
            status_code=400,
            detail={"code": "REJECTION_BODY_INVALID", "message": "Only an optional rejection reason is accepted."},
        )
    reason = body.get("reason")
    if reason is not None and (not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 500):
        raise HTTPException(
            status_code=422,
            detail={"code": "VALIDATION_ERROR", "message": "Rejection reason must be 1 to 500 characters."},
        )
    try:
        proposal = await backend.reject_member_settlement_proposal(
            _session_cookie(http_request),
            proposal_id,
            reason=reason.strip() if reason else None,
        )
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "SETTLEMENT_DECISION_OUTCOME_UNCERTAIN",
                    "message": "The backend could not confirm whether rejection was recorded. Check proposal status before retrying.",
                    "proposal_id": proposal_id,
                    "execution_status": "outcome_uncertain",
                    "operation_performed": None,
                },
            },
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    return _payment_proposal_response(proposal)


@router.post(
    "/payment_settlement/proposals/{proposal_id}/payments",
    response_model=PaymentSettlementAgentResponse,
    dependencies=[Depends(require_frontend_origin)],
)
async def record_member_settlement(
    proposal_id: Annotated[str, Path(pattern=_OBJECT_ID_PATTERN)],
    payment: SettlementPaymentInput,
    http_request: Request,
    identity: VerifiedIdentity = Depends(get_verified_identity),
    backend: BackendClient = Depends(get_backend_client),
) -> PaymentSettlementAgentResponse:
    _require_payment_leader(identity, "record member settlements")
    try:
        proposal = await backend.record_member_settlement_payment(
            _session_cookie(http_request),
            proposal_id,
            trace_id=payment.trace_id,
            payment=payment.model_dump(mode="json"),
        )
    except BackendUnavailableError:
        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "SETTLEMENT_PAYMENT_OUTCOME_UNCERTAIN",
                    "message": "The backend could not confirm whether the payment was recorded. Check proposal history before retrying.",
                    "proposal_id": proposal_id,
                    "execution_status": "outcome_uncertain",
                    "operation_performed": None,
                },
            },
        )
    except (
        BackendAuthenticationError,
        BackendAuthorizationError,
        BackendValidationError,
        BackendConflictError,
        BackendProposalExpiredError,
        BackendNotFoundError,
    ) as error:
        raise _backend_exception(error) from None
    return _payment_proposal_response(proposal)
