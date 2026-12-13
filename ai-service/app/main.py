from __future__ import annotations

import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.routes.agents import router as agents_router
from app.api.routes.health import router as health_router
from app.config import get_settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger(__name__)


def create_app() -> FastAPI:
    settings = get_settings()
    application = FastAPI(
        title="SHG SAKHI AI Service",
        version="0.1.0",
        description="Authenticated, tenant-aware foundation for SHG AI workflows.",
    )
    application.state.settings = settings
    application.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.frontend_origin],
        allow_credentials=True,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type"],
    )
    application.include_router(health_router)
    application.include_router(agents_router, prefix="/api/v1")

    @application.exception_handler(RequestValidationError)
    async def validation_error_handler(
        request: Request,
        exception: RequestValidationError,
    ) -> JSONResponse:
        logger.info("Request validation failed: path=%s", request.url.path)
        errors = [
            {
                "location": [str(part) for part in error["loc"]],
                "message": error["msg"],
                "type": error["type"],
            }
            for error in exception.errors()
        ]
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "Request validation failed.",
                    "details": errors,
                }
            },
        )

    @application.exception_handler(HTTPException)
    async def http_error_handler(request: Request, exception: HTTPException) -> JSONResponse:
        if exception.status_code >= 500:
            logger.warning("HTTP service error: status=%s path=%s", exception.status_code, request.url.path)
        code = exception.detail.get("code", "HTTP_ERROR") if isinstance(exception.detail, dict) else "HTTP_ERROR"
        message = exception.detail.get("message", "The request could not be completed.") if isinstance(exception.detail, dict) else str(exception.detail)
        error_body = {"code": code, "message": message}
        if isinstance(exception.detail, dict):
            error_body.update({
                key: value
                for key, value in exception.detail.items()
                if key not in {"code", "message"}
            })
        return JSONResponse(
            status_code=exception.status_code,
            content={"error": error_body},
            headers=exception.headers,
        )

    @application.exception_handler(Exception)
    async def unexpected_error_handler(request: Request, exception: Exception) -> JSONResponse:
        logger.exception(
            "Unhandled AI service error: path=%s exception_type=%s",
            request.url.path,
            type(exception).__name__,
        )
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "INTERNAL_ERROR",
                    "message": "An unexpected service error occurred.",
                }
            },
        )

    return application


app = create_app()
