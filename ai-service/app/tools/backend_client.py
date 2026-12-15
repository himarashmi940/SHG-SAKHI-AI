from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

import httpx
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.schemas.responses import (
    BackendOrderListResponse,
    BackendOrderResponse,
    BackendProposalResponse,
    BackendMemberListResponse,
    BackendWorkAllocationProposal,
    BackendWorkTaskListResponse,
    BackendWorkTaskResponse,
    CustomerReceivableData,
    CostPricingProposalData,
    CostPricingProposalHistoryResponse,
    MemberSettlementProposalData,
    OrderProposalInput,
    QualityInspectionData,
    QualityInspectionListResponse,
)
from app.security.identity import VerifiedIdentity

_OBJECT_ID_LENGTH = 24
_ORDER_STATUSES = {
    "received",
    "accepted",
    "in_production",
    "quality_check",
    "ready",
    "completed",
    "cancelled",
}


class BackendAuthenticationError(Exception):
    """The main backend rejected the supplied session."""


class BackendAuthorizationError(Exception):
    """The main backend denied the authenticated operation."""


class BackendValidationError(Exception):
    """The main backend rejected the supplied order data."""


class BackendConflictError(Exception):
    """The main backend rejected a conflicting or reused operation."""


class BackendProposalExpiredError(Exception):
    """The main backend rejected an expired proposal."""


class BackendNotFoundError(Exception):
    """The requested backend record was not found in the caller's tenant."""


class BackendUnavailableError(Exception):
    """The main backend could not complete or confirm the operation."""


class BackendProtocolError(BackendUnavailableError):
    """The main backend returned a response that violated its API contract."""


