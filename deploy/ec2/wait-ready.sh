#!/bin/bash
# Waits until the models on the GPU boxes answer real moves, then prints one test
# move from each. Reports setup errors from the boxes' boot logs as they appear.
# Run after launch.sh:   deploy/ec2/wait-ready.sh [max-minutes]   (default 25 classic, 45 december)
#
# "Healthy" isn't enough: Strands Decider compiles its GPU kernels on the first
# real request, which took over 30 seconds, longer than the arena's timeout. So
# each model gets warm-up moves (with a long timeout) before it counts as ready.
#
# It waits for every *_BASE_URL that is set in .env, so it works after the main box,
# the E4B fallback box (LINEUP=december-e4b), or both. The ones left unset are skipped.
set -uo pipefail
source "$(dirname "$0")/common.sh"
get() { env_get "$1"; }
# The console-output calls below need credentials; dry-run-only commands do not.
load_aws_credentials

# Both boxes report their progress; either may be the only one running.
IDS=()
for v in EC2_INSTANCE_ID EC2_E4B_ID; do
  i=$(get "$v")
  [ -n "$i" ] && IDS+=("$i")
done
[ ${#IDS[@]} -gt 0 ] || { echo "No EC2_INSTANCE_ID in .env; run deploy/ec2/launch.sh first." >&2; exit 1; }

# The December box serves five models on one GPU, so it needs longer to warm up than
# the classic pair. Only december sets LAYA05_BASE_URL; a bare E4B fallback box warms
# up one model of its own, which the classic 25 minutes covers.
DEFAULT_LIMIT=25
[ -n "$(get LAYA05_BASE_URL)" ] && DEFAULT_LIMIT=45
LIMIT=$(( ${1:-$DEFAULT_LIMIT} * 60 ))

# Short name → the .env address/key and the models.json id. The December box sets five
# addresses; the classic box only two, and the ones left unset are skipped, so the same
# loop serves both line-ups and the E4B fallback.
declare -A BASE=(
  [laya]=LAYA_BASE_URL [laya05]=LAYA05_BASE_URL
  [strands]=STRANDS_BASE_URL [strands-e2b]=STRANDS_E2B_BASE_URL
  [strands-e4b]=STRANDS_E4B_BASE_URL
)
declare -A KEYVAR=([laya]=LAYA_API_KEY [laya05]=LAYA05_API_KEY)
declare -A MODEL=(
  [laya]=live-laya [laya05]=live-laya-05
  [strands]=live-strands [strands-e2b]=live-strands-e2b
  [strands-e4b]=live-strands-e4b
)
declare -A URL=() AUTH=() READY=()
for m in "${!BASE[@]}"; do
  u=$(get "${BASE[$m]}")
  [ -z "$u" ] && continue
  URL[$m]=$u
  AUTH[$m]=""
  [ -n "${KEYVAR[$m]:-}" ] && AUTH[$m]=$(get "${KEYVAR[$m]}")
done
[ ${#URL[@]} -gt 0 ] || { echo "No model addresses in .env; run deploy/ec2/launch.sh first." >&2; exit 1; }

# A real move, exactly as the arena sends it, for each model.
body() { bun -e "
  const { models } = await import('./server/sources.ts');
  const { decisionBody } = await import('./server/adapters/decision.ts');
  const { sampleRequest } = await import('./server/sample.ts');
  console.log(JSON.stringify(decisionBody(models.resolve('$1'), sampleRequest())));"; }

start=$(date +%s)
seen=""
while :; do
  t=$(( $(date +%s) - start ))
  for m in "${!URL[@]}"; do
    [ -n "${READY[$m]:-}" ] && continue
    curl -sf -m 5 "${URL[$m]}/health" >/dev/null || continue
    echo "[$t s] $m is up; warming up with real moves (the first can take a minute)..."
    req=$(body "${MODEL[$m]}")
    ok=0
    for i in 1 2 3; do
      code=$(curl -s -o /dev/null -w '%{http_code} %{time_total}' -m 300 -X POST "${URL[$m]}/v1/systemone" \
        -H 'Content-Type: application/json' ${AUTH[$m]:+-H "Authorization: Bearer ${AUTH[$m]}"} -d "$req")
      echo "  warm-up move $i: HTTP ${code% *} in ${code#* }s"
      [ "${code% *}" = 200 ] && ok=1
    done
    [ $ok = 1 ] && READY[$m]=1 || echo "  $m answered with errors; see above."
  done
  [ ${#READY[@]} -eq ${#URL[@]} ] && break

  # Setup progress and errors from the boot log (shown once each). Each box has its own.
  log=""
  for id in "${IDS[@]}"; do
    log+=$(aws ec2 get-console-output --instance-id "$id" --latest --output text 2>/dev/null |
      grep -aE "STARTED|SETUP DONE|SETUP FAILED|Traceback|[Ee]rror:|ERROR|No such|not found|Failed to|failed" | grep -avE "SSM Agent|RequestManagedInstanceRoleToken" | sed 's/^\[ *[0-9.]*\] cloud-init\[[0-9]*\]: //')
    log+=$'\n'
  done
  new=$(comm -13 <(sort <<<"$seen") <(sort <<<"$log"))
  [ -n "$new" ] && echo "$new" | sed "s/^/[$t s] box: /"
  seen=$(printf '%s\n%s' "$seen" "$log")

  if [ $t -ge $LIMIT ]; then
    ready="${!READY[*]}"
    debug=""
    for v in EC2_IP EC2_E4B_IP; do [ -n "$(get "$v")" ] && debug+=" $(get "$v")"; done
    echo "Gave up after $(( LIMIT / 60 )) minutes. Ready: ${ready:-none}. Debug: ssh -i .ec2-key.pem ubuntu@${debug# }" >&2
    exit 1
  fi
  sleep 20
done

served=()
for m in "${!URL[@]}"; do served+=("${MODEL[$m]}"); done
echo "Ready after $(( ($(date +%s) - start) / 60 )) min: ${!URL[*]}. Test moves through the arena's own adapters:"
bun scripts/smoke.ts "${served[@]}" -n 3
ends=""
[ -n "$(get EC2_ENDS_AT)" ] && ends+=" The main box deletes itself at $(get EC2_ENDS_AT)."
[ -n "$(get EC2_E4B_ENDS_AT)" ] && ends+=" The E4B fallback deletes itself at $(get EC2_E4B_ENDS_AT)."
echo "Restart bun dev so the page uses the new address.${ends}"
