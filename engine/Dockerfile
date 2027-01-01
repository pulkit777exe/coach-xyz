# Debian slim: mediapipe and OpenCV ship glibc wheels. libegl1/libgles2 are
# needed by mediapipe's native bindings at the first detection, not at build.
FROM docker.io/library/python:3.12-slim-trixie

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg libgl1 libglib2.0-0 libegl1 libgles2 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-compile -r requirements.txt

# The pose model is baked into the image so the first request never waits on a download.
ARG POSE_MODEL=lite
ENV POSE_MODEL=${POSE_MODEL} POSE_MODEL_PATH=/app/models/pose_landmarker_${POSE_MODEL}.task
RUN mkdir -p /app/models && curl -fsSL -o "$POSE_MODEL_PATH" \
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${POSE_MODEL}/float16/latest/pose_landmarker_${POSE_MODEL}.task"

# A separate compact person detector prevents a partial pose from shrinking
# the athlete search region. Pin the official artifact and verify its digest.
ENV PERSON_MODEL_PATH=/app/models/efficientdet_lite0.tflite
RUN curl -fsSL -o "$PERSON_MODEL_PATH" \
    "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite" \
    && echo "0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb  $PERSON_MODEL_PATH" | sha256sum -c -

COPY . .
# Mount a persistent disk at /app/data: it holds the database, uploads and results.
ENV DATA_DIR=/app/data
RUN useradd --create-home --uid 10001 coachai && mkdir -p /app/data && chown -R coachai:coachai /app
USER coachai

EXPOSE 8001
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD python -c "import os,sys,urllib.request;port=os.environ.get('PORT','8001');sys.exit(0 if urllib.request.urlopen(f'http://127.0.0.1:{port}/health',timeout=3).status==200 else 1)"

# One uvicorn process per container. SQLite requires a single engine instance; shared PostgreSQL/S3 enables replicas.
# ENGINE_WORKERS controls local concurrency.
# Honor $PORT at runtime (Render injects it; defaults to 8001 for local/compose).
CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8001} --workers 1 --timeout-graceful-shutdown 30"]
