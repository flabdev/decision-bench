#!/bin/bash
# Boot script for the self-hosted decision models. launch.sh fills in the
# double-underscore placeholders; keys are never committed. Each model runs under
# systemd with its own CUDA_VISIBLE_DEVICES.
set -euxo pipefail
exec > >(tee /var/log/jev-setup.log) 2>&1

# Safety net: the instance is launched with shutdown behaviour "terminate".
shutdown -h +__SHUTDOWN_MINUTES__

curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh

unit() { # name, description, workdir, command, environment lines, extra After= units
  # The extra After= units order GPU 0's five servers: Laya and Strands v1 come up
  # first, then E2B, and E4B last so that E4B is the one that fails if GPU memory
  # runs out. Otherwise they would all load their checkpoints at the same instant.
  cat > "/etc/systemd/system/$1.service" <<UNIT
[Unit]
Description=$2
After=network-online.target${6:+ $6}

[Service]
WorkingDirectory=$3
$5
ExecStart=$4
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now "$1"
}

laya_install() { # directory, version
  mkdir -p "$1" && cd "$1"
  uv venv --python 3.12 .venv
  uv pip install --python .venv torch --index-url https://download.pytorch.org/whl/cu128
  uv pip install --python .venv "laya[serve]==$2"
}

laya_start() { # systemd name, directory, port, api key, gpu, extra After= units
  unit "$1" "Laya decision server $2" "$2" "$2/.venv/bin/laya-serve" \
    "Environment=LAYA_HOST=0.0.0.0 LAYA_PORT=$3 LAYA_DEVICE=cuda LAYA_API_KEY=$4 LAYA_CUDA_AMP=fp16 LAYA_PRELOAD=1 LAYA_MODELS=typed-decisions LAYA_IDLE_UNLOAD_SECONDS=0 LAYA_MAX_TOKEN_BUDGET=8192 HF_HOME=$2/hf
Environment=CUDA_VISIBLE_DEVICES=$5" "${6:-}"
  echo "$1 STARTED"
}

strands_install() { # directory, commit
  mkdir -p "$1" && cd "$1"
  uv venv --python 3.12 .venv
  uv pip install --python .venv torch --index-url https://download.pytorch.org/whl/cu128
  uv pip install --python .venv "strands-decider[cuda] @ git+https://github.com/strands-labs/strands-decider@$2"
}

strands_start() { # systemd name, directory, model, port, gpu visibility, extra args, extra After= units
  # --strict-window was removed by the v2 commit, so it is passed in the extra args
  # (v1 only) rather than baked in here.
  unit "$1" "AWS Strands Decider decision server $3" "$2" \
    "$2/.venv/bin/strands-decider serve $3 --host 0.0.0.0 --port $4 --device cuda $6" \
    "Environment=HF_HOME=$2/hf
Environment=CUDA_VISIBLE_DEVICES=$5" "${7:-}"
  echo "$1 STARTED"
}

if [ "__LINEUP__" = december ]; then
  # All five models share GPU 0, the box's single L40S. Each gets a separate process
  # and virtualenv; the v2 servers share the commit-pinned environment.
  laya_install /opt/laya __LAYA_VERSION__ & p_laya=$!
  laya_install /opt/laya05 __LAYA05_VERSION__ & p_laya05=$!
  strands_install /opt/strands __STRANDS_COMMIT__ & p_strands=$!
  strands_install /opt/strands-v2 __STRANDS_V2_COMMIT__ & p_v2=$!
  failed=""
  for pair in "laya:$p_laya" "laya05:$p_laya05" "strands:$p_strands" "strands-v2:$p_v2"; do
    wait "${pair#*:}" || failed="$failed ${pair%%:*}"
  done
  if [ -n "$failed" ]; then echo "SETUP FAILED:$failed"; exit 1; fi

  { set +x; } 2>/dev/null # API keys must not appear in the console log.
  # GPU 0 carries all five. Laya and Strands v1 start first, then E2B, then E4B, so
  # the last to load its checkpoint is E4B: if the L40S runs out of memory, it is
  # E4B that fails (launch the E4B fallback box, LINEUP=december-e4b, if that happens).
  laya_start laya /opt/laya 8000 __LAYA_KEY__ 0 & p_laya=$!
  laya_start laya05 /opt/laya05 8010 __LAYA05_KEY__ 0 & p_laya05=$!
  strands_start strands /opt/strands __STRANDS_MODEL__ 8001 0 "--strict-window" & p_strands=$!
  strands_start strands-e2b /opt/strands-v2 __STRANDS_E2B_MODEL__ 8002 0 "" "laya.service laya05.service strands.service" & p_e2b=$!
  strands_start strands-e4b /opt/strands-v2 __STRANDS_E4B_MODEL__ 8003 0 "" "laya.service laya05.service strands.service strands-e2b.service" & p_e4b=$!
  set -x
  failed=""
  for pair in "laya:$p_laya" "laya05:$p_laya05" "strands:$p_strands" "strands-e2b:$p_e2b" "strands-e4b:$p_e4b"; do
    wait "${pair#*:}" || failed="$failed ${pair%%:*}"
  done
  if [ -n "$failed" ]; then echo "SETUP FAILED:$failed"; else echo "SETUP DONE"; fi
elif [ "__LINEUP__" = december-e4b ]; then
  # The fallback box: just Strands v2 E4B on GPU 0, for when it does not fit next to
  # the other December models. It shares the v2 commit-pinned environment.
  strands_install /opt/strands-v2 __STRANDS_V2_COMMIT__
  strands_start strands-e4b /opt/strands-v2 __STRANDS_E4B_MODEL__ 8003 0 "" & p_e4b=$!
  wait "$p_e4b" && echo "SETUP DONE" || echo "SETUP FAILED: strands-e4b"
else
  # Classic g5.xlarge compatibility path, intentionally keeps the old v1 setup.
  pids=()
  if [ "__WITH_LAYA__" = 1 ]; then
    laya_install /opt/laya __LAYA_VERSION__ & pids+=("laya:$!")
  fi
  strands_install /opt/strands __STRANDS_COMMIT__ & pids+=("strands:$!")
  failed=""
  for p in "${pids[@]}"; do wait "${p#*:}" || failed="$failed ${p%%:*}"; done
  if [ -n "$failed" ]; then echo "SETUP FAILED:$failed"; exit 1; fi

  if [ "__WITH_LAYA__" = 1 ]; then
    { set +x; } 2>/dev/null
    laya_start laya /opt/laya 8000 __LAYA_KEY__ 0 & p_laya=$!
    set -x
  fi
  strands_start strands /opt/strands __STRANDS_MODEL__ 8001 0 "--strict-window" & p_strands=$!
  wait "$p_strands" || { echo "SETUP FAILED: strands"; exit 1; }
  if [ "__WITH_LAYA__" = 1 ]; then
    wait "$p_laya" || { echo "SETUP FAILED: laya"; exit 1; }
  fi
  echo "SETUP DONE"
fi
