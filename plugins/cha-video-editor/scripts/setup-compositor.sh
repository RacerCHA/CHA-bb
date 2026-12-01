#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ ! -x .comp-venv/bin/python ]; then "${PYTHON:-python3}" -m venv .comp-venv; fi
.comp-venv/bin/python -m pip install --only-binary=:all: opencv-python-headless==4.12.0.88
