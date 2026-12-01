#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ ! -x .otio-venv/bin/python ]; then
  if [ -n "${PYTHON:-}" ]; then
    interpreter="$PYTHON"
  elif command -v python3.11 >/dev/null 2>&1; then
    interpreter=python3.11
  else
    interpreter=python3
  fi
  "$interpreter" -m venv .otio-venv
fi
.otio-venv/bin/python -m pip install --disable-pip-version-check opentimelineio==0.18.1 otio-fcp-adapter==1.0.0
.otio-venv/bin/python -c 'import opentimelineio as otio; assert {"otio_json","fcp_xml"}.issubset(otio.adapters.available_adapter_names())'
