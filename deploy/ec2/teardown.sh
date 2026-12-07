#!/bin/bash
# Terminates a GPU box, deletes its firewall rule and SSH key, then clears its settings
# from .env. Safe to run after the box has already deleted itself (it cleans up what is
# left).
#
#   deploy/ec2/teardown.sh                       the main box (classic or December)
#   LINEUP=december-e4b deploy/ec2/teardown.sh   only the E4B fallback box
#
# The two boxes are named per AWS user with distinct suffixes (read common.sh), so
# tearing one down never touches the other.
set -euo pipefail
source "$(dirname "$0")/common.sh"

LINEUP=${LINEUP:-classic}
case $LINEUP in
  december-e4b)
    KEY_FILE=.ec2-e4b-key.pem
    owner_name e4b
    ;;
  classic | december)
    KEY_FILE=.ec2-key.pem
    owner_name
    ;;
  *)
    echo "LINEUP must be classic, december, or december-e4b, got '$LINEUP'." >&2
    exit 1
    ;;
esac

IDS=$(aws ec2 describe-instances --filters Name=tag:Name,Values=$NAME Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].InstanceId' --output text)
if [ -n "$IDS" ]; then
  aws ec2 terminate-instances --instance-ids $IDS >/dev/null
  aws ec2 wait instance-terminated --instance-ids $IDS
  echo "Terminated $IDS"
fi
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=$NAME --query 'SecurityGroups[0].GroupId' --output text)
[ "$SG" != "None" ] && aws ec2 delete-security-group --group-id "$SG" >/dev/null && echo "Deleted firewall $SG"
aws ec2 delete-key-pair --key-name $NAME >/dev/null 2>&1 && rm -f "$KEY_FILE" && echo "Deleted SSH key $NAME"

if [ "$LINEUP" = december-e4b ]; then
  # Only the fallback box goes: drop its metadata and its E4B address. The main box's
  # LAYA/STRANDS settings stay in .env.
  sed -i -E "/^($(e4b_ec2_env_keys | paste -sd'|')|STRANDS_E4B_BASE_URL)=/d" .env
  echo "Cleared the E4B fallback settings from .env"
else
  sed -i -E "/^($(main_box_env_keys | paste -sd'|'))=/d" .env
  echo "Cleared the self-hosted model settings from .env"
  # The E4B fallback is a separate box with its own settings; do not delete those here,
  # but say so if one is recorded.
  if [ -n "$(env_get EC2_E4B_ID)" ]; then
    echo "An E4B fallback box is still recorded in .env; remove it with: LINEUP=december-e4b deploy/ec2/teardown.sh"
  fi
fi
