#!/usr/bin/with-contenv bashio
set -e

export DAILY_BRIEF_HOST="0.0.0.0"
export DAILY_BRIEF_PORT="8099"
export DAILY_BRIEF_DATA_DIR="/data"
export DAILY_BRIEF_DEFAULT_STORAGE="/share/daily-brief"

exec python3 -m app.main
