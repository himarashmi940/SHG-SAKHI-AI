from __future__ import annotations

from typing import Annotated

from fastapi import Depends, HTTPException, Request

from app.config import get_settings
from app.security.identity import VerifiedIdentity
from app.tools.backend_client import (
    BackendAuthenticationError,
    BackendClient,
    BackendUnavailableError,
    get_backend_client,
)


async def get_verified_identity(
    request: Request,
    backend: Annotated[BackendClient, Depends(get_backend_client)],
) -> VerifiedIdentity:
    cookie_name = get_settings().backend_session_cookie_name
    session_cookie = request.cookies.get(cookie_name)
    if not session_cookie:
        raise HTTPException(
            status_code=401,
            detail={"code": "AUTHENTICATION_REQUIRED", "message": "A valid backend session is required."},
        )

    try:
        return await backend.verify_session(session_cookie)
    except BackendAuthenticationError:
        raise HTTPException(
            status_code=401,
            detail={"code": "INVALID_SESSION", "message": "The backend rejected this session."},
        ) from None
    except BackendUnavailableError:
        raise HTTPException(
            status_code=503,
            detail={"code": "IDENTITY_VERIFICATION_UNAVAILABLE", "message": "The main backend could not verify this session."},
        ) from None
