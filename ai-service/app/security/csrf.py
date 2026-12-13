from fastapi import HTTPException, Request

from app.config import get_settings


async def require_frontend_origin(request: Request) -> None:
    if request.headers.get("origin") != get_settings().frontend_origin:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "ORIGIN_NOT_ALLOWED",
                "message": "Request origin is not allowed.",
            },
        )
