"""Object storage: local development disk, private Vercel Blob and legacy S3.

Keys look like `raw/<session>/<angle>/<uuid>.mp4` (uploads) and
`results/<job>/<name>` (outputs).
"""

import contextlib
import mimetypes
import re
import shutil
import tempfile
import time
import uuid
from functools import lru_cache
from pathlib import Path

import httpx

from . import config, providers

# Canonical format for upload keys produced by raw_key() and accepted by
# scan/job creation. Keep in sync with raw_key().
RAW_KEY = re.compile(
    r"^raw/(?P<token>[A-Za-z0-9_@.|-]+)/(?P<angle>[a-z0-9_-]+)/(?P<file>[a-f0-9]{32})\.mp4$"
)


def raw_key(session: str, angle: str) -> str:
    return f"raw/{session}/{angle}/{uuid.uuid4().hex}.mp4"


def result_key(job_id: str, name: str) -> str:
    return f"results/{job_id}/{name}"


class Local:
    name = "local"

    def __init__(self) -> None:
        self.root = (config.settings.data_dir / "objects").resolve()

    def path(self, key: str) -> Path:
        p = (self.root / key.lstrip("/")).resolve()
        if self.root not in p.parents:
            raise ValueError(f"bad storage key: {key}")
        return p

    def put(self, key: str, src: str) -> None:
        dest = self.path(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(src, dest)

    def exists(self, key: str) -> bool:
        return self.path(key).is_file()

    def size(self, key: str) -> int:
        return self.path(key).stat().st_size

    def delete(self, key: str) -> None:
        self.path(key).unlink(missing_ok=True)

    def delete_prefix(self, prefix: str) -> None:
        try:
            shutil.rmtree(self.path(prefix))
        except FileNotFoundError:
            pass

    @contextlib.contextmanager
    def local_copy(self, key: str):
        p = self.path(key)
        if not p.is_file():
            raise FileNotFoundError(key)
        yield str(p)

    def serve(self, key: str, expires_in: int = 3600) -> tuple[str, str]:
        p = self.path(key)
        if not p.is_file():
            raise FileNotFoundError(key)
        return "file", str(p)

    def upload_slot(self, key: str, mime: str, max_bytes: int) -> dict:
        return {"mode": "multipart", "scan_url": "/scan"}


class S3(Local):
    name = "s3"

    def __init__(self) -> None:
        super().__init__()
        import boto3

        s = config.settings
        self.bucket = s.s3_bucket
        self.client = boto3.client(
            "s3", region_name=s.s3_region or None, endpoint_url=s.s3_endpoint or None
        )

    def put(self, key: str, src: str) -> None:
        self.client.upload_file(src, self.bucket, key)
        Path(src).unlink(missing_ok=True)

    def exists(self, key: str) -> bool:
        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
            return True
        except Exception:  # noqa: BLE001
            return False

    def size(self, key: str) -> int:
        from botocore.exceptions import ClientError

        try:
            return int(
                self.client.head_object(Bucket=self.bucket, Key=key)["ContentLength"]
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") in {
                "404",
                "NoSuchKey",
                "NotFound",
            }:
                raise FileNotFoundError(key) from exc
            raise

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=key)

    def delete_prefix(self, prefix: str) -> None:
        pages = self.client.get_paginator("list_objects_v2")
        for listing in pages.paginate(Bucket=self.bucket, Prefix=prefix):
            for obj in listing.get("Contents", []):
                self.delete(obj["Key"])

    @contextlib.contextmanager
    def local_copy(self, key: str):
        tmp = tempfile.NamedTemporaryFile(suffix=Path(key).suffix, delete=False)  # noqa: SIM115
        tmp.close()
        try:
            self.client.download_file(self.bucket, key, tmp.name)
            yield tmp.name
        finally:
            Path(tmp.name).unlink(missing_ok=True)

    def serve(self, key: str, expires_in: int = 3600) -> tuple[str, str]:
        url = self.client.generate_presigned_url(
            "get_object",
            Params={"Bucket": self.bucket, "Key": key},
            ExpiresIn=expires_in,
        )
        return "url", url

    def upload_slot(self, key: str, mime: str, max_bytes: int) -> dict:
        post = self.client.generate_presigned_post(
            Bucket=self.bucket,
            Key=key,
            Fields={"Content-Type": mime},
            Conditions=[
                [
                    "content-length-range",
                    1,
                    min(max_bytes, config.settings.max_upload_bytes),
                ],
                {"Content-Type": mime},
            ],
            ExpiresIn=3600,
        )
        return {"mode": "presigned", "url": post["url"], "fields": post["fields"]}