@dataclass(slots=True)
class BackendClient:
    settings: Settings
    transport: httpx.AsyncBaseTransport | None = None

    async def _request(
        self,
        method: str,
        path: str,
        session_cookie: str,
        *,
        json_body: dict[str, Any] | None = None,
        params: dict[str, str | int] | None = None,
    ) -> httpx.Response:
        try:
            async with httpx.AsyncClient(
                base_url=self.settings.backend_api_base_url,
                timeout=self.settings.backend_timeout_seconds,
                follow_redirects=False,
                transport=self.transport,
                cookies={self.settings.backend_session_cookie_name: session_cookie},
            ) as client:
                response = await client.request(
                    method,
                    path,
                    headers={
                        "Accept": "application/json",
                        "Origin": self.settings.frontend_origin,
                    },
                    json=json_body,
                    params=params,
                )
        except httpx.RequestError as error:
            raise BackendUnavailableError from error

        if response.status_code == 401:
            raise BackendAuthenticationError
        if response.status_code == 403:
            raise BackendAuthorizationError
        if response.status_code in {400, 422}:
            raise BackendValidationError
        if response.status_code == 404:
            raise BackendNotFoundError
        if response.status_code == 409:
            raise BackendConflictError
        if response.status_code == 410:
            raise BackendProposalExpiredError
        if response.status_code >= 500 or response.status_code not in {200, 201}:
            raise BackendUnavailableError
        return response

    @staticmethod
    def _json_object(response: httpx.Response) -> dict[str, Any]:
        try:
            data = response.json()
        except (ValueError, TypeError) as error:
            raise BackendProtocolError from error
        if not isinstance(data, dict):
            raise BackendProtocolError
        return data

    @staticmethod
    def _object_id(value: str) -> str:
        if (
            not isinstance(value, str)
            or len(value) != _OBJECT_ID_LENGTH
            or any(character not in "0123456789abcdefABCDEF" for character in value)
        ):
            raise BackendValidationError
        return value

    async def verify_session(self, session_cookie: str) -> VerifiedIdentity:
        try:
            async with httpx.AsyncClient(
                base_url=self.settings.backend_api_base_url,
                timeout=self.settings.backend_timeout_seconds,
                follow_redirects=False,
                transport=self.transport,
                cookies={self.settings.backend_session_cookie_name: session_cookie},
            ) as client:
                response = await client.get(
                    "/api/auth/me",
                    headers={"Accept": "application/json"},
                )
        except httpx.RequestError as error:
            raise BackendUnavailableError from error

        if response.status_code in {401, 403}:
            raise BackendAuthenticationError
        if response.status_code != 200:
            raise BackendUnavailableError

        try:
            data = response.json()
            user = data["user"]
            return VerifiedIdentity(
                user_id=user["id"],
                role=user["role"],
                shg_id=user["shgId"],
            )
        except (KeyError, TypeError, ValueError, ValidationError):
            raise BackendProtocolError from None

    async def create_order_proposal(
        self,
        session_cookie: str,
        *,
        trace_id: UUID,
        proposal: OrderProposalInput,
    ) -> BackendProposalResponse:
        body = proposal.model_dump(mode="json", by_alias=True, exclude_none=True)
        body["traceId"] = str(trace_id)
        response = await self._request(
            "POST",
            "/api/order-proposals",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            result = BackendProposalResponse.model_validate(data["proposal"])
            if result.state != "pending" or result.trace_id != trace_id:
                raise BackendProtocolError
            if (
                (
                    proposal.order_number is not None
                    and result.order.order_number != proposal.order_number
                )
                or (
                    proposal.order_number is None
                    and result.order.order_number != result.generated_order_id
                )
                or result.order_id is not None
                or result.order.product != proposal.product
                or result.order.quantity != proposal.quantity
            ):
                raise BackendProtocolError
            if proposal.deadline is not None and (
                result.order.deadline is None
                or result.order.deadline.date() != proposal.deadline
            ):
                raise BackendProtocolError
            return result
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def get_order_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
    ) -> BackendProposalResponse:
        object_id = self._object_id(proposal_id)
        response = await self._request(
            "GET",
            f"/api/order-proposals/{object_id}",
            session_cookie,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            proposal = BackendProposalResponse.model_validate(data["proposal"])
            if proposal.id.lower() != object_id.lower():
                raise BackendProtocolError
            return proposal
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def approve_order_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
    ) -> tuple[BackendProposalResponse, BackendOrderResponse]:
        object_id = self._object_id(proposal_id)
        response = await self._request(
            "POST",
            f"/api/order-proposals/{object_id}/approve",
            session_cookie,
            json_body={},
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal", "order"}:
                raise BackendProtocolError
            proposal = BackendProposalResponse.model_validate(data["proposal"])
            order = BackendOrderResponse.model_validate(data["order"])
            if (
                proposal.id.lower() != object_id.lower()
                or proposal.state != "consumed"
                or proposal.order_id is None
                or proposal.order_id.lower() != order.id.lower()
                or order.source_proposal_id is None
                or order.source_proposal_id.lower() != proposal.id.lower()
            ):
                raise BackendProtocolError
            return proposal, order
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def get_order(
        self,
        session_cookie: str,
        order_id: str,
    ) -> BackendOrderResponse:
        object_id = self._object_id(order_id)
        response = await self._request(
            "GET",
            f"/api/orders/{object_id}",
            session_cookie,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"order"}:
                raise BackendProtocolError
            order = BackendOrderResponse.model_validate(data["order"])
            if order.id.lower() != object_id.lower():
                raise BackendProtocolError
            return order
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def list_orders(
        self,
        session_cookie: str,
        *,
        page: int = 1,
        limit: int = 20,
        status: str | None = None,
    ) -> BackendOrderListResponse:
        if page < 1 or limit < 1 or limit > 100 or (status is not None and status not in _ORDER_STATUSES):
            raise BackendValidationError
        params: dict[str, str | int] = {"page": page, "limit": limit}
        if status is not None:
            params["status"] = status
        response = await self._request("GET", "/api/orders", session_cookie, params=params)
        try:
            return BackendOrderListResponse.model_validate(self._json_object(response))
        except (TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def list_members(
        self,
        session_cookie: str,
    ) -> BackendMemberListResponse:
        response = await self._request(
            "GET",
            "/api/shgs/me/members",
            session_cookie,
        )
        try:
            return BackendMemberListResponse.model_validate(self._json_object(response))
        except (TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def list_work_tasks(
        self,
        session_cookie: str,
    ) -> BackendWorkTaskListResponse:
        response = await self._request(
            "GET",
            "/api/work-tasks",
            session_cookie,
        )
        try:
            return BackendWorkTaskListResponse.model_validate(self._json_object(response))
        except (TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def create_work_allocation_proposal(
        self,
        session_cookie: str,
        *,
        trace_id: UUID,
        order_id: str,
        title: str,
        stage: str,
        assignments: list[dict[str, Any]],
    ) -> BackendWorkAllocationProposal:
        order_object_id = self._object_id(order_id)
        normalized_assignments: list[dict[str, Any]] = []
        for assignment in assignments:
            normalized_assignments.append({
                "memberId": self._object_id(str(assignment["memberId"])),
                "quantity": assignment["quantity"],
            })
        response = await self._request(
            "POST",
            "/api/work-allocation-proposals",
            session_cookie,
            json_body={
                "traceId": str(trace_id),
                "orderId": order_object_id,
                "title": title,
                "stage": stage,
                "assignments": normalized_assignments,
            },
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            proposal = BackendWorkAllocationProposal.model_validate(data["proposal"])
            if proposal.id and proposal.trace_id != trace_id:
                raise BackendProtocolError
            if proposal.order_id.lower() != order_object_id.lower():
                raise BackendProtocolError
            return proposal
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def get_work_allocation_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
    ) -> BackendWorkAllocationProposal:
        object_id = self._object_id(proposal_id)
        response = await self._request(
            "GET",
            f"/api/work-allocation-proposals/{object_id}",
            session_cookie,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            proposal = BackendWorkAllocationProposal.model_validate(data["proposal"])
            if proposal.id.lower() != object_id.lower():
                raise BackendProtocolError
            return proposal
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def approve_work_allocation_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
    ) -> tuple[BackendWorkAllocationProposal, list[BackendWorkTaskResponse]]:
        object_id = self._object_id(proposal_id)
        response = await self._request(
            "POST",
            f"/api/work-allocation-proposals/{object_id}/approve",
            session_cookie,
            json_body={},
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal", "tasks"}:
                raise BackendProtocolError
            proposal = BackendWorkAllocationProposal.model_validate(data["proposal"])
            tasks = [
                BackendWorkTaskResponse.model_validate(task)
                for task in data["tasks"]
            ]
            if proposal.id.lower() != object_id.lower() or proposal.state != "consumed":
                raise BackendProtocolError
            if set(proposal.task_ids) != {task.id for task in tasks}:
                raise BackendProtocolError
            return proposal, tasks
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def create_cost_pricing_proposal(
        self,
        session_cookie: str,
        *,
        trace_id: UUID,
        proposal: dict[str, Any],
    ) -> CostPricingProposalData:
        body = {
            "traceId": str(trace_id),
            "orderId": proposal.get("order_id"),
            "quantity": proposal["quantity"],
            "currency": proposal["currency"],
            "materials": [
                {
                    "item": line["item"],
                    "unit": line["unit"],
                    "quantity": line["quantity"],
                    "unitCostMinor": line["unit_cost_minor"],
                }
                for line in proposal["materials"]
            ],
            "labour": [
                {
                    "description": line["description"],
                    "hours": line["hours"],
                    "hourlyRateMinor": line["hourly_rate_minor"],
                }
                for line in proposal["labour"]
            ],
            "overheads": [
                {"description": line["description"], "costMinor": line["cost_minor"]}
                for line in proposal["overheads"]
            ],
            "desiredProfitMarginPercent": proposal["desired_profit_margin_percent"],
            "calculations": {
                "materialCostMinor": proposal["calculations"]["material_cost_minor"],
                "labourCostMinor": proposal["calculations"]["labour_cost_minor"],
                "overheadCostMinor": proposal["calculations"]["overhead_cost_minor"],
                "totalProductionCostMinor": proposal["calculations"]["total_production_cost_minor"],
                "costPerUnitMinor": proposal["calculations"]["cost_per_unit_minor"],
                "suggestedSellingPricePerUnitMinor": proposal["calculations"]["suggested_selling_price_per_unit_minor"],
                "expectedTotalRevenueMinor": proposal["calculations"]["expected_total_revenue_minor"],
                "expectedProfitMinor": proposal["calculations"]["expected_profit_minor"],
                "profitMarginPercent": proposal["calculations"]["profit_margin_percent"],
                "roundingRule": proposal["calculations"]["rounding_rule"],
            },
        }
        response = await self._request(
            "POST",
            "/api/cost-pricing-proposals",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            result = CostPricingProposalData.model_validate(data["proposal"])
            if (
                result.state != "pending"
                or result.trace_id != trace_id
                or result.quantity != proposal["quantity"]
                or (result.order_id or "").lower() != (proposal.get("order_id") or "").lower()
            ):
                raise BackendProtocolError
            return result
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def get_cost_pricing_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
    ) -> CostPricingProposalData:
        object_id = self._object_id(proposal_id)
        response = await self._request(
            "GET",
            f"/api/cost-pricing-proposals/{object_id}",
            session_cookie,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            proposal = CostPricingProposalData.model_validate(data["proposal"])
            if proposal.id.lower() != object_id.lower():
                raise BackendProtocolError
            return proposal
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def list_cost_pricing_proposals(
        self,
        session_cookie: str,
        *,
        order_id: str | None = None,
        page: int = 1,
        limit: int = 50,
    ) -> CostPricingProposalHistoryResponse:
        params: dict[str, str | int] = {"page": page, "limit": limit}
        if order_id is not None:
            params["orderId"] = self._object_id(order_id)
        response = await self._request(
            "GET",
            "/api/cost-pricing-proposals",
            session_cookie,
            params=params,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposals", "pagination"}:
                raise BackendProtocolError
            return CostPricingProposalHistoryResponse.model_validate(data)
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def approve_cost_pricing_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
    ) -> CostPricingProposalData:
        return await self._decide_cost_pricing_proposal(
            session_cookie,
            proposal_id,
            action="approve",
            body={},
        )

    async def reject_cost_pricing_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
        *,
        reason: str | None = None,
    ) -> CostPricingProposalData:
        return await self._decide_cost_pricing_proposal(
            session_cookie,
            proposal_id,
            action="reject",
            body={"reason": reason} if reason else {},
        )

    async def _decide_cost_pricing_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
        *,
        action: str,
        body: dict[str, Any],
    ) -> CostPricingProposalData:
        object_id = self._object_id(proposal_id)
        response = await self._request(
            "POST",
            f"/api/cost-pricing-proposals/{object_id}/{action}",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            proposal = CostPricingProposalData.model_validate(data["proposal"])
            expected_state = "approved" if action == "approve" else "rejected"
            if proposal.id.lower() != object_id.lower() or proposal.state != expected_state:
                raise BackendProtocolError
            return proposal
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def create_quality_inspection(
        self,
        session_cookie: str,
        *,
        trace_id: UUID,
        inspection: dict[str, Any],
    ) -> QualityInspectionData:
        body = {"traceId": str(trace_id), **inspection}
        body["orderId"] = self._object_id(str(body["orderId"]))
        for field in ("workTaskId", "previousInspectionId"):
            if body.get(field):
                body[field] = self._object_id(str(body[field]))
        response = await self._request(
            "POST",
            "/api/quality-inspections",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"inspection"}:
                raise BackendProtocolError
            result = QualityInspectionData.model_validate(data["inspection"])
            if (
                result.trace_id != trace_id
                or result.order_id.lower() != body["orderId"].lower()
                or result.inspected_quantity != inspection["inspectedQuantity"]
                or result.accepted_quantity != inspection["acceptedQuantity"]
                or result.rejected_quantity != inspection["rejectedQuantity"]
            ):
                raise BackendProtocolError
            return result
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def get_quality_inspection(
        self,
        session_cookie: str,
        inspection_id: str,
    ) -> QualityInspectionData:
        object_id = self._object_id(inspection_id)
        response = await self._request(
            "GET",
            f"/api/quality-inspections/{object_id}",
            session_cookie,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"inspection"}:
                raise BackendProtocolError
            inspection = QualityInspectionData.model_validate(data["inspection"])
            if inspection.id.lower() != object_id.lower():
                raise BackendProtocolError
            return inspection
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def list_quality_inspections(
        self,
        session_cookie: str,
        order_id: str,
    ) -> QualityInspectionListResponse:
        object_id = self._object_id(order_id)
        response = await self._request(
            "GET",
            "/api/quality-inspections",
            session_cookie,
            params={"orderId": object_id},
        )
        try:
            return QualityInspectionListResponse.model_validate(self._json_object(response))
        except (TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def approve_quality_inspection(
        self,
        session_cookie: str,
        inspection_id: str,
    ) -> QualityInspectionData:
        return await self._decide_quality_inspection(
            session_cookie,
            inspection_id,
            action="approve",
            body={},
        )

    async def reject_quality_inspection(
        self,
        session_cookie: str,
        inspection_id: str,
        *,
        reason: str | None = None,
    ) -> QualityInspectionData:
        return await self._decide_quality_inspection(
            session_cookie,
            inspection_id,
            action="reject",
            body={"reason": reason} if reason else {},
        )

    async def _decide_quality_inspection(
        self,
        session_cookie: str,
        inspection_id: str,
        *,
        action: str,
        body: dict[str, Any],
    ) -> QualityInspectionData:
        object_id = self._object_id(inspection_id)
        response = await self._request(
            "POST",
            f"/api/quality-inspections/{object_id}/{action}",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"inspection"}:
                raise BackendProtocolError
            inspection = QualityInspectionData.model_validate(data["inspection"])
            expected_state = "approved" if action == "approve" else "rejected"
            if inspection.id.lower() != object_id.lower() or inspection.state != expected_state:
                raise BackendProtocolError
            return inspection
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def create_customer_receivable(
        self,
        session_cookie: str,
        *,
        trace_id: UUID,
        receivable: dict[str, Any],
    ) -> CustomerReceivableData:
        body = {
            "traceId": str(trace_id),
            "orderId": self._object_id(str(receivable["order_id"])),
            "invoiceReference": receivable["invoice_reference"],
            "amountDueMinor": receivable["amount_due_minor"],
            "currency": receivable["currency"],
        }
        response = await self._request(
            "POST",
            "/api/customer-receivables",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"receivable"}:
                raise BackendProtocolError
            result = CustomerReceivableData.model_validate(data["receivable"])
            if (
                result.trace_id != trace_id
                or result.order_id.lower() != body["orderId"].lower()
                or result.invoice_reference != receivable["invoice_reference"]
                or result.amount_due_minor != receivable["amount_due_minor"]
            ):
                raise BackendProtocolError
            return result
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def get_customer_receivable(
        self,
        session_cookie: str,
        receivable_id: str,
    ) -> CustomerReceivableData:
        object_id = self._object_id(receivable_id)
        response = await self._request(
            "GET",
            f"/api/customer-receivables/{object_id}",
            session_cookie,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"receivable"}:
                raise BackendProtocolError
            receivable = CustomerReceivableData.model_validate(data["receivable"])
            if receivable.id.lower() != object_id.lower():
                raise BackendProtocolError
            return receivable
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def record_customer_receipt(
        self,
        session_cookie: str,
        receivable_id: str,
        *,
        trace_id: UUID,
        receipt: dict[str, Any],
    ) -> CustomerReceivableData:
        object_id = self._object_id(receivable_id)
        body = {
            "traceId": str(trace_id),
            "amountMinor": receipt["amount_minor"],
            "currency": receipt["currency"],
            "paidAt": receipt["paid_at"],
            "paymentMethod": receipt["payment_method"],
            "transactionReference": receipt.get("transaction_reference"),
            "evidenceNote": receipt.get("evidence_note"),
        }
        response = await self._request(
            "POST",
            f"/api/customer-receivables/{object_id}/receipts",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"receivable"}:
                raise BackendProtocolError
            result = CustomerReceivableData.model_validate(data["receivable"])
            if result.id.lower() != object_id.lower() or not any(
                item.trace_id == trace_id for item in result.receipts
            ):
                raise BackendProtocolError
            return result
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def create_member_settlement_proposal(
        self,
        session_cookie: str,
        *,
        trace_id: UUID,
        proposal: dict[str, Any],
    ) -> MemberSettlementProposalData:
        body = {
            "traceId": str(trace_id),
            "memberId": self._object_id(str(proposal["member_id"])),
            "proposedAmountMinor": proposal["proposed_amount_minor"],
            "currency": proposal["currency"],
            "basisDescription": proposal["basis_description"],
            "completedTaskIds": [self._object_id(str(item)) for item in proposal.get("completed_task_ids", [])],
            "reworkTaskIds": [self._object_id(str(item)) for item in proposal.get("rework_task_ids", [])],
            "reworkTreatment": proposal.get("rework_treatment"),
        }
        response = await self._request(
            "POST",
            "/api/member-settlements",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            result = MemberSettlementProposalData.model_validate(data["proposal"])
            if (
                result.trace_id != trace_id
                or result.member.id.lower() != body["memberId"].lower()
                or result.proposed_amount_minor != proposal["proposed_amount_minor"]
            ):
                raise BackendProtocolError
            return result
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def get_member_settlement_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
    ) -> MemberSettlementProposalData:
        object_id = self._object_id(proposal_id)
        response = await self._request(
            "GET",
            f"/api/member-settlements/{object_id}",
            session_cookie,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            proposal = MemberSettlementProposalData.model_validate(data["proposal"])
            if proposal.id.lower() != object_id.lower():
                raise BackendProtocolError
            return proposal
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def approve_member_settlement_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
    ) -> MemberSettlementProposalData:
        return await self._decide_member_settlement_proposal(
            session_cookie,
            proposal_id,
            action="approve",
            body={},
        )

    async def reject_member_settlement_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
        *,
        reason: str | None = None,
    ) -> MemberSettlementProposalData:
        return await self._decide_member_settlement_proposal(
            session_cookie,
            proposal_id,
            action="reject",
            body={"reason": reason} if reason else {},
        )

    async def _decide_member_settlement_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
        *,
        action: str,
        body: dict[str, Any],
    ) -> MemberSettlementProposalData:
        object_id = self._object_id(proposal_id)
        response = await self._request(
            "POST",
            f"/api/member-settlements/{object_id}/{action}",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            proposal = MemberSettlementProposalData.model_validate(data["proposal"])
            expected_state = "approved" if action == "approve" else "rejected"
            if proposal.id.lower() != object_id.lower() or proposal.state != expected_state:
                raise BackendProtocolError
            return proposal
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error

    async def record_member_settlement_payment(
        self,
        session_cookie: str,
        proposal_id: str,
        *,
        trace_id: UUID,
        payment: dict[str, Any],
    ) -> MemberSettlementProposalData:
        object_id = self._object_id(proposal_id)
        body = {
            "traceId": str(trace_id),
            "amountMinor": payment["amount_minor"],
            "paidAt": payment["paid_at"],
            "paymentMethod": payment["payment_method"],
            "transactionReference": payment.get("transaction_reference"),
            "evidenceDescription": payment["evidence_description"],
        }
        response = await self._request(
            "POST",
            f"/api/member-settlements/{object_id}/payments",
            session_cookie,
            json_body=body,
        )
        try:
            data = self._json_object(response)
            if set(data) != {"proposal"}:
                raise BackendProtocolError
            proposal = MemberSettlementProposalData.model_validate(data["proposal"])
            if proposal.id.lower() != object_id.lower() or not any(
                item.trace_id == trace_id for item in proposal.payments
            ):
                raise BackendProtocolError
            return proposal
        except (KeyError, TypeError, ValueError, ValidationError) as error:
            raise BackendProtocolError from error


def get_backend_client() -> BackendClient:
    return BackendClient(settings=get_settings())
