FROM python:3.12.8-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# Install required Linux shared libraries for MediaPipe (libGLESv2.so.2, EGL, GL, GLib)
# BEFORE installing Python dependencies, and verify they exist in the dynamic linker cache.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgles2 \
    libegl1 \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && ldconfig \
    && for lib in libGLESv2.so.2 libEGL.so.1 libGL.so.1 libglib-2.0.so.0; do \
         ldconfig -p | grep -q "$lib" || { echo "MISSING REQUIRED SYSTEM LIB: $lib"; exit 1; }; \
       done

WORKDIR /app

COPY backend/requirements.txt ./backend/requirements.txt

# Install FastAPI + ML + pinned MediaPipe (0.10.35), then replace GUI OpenCV
# cleanly with a single headless OpenCV package.
RUN pip install --upgrade pip && \
    pip install -r backend/requirements.txt && \
    pip uninstall -y opencv-contrib-python opencv-python opencv-python-headless || true && \
    pip install "opencv-contrib-python-headless>=4.5.0"

COPY config/ ./config/
COPY src/ ./src/
COPY models/ ./models/
COPY backend/ ./backend/

# Build-time verification:
# 1) Shared-library & libmediapipe.so ldd linkage check
# 2) Real MediaPipe FaceLandmarker + Random Forest startup verification
RUN python -m backend.runtime_check && \
    python -m backend.runtime_check --verify-ml

EXPOSE 8000

CMD ["sh", "-c", "python -m backend.runtime_check && uvicorn backend.app:app --host 0.0.0.0 --port ${PORT:-8000}"]
