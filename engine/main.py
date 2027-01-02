import asyncio
import hmac
import json
import logging
import os
import re
import shutil
import sys
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse

from core import (
    analysis_cache,
    artifacts,
    config,
    context,
    db,
    events,
    instance_lock,
    jobs,
    pose,
    postgres_state,
    sessions,
    telemetry,
)
from core.errors import EngineError
from routes import chat, legacy, scan
from routes import jobs as job_routes

log = logging.getLogger("engine")
STARTED = time.time()


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "ts": round(record.created, 3),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            **context.log_fields(),
        }
        if record.exc_info:
            entry["exception"] = self.formatException(record.exc_info)
        return json.dumps(entry)


def setup_logging() -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(config.settings.log_level)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    # Uvicorn access logs include raw URLs, including scan-session capabilities.
    # Request metrics and slow-request logs use matched route templates.
    logging.getLogger("uvicorn.access").disabled = True


async def _maintenance_call(sweep, **kwargs):
    # Cancellation of to_thread does not stop the underlying database/storage work.
    # Keep the data-directory lock until the current sweep actually exits.
    task = asyncio.create_task(asyncio.to_thread(sweep, **kwargs))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await task
        raise


async def maintenance() -> None:
    artifact_cursor = 0
    while True:
        await asyncio.sleep(600)
        mode = os.getenv("ENGINE_RETENTION_MODE", "apply")
        if mode == "disabled":
            continue
        preview = mode != "apply"
        for sweep in (
            sessions.expire,
            jobs.purge,
            sessions.purge_uploads,
            sessions.purge_upload_intents,
            analysis_cache.prune,
            artifacts.reconcile,
            artifacts.purge_attempts,
        ):
            try:
                if sweep is artifacts.reconcile:
                    outcome = await _maintenance_call(sweep, preview=preview, after_id=artifact_cursor)
                    artifact_cursor = outcome["next_after_id"]
                else:
                    outcome = await _maintenance_call(sweep, preview=preview)
                count = outcome.get("checked", 0) if isinstance(outcome, dict) else outcome
                log.info(
                    "maintenance %s.%s mode=%s count=%s",
                    sweep.__module__,
                    sweep.__name__,
                    "preview" if preview else "apply",
                    count,
                )
            except Exception:
                log.exception("maintenance failed: %s", sweep.__module__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        import static_ffmpeg

        static_ffmpeg.add_paths(weak=True)
    except Exception:  # noqa: S110, BLE001
        pass
    s = config.settings
    setup_logging()
    if s.production and not s.service_token:
        raise RuntimeError(
            "ENVIRONMENT=production requires SERVICE_TOKEN; refusing to start unauthenticated."
        )
    if s.production and "*" in s.cors_origins:
        raise RuntimeError(
            "ENVIRONMENT=production forbids wildcard CORS origins; set SERVER_URL explicitly."
        )
    if s.storage_backend not in ("local", "blob", "s3"):
        raise RuntimeError("Unknown STORAGE_BACKEND")
    if s.storage_backend == "blob" and (not s.blob_signer_url or not s.service_token):
        raise RuntimeError("Blob requires BLOB_SIGNER_URL and SERVICE_TOKEN")
    try:
        instance_lock.acquire(s.data_dir)
    except instance_lock.InstanceLockError as exc:
        raise RuntimeError(str(exc)) from exc
    dispatcher = None
    sweeper = None
    try:
        if s.sentry_dsn:
            import sentry_sdk

            sentry_sdk.init(
                dsn=s.sentry_dsn,
                environment=s.env,
                release=f"engine@{config.ENGINE_VERSION}",
            )
        db.initialize()
        dispatcher = events.Dispatcher()
        dispatcher.start()
        resumed = jobs.recover()
        jobs.start_scheduler()
        sweeper = asyncio.create_task(maintenance())
        log.info(
            "engine %s ready (storage=%s, workers=%s, resumed=%s)",
            config.ENGINE_VERSION,
            s.storage_backend,
            s.workers,
            resumed,
        )
        yield
    finally:
        if sweeper is not None:
            sweeper.cancel()
            try:
                await sweeper
            except asyncio.CancelledError:
                pass
        await asyncio.to_thread(jobs.shutdown)
        if dispatcher is not None:
            await asyncio.to_thread(dispatcher.stop)
        postgres_state.close()
        instance_lock.release()


app = FastAPI(
    title="CoachAI Engine",
    version=config.ENGINE_VERSION,
    lifespan=lifespan,
    # The docs UI and the OpenAPI schema describe the whole route surface.
    # They are development aids only; production instances serve neither.
    docs_url=None if config.settings.production else "/docs",
    redoc_url=None if config.settings.production else "/redoc",
    openapi_url=None if config.settings.production else "/openapi.json",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(config.settings.cors_origins),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=[
        "x-service-token",
        "x-verified-auth0-id",
        "x-request-id",
        "content-type",
        "authorization",
    ],
)


@app.middleware("http")
async def guard(request: Request, call_next):
    proposed = request.headers.get("x-request-id", "").strip()
    request_id = proposed if re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", proposed) else uuid.uuid4().hex
    token = context.set_request_id(request_id)
    began = time.perf_counter()
    route_label = "/:unmatched"
    status_code = 500
    try:
        token_value = config.settings.service_token
        accepted_tokens = [
            secret
            for secret in dict.fromkeys(
                (token_value, config.settings.service_token_previous)
            )
            if secret
        ]
        if (
            token_value
            and request.url.path != "/health"
            and not any(
                hmac.compare_digest(
                    request.headers.get("x-service-token", ""), accepted
                )
                for accepted in accepted_tokens
            )
        ):
            status_code = 403
            response = JSONResponse(
                {
                    "code": "FORBIDDEN",
                    "message": "Invalid service credentials",
                    "layer": "engine",
                    "retryable": False,
                },
                status_code=403,
            )
            response.headers["X-Request-Id"] = request_id
            response.headers["X-Content-Type-Options"] = "nosniff"
            response.headers["X-Frame-Options"] = "DENY"
            response.headers["Referrer-Policy"] = "no-referrer"
            response.headers["Cache-Control"] = "no-store"
            return response
        response = await call_next(request)
        status_code = response.status_code
        route_spec = request.scope.get("route")
        route_label = getattr(route_spec, "path", None) or route_label
        response.headers["X-Request-Id"] = request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = response.headers.get(
            "Cache-Control", "no-store"
        )
        took = (time.perf_counter() - began) * 1000
        response.headers["X-Response-Time"] = f"{took:.0f}ms"
        if took > 2000 and "text/event-stream" not in response.headers.get(
            "content-type", ""
        ):
            log.warning(
                "slow request %s %s %.0fms", request.method, route_label, took
            )
        return response
    finally:
        took = (time.perf_counter() - began) * 1000
        telemetry.record_http_request(request.method, route_label, status_code, took)
        context.reset_request_id(token)


@app.exception_handler(EngineError)
async def engine_error(_, exc: EngineError):
    return JSONResponse(exc.to_dict(), status_code=exc.status)


@app.exception_handler(RequestValidationError)
async def invalid_request(_, exc: RequestValidationError):
    return JSONResponse(
        {
            "code": "INVALID_REQUEST",
            "message": "Invalid request format.",
            "layer": "engine",
            "retryable": False,
        },
        status_code=400,
    )


@app.exception_handler(Exception)
async def unexpected(_, exc: Exception):
    log.exception("unhandled error")
    return JSONResponse(
        {
            "code": "INTERNAL_ERROR",
            "message": "An unexpected error occurred.",
            "layer": "engine",
            "retryable": True,
        },
        status_code=500,
    )


@app.get("/health")
def health():
    return {
        "status": "ok",
        "uptime": round(time.time() - STARTED, 1),
        "version": config.ENGINE_VERSION,
    }


@app.get("/health/deep")
def health_deep():
    from core import llm

    state_ready = True
    pending = None
    try:
        pending = db.one(
            "SELECT COUNT(*) AS n FROM jobs WHERE state IN ('queued','running')"
        )["n"]
    except Exception:
        state_ready = False
        log.exception("engine execution state readiness check failed")
    model_ready = pose.model_path().is_file()
    workspace_ready = (
        os.access(config.settings.data_dir, os.W_OK)
        and shutil.disk_usage(config.settings.data_dir).free
        >= config.settings.max_upload_bytes
    )
    ready = model_ready and workspace_ready and state_ready
    return JSONResponse(
        {
            "status": "ok" if ready else "unhealthy",
            "pose_model": model_ready,
            "workspace_ready": workspace_ready,
            "state_ready": state_ready,
            "state_backend": "postgres" if postgres_state.enabled() else "sqlite",
            "gemini_key": bool(config.settings.gemini_key),
            "gemini_models_blocked": sorted(
                m for m, until in llm._blocked.items() if until > time.monotonic()
            ),
            "jobs_active": pending,
            "workers": config.settings.workers,
            "storage": config.settings.storage_backend,
        },
        status_code=200 if ready else 503,
    )


@app.get("/metrics")
def metrics_endpoint():
    state_ready = True
    try:
        counts = {
            row["state"]: row["n"]
            for row in db.rows("SELECT state, count(*) AS n FROM jobs GROUP BY state")
        }
        expired = (
            db.one("SELECT count(*) AS n FROM jobs WHERE state='running' AND (lease_until IS NULL OR lease_until <= extract(epoch from clock_timestamp()))")["n"]
            if postgres_state.enabled()
            else 0
        )
        for state in ("queued", "running", "completed", "failed", "cancelled"):
            telemetry.set_gauge("coachxyz_engine_jobs", float(counts.get(state, 0)), {"state": state}, "Engine jobs by state")
        telemetry.set_gauge("coachxyz_engine_expired_leases", float(expired), help_text="Expired running execution leases")
    except Exception:
        state_ready = False
        log.exception("engine execution state metrics unavailable")
    telemetry.set_gauge("coachxyz_engine_state_ready", float(state_ready), help_text="Execution state readable during scrape")
    return PlainTextResponse(
        telemetry.render(),
        media_type="text/plain; version=0.0.4; charset=utf-8",
    )


app.include_router(scan.router)
app.include_router(job_routes.router)
app.include_router(legacy.router)
app.include_router(chat.router)

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=8001)