@lru_cache(maxsize=1)
def blob_http() -> httpx.Client:
    return httpx.Client(
        limits=httpx.Limits(max_connections=12, max_keepalive_connections=6)
    )


class Blob:
    """Private Vercel Blob. The API signs grants; the engine streams bytes directly."""

    name = "blob"

    def __init__(self) -> None:
        if not config.settings.blob_signer_url or not config.settings.service_token:
            raise RuntimeError("Blob requires BLOB_SIGNER_URL and SERVICE_TOKEN")
        self.signer = config.settings.blob_signer_url.rstrip("/") + "/api/internal/blob"

    def control(self, operation: str, key: str, **options):
        for attempt in range(3):
            try:
                response = blob_http().post(
                    self.signer,
                    json={"operation": operation, "key": key, **options},
                    headers={"x-service-token": config.settings.service_token},
                    timeout=30,
                )
                if response.status_code == 404:
                    raise FileNotFoundError(key)
                response.raise_for_status()
                return response.json()
            except httpx.HTTPStatusError as exc:
                status = exc.response.status_code
                if status not in (429, 502, 503, 504) or attempt == 2:
                    raise RuntimeError(
                        f"Blob {operation} failed (HTTP {status})"
                    ) from None
            except httpx.TransportError:
                if attempt == 2:
                    raise RuntimeError(f"Blob {operation} transport failed") from None
            time.sleep(0.5 * (2**attempt))
        raise RuntimeError(f"Blob {operation} failed")

    def put(self, key: str, src: str) -> None:
        size = Path(src).stat().st_size
        mime = mimetypes.guess_type(key)[0] or "application/octet-stream"
        for attempt in range(3):
            url = self.control(
                "put", key, mime=mime, max_bytes=size, expires_in=3600, overwrite=True
            )["url"]
            try:
                with open(src, "rb") as source:
                    response = blob_http().put(
                        url,
                        content=source,
                        headers={"Content-Type": mime, "Content-Length": str(size)},
                        timeout=120,
                    )
                    response.raise_for_status()
                Path(src).unlink()
                return
            except httpx.HTTPStatusError as exc:
                status = exc.response.status_code
                if status not in (403, 429, 500, 502, 503, 504) or attempt == 2:
                    raise RuntimeError(f"Blob upload failed (HTTP {status})") from None
            except httpx.TransportError:
                if attempt == 2:
                    raise RuntimeError("Blob upload transport failed") from None
            time.sleep(0.5 * (2**attempt))

    def exists(self, key: str) -> bool:
        try:
            self.size(key)
            return True
        except FileNotFoundError:
            return False

    def size(self, key: str) -> int:
        return int(self.control("head", key)["size"])

    def delete(self, key: str) -> None:
        try:
            self.control("delete", key)
        except FileNotFoundError:
            pass

    def delete_prefix(self, prefix: str) -> None:
        self.control("delete_prefix", prefix.rstrip("/") + "/")

    @contextlib.contextmanager
    def local_copy(self, key: str):
        with tempfile.NamedTemporaryFile(suffix=Path(key).suffix) as tmp:
            for attempt in range(3):
                _, url = self.serve(key)
                try:
                    with blob_http().stream("GET", url, timeout=120) as response:
                        if response.status_code == 404:
                            raise FileNotFoundError(key)
                        response.raise_for_status()
                        for chunk in response.iter_bytes(1024 * 1024):
                            tmp.write(chunk)
                    tmp.flush()
                    break
                except httpx.HTTPStatusError as exc:
                    status = exc.response.status_code
                    if status not in (403, 429, 500, 502, 503, 504) or attempt == 2:
                        raise RuntimeError(
                            f"Blob download failed (HTTP {status})"
                        ) from None
                except httpx.TransportError:
                    if attempt == 2:
                        raise RuntimeError("Blob download transport failed") from None
                tmp.seek(0)
                tmp.truncate()
                time.sleep(0.5 * (2**attempt))
            yield tmp.name

    def serve(self, key: str, expires_in: int = 3600) -> tuple[str, str]:
        return "url", self.control("get", key, expires_in=expires_in)["url"]

    def upload_slot(self, key: str, mime: str, max_bytes: int) -> dict:
        url = self.control(
            "put",
            key,
            mime=mime,
            max_bytes=min(max_bytes, config.settings.max_upload_bytes),
            expires_in=3600,
            overwrite=False,
        )["url"]
        return {"mode": "presigned_put", "url": url, "headers": {"Content-Type": mime}}


def backend() -> providers.ObjectStore:
    name = config.settings.storage_backend
    if name == "blob":
        return Blob()
    if name == "s3":
        return S3()
    if name == "local":
        return Local()
    raise RuntimeError(f"Unknown storage backend: {name}")
