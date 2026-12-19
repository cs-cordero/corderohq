#!/usr/bin/env bash
# Deploy corderohq, or show what each stage runs. The code is in lambda/scripts/deploy.py. Run ./deploy.sh --help.
ROOT="$(cd "$(dirname "$0")" && pwd)"
exec uv run --quiet --project "$ROOT/lambda" python "$ROOT/lambda/scripts/deploy.py" "$@"
