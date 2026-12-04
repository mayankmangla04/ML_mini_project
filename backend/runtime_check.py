"""
backend/runtime_check.py
========================
Verifies required native shared libraries (on Linux), libmediapipe.so linkage,
model asset availability, and ML/MediaPipe initialization.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import platform
from pathlib import Path
from typing import Any, Dict

LINUX_REQUIRED_SHARED_LIBS = (
    ("GLESv2", "libGLESv2.so.2"),
    ("EGL", "libEGL.so.1"),
    ("GL", "libGL.so.1"),
    ("glib-2.0", "libglib-2.0.so.0"),
)


def inspect_runtime_libraries() -> Dict[str, Any]:
    """
    Inspects system shared libraries needed by MediaPipe / OpenCV on Linux.
    On non-Linux platforms (e.g., Windows local dev), reports platform info
    without requiring Linux .so files.
    """
    system_name = platform.system()
    if system_name != "Linux":
        return {
            "platform": system_name,
            "checked": False,
            "reason": "Linux .so checks skipped on non-Linux host.",
            "all_loaded": True,
            "libraries": {},
        }

    results: Dict[str, Any] = {}
    all_loaded = True
    for short_name, soname in LINUX_REQUIRED_SHARED_LIBS:
        resolved = ctypes.util.find_library(short_name)
        loaded = False
        error = None
        try:
            ctypes.CDLL(soname)
            loaded = True
        except OSError as exc:
            error = str(exc)
            all_loaded = False

        results[soname] = {
            "find_library": resolved,
            "loaded": loaded,
            "error": error,
        }

    return {
        "platform": system_name,
        "checked": True,
        "all_loaded": all_loaded,
        "libraries": results,
    }


def verify_startup_environment() -> None:
    """
    Verifies required model files and Linux shared library linkage without
    prematurely dlopen-ing libmediapipe.so outside MediaPipe's own bindings.
    """
    project_root = Path(__file__).resolve().parent.parent
    required_assets = [
        project_root / "models" / "face_landmarker.task",
        project_root / "models" / "fatigue_binary_model.joblib",
        project_root / "models" / "model_metadata.json",
    ]
    missing_assets = [str(path) for path in required_assets if not path.exists()]
    if missing_assets:
        raise RuntimeError(f"Missing required model assets: {missing_assets}")

    lib_report = inspect_runtime_libraries()
    print(
        f"[runtime_check] platform={lib_report['platform']} "
        f"python={platform.python_version()} all_loaded={lib_report['all_loaded']}"
    )
    if lib_report["checked"]:
        for soname, info in lib_report["libraries"].items():
            status = "OK" if info["loaded"] else f"MISSING ({info['error']})"
            print(f"[runtime_check] {soname}: {status} (resolved={info['find_library']})")
        if not lib_report["all_loaded"]:
            raise OSError(
                "One or more required Linux shared libraries failed to load. "
                "Ensure libgles2, libegl1, libgl1, and libglib2.0-0 are installed."
            )

        import importlib.resources as resources
        import subprocess

        mp_lib = str(resources.files("mediapipe.tasks.c") / "libmediapipe.so")
        ldd_output = subprocess.check_output(["ldd", mp_lib], text=True)
        missing = [line.strip() for line in ldd_output.splitlines() if "not found" in line]
        if missing:
            raise OSError(f"Unresolved shared libraries for {mp_lib}: {missing}\n{ldd_output}")
        print(f"[runtime_check] ldd check passed for {mp_lib}")


def verify_ml_and_linkage() -> None:
    """
    Runs shared-library verification followed by real MediaPipe FaceLandmarker
    and Random Forest initialization + synthetic inference verification.
    """
    verify_startup_environment()

    import numpy as np
    from backend.session_manager import SharedMLResources

    resources_obj = SharedMLResources()
    report = resources_obj.compatibility_report
    print(f"[runtime_check] SharedMLResources self-test: {report}")

    if resources_obj.face_detector is None:
        raise RuntimeError("FaceDetector failed to initialize.")
    if not report.get("model_loaded") or not report.get("self_test_passed"):
        raise RuntimeError(f"Model compatibility self-test failed: {report}")

    # Exercise FaceLandmarker.detect() on a blank BGR frame to confirm CPU execution works end-to-end
    probe_frame = np.zeros((240, 320, 3), dtype=np.uint8)
    faces = resources_obj.detect_faces(probe_frame)
    print(f"[runtime_check] FaceLandmarker probe inference OK (faces={len(faces)})")


if __name__ == "__main__":
    import sys

    if "--verify-ml" in sys.argv[1:]:
        verify_ml_and_linkage()
    else:
        verify_startup_environment()
