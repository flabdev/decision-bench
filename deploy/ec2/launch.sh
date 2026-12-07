#!/bin/bash
# Launches the GPU box for the self-hosted decision models and writes the connection
# settings into .env. Then run deploy/ec2/wait-ready.sh, which waits for every server,
# warms them up and reports any setup error. Tear down with teardown.sh.
#
#   deploy/ec2/launch.sh [shutdown-minutes]     default 60 (classic), 300 (December)
#   WITH_LAYA=0 deploy/ec2/launch.sh            classic: Strands Decider only
#   LINEUP=december deploy/ec2/launch.sh        five models on one g6e.xlarge
#   LINEUP=december-e4b deploy/ec2/launch.sh    E4B fallback on its own g6e.xlarge
#   deploy/ec2/launch.sh --dry-run              print the box and its boot script, create nothing
#
# LINEUP=classic (default) is the original g5.xlarge (NVIDIA A10G, 24 GB, about
# $1/hour on demand in us-east-1): Laya 0.4.8 and Strands Decider 2B v1. Strands
# runs in bf16 with Triton kernels, which need an Ampere or newer GPU, so the
# cheaper T4 (g4dn) only works for Laya.
#
# LINEUP=december serves five open-source models on one g6e.xlarge (1 x NVIDIA L40S
# 48 GB, about $1.9/hour): two Laya versions and Strands Decider v1, E2B and E4B on GPU 0.
# If E4B runs out of memory next to the others, LINEUP=december-e4b puts it on a second
# g6e.xlarge of its own. See docs/self-hosting.md for details.
#
# For debugging, the box gets a throwaway SSH key (.ec2-key.pem, git-ignored) and
# port 22 open to your IP only:  ssh -i .ec2-key.pem ubuntu@<ip>  then
# journalctl -u '*laya*' -u '*strands*', or /var/log/jev-setup.log. teardown.sh
# deletes the key.
set -euo pipefail
source "$(dirname "$0")/common.sh"

DRY_RUN=0
ARGS=()
for arg in "$@"; do
  case $arg in
    --dry-run) DRY_RUN=1 ;;
    *) ARGS+=("$arg") ;;
  esac
done

LINEUP=${LINEUP:-classic}
case $LINEUP in
  classic)
    TYPE=${INSTANCE_TYPE:-g5.xlarge}
    DISK=100
    PORTS="22 8000 8001"
    DEFAULT_MINUTES=60
    ;;
  december)
    TYPE=${INSTANCE_TYPE:-g6e.xlarge}
    DISK=150
    PORTS="22 8000 8010 8001 8002 8003"
    DEFAULT_MINUTES=300
    ;;
  december-e4b)
    TYPE=${INSTANCE_TYPE:-g6e.xlarge}
    DISK=100
    PORTS="22 8003"
    DEFAULT_MINUTES=300
    ;;
  *)
    echo "LINEUP must be classic, december, or december-e4b, got '$LINEUP'." >&2
    exit 1
    ;;
esac
MINUTES=${ARGS[0]:-$DEFAULT_MINUTES}
# The box's only off switch is its own shutdown timer, so the minutes must be a real number.
[[ $MINUTES =~ ^[1-9][0-9]*$ ]] && (( MINUTES <= 720 )) || { echo "Shutdown minutes must be a whole number from 1 to 720, got '$MINUTES'." >&2; exit 1; }

STRANDS_MODEL=${STRANDS_MODEL:-StrandsAgents/strands-decider-2B-qwen3.5-v1-2610}
# Versions known to serve these checkpoints. Change deliberately. v1 (Qwen3.5 2B)
# is what the classic box serves; the v2 gemma4 sizes and the --device-map flag
# they need live in the December line-up, so v1 keeps the older pinned commit.
STRANDS_COMMIT=${STRANDS_COMMIT:-b9fc83626bcca822d00f822d6c2e151b8d244ee9}
STRANDS_V2_COMMIT=${STRANDS_V2_COMMIT:-a775a0e0424d58eda2adcf41ad0d49a1b2b33c98}
LAYA_VERSION=${LAYA_VERSION:-0.4.8}
LAYA05_VERSION=${LAYA05_VERSION:-0.5.12}
# The serve CLI takes the Hub repo id, so the v2 sizes carry the StrandsAgents/
# org prefix; models.json's `model` fields stay short, like v1.
STRANDS_E2B_MODEL=${STRANDS_E2B_MODEL:-StrandsAgents/strands-decider-E2B-gemma4-v2-2611}
STRANDS_E4B_MODEL=${STRANDS_E4B_MODEL:-StrandsAgents/strands-decider-E4B-gemma4-v2-2611}
KEY_FILE=.ec2-key.pem
NAME_SUFFIX=
if [ "$LINEUP" = december-e4b ]; then KEY_FILE=.ec2-e4b-key.pem; NAME_SUFFIX=e4b; fi
LAYA_KEY=$(openssl rand -hex 24)
LAYA05_KEY=$(openssl rand -hex 24)

# The boot script, with every placeholder filled. Read by both --dry-run and the real launch.
USERDATA=$(mktemp)
trap 'rm -f "$USERDATA"' EXIT  # it holds the Laya keys
sed -e "s|__LINEUP__|$LINEUP|" -e "s|__SHUTDOWN_MINUTES__|$MINUTES|" \
  -e "s|__LAYA_KEY__|$LAYA_KEY|" -e "s|__LAYA05_KEY__|$LAYA05_KEY|" \
  -e "s|__STRANDS_MODEL__|$STRANDS_MODEL|" -e "s|__STRANDS_COMMIT__|$STRANDS_COMMIT|" \
  -e "s|__STRANDS_V2_COMMIT__|$STRANDS_V2_COMMIT|" \
  -e "s|__STRANDS_E2B_MODEL__|$STRANDS_E2B_MODEL|" -e "s|__STRANDS_E4B_MODEL__|$STRANDS_E4B_MODEL|" \
  -e "s|__LAYA_VERSION__|$LAYA_VERSION|" -e "s|__LAYA05_VERSION__|$LAYA05_VERSION|" \
  -e "s|__WITH_LAYA__|${WITH_LAYA:-1}|" \
  deploy/ec2/user-data.sh > "$USERDATA"
if grep -q '__[A-Z_]*__' "$USERDATA"; then echo "Unfilled placeholder in user-data: $(grep -o '__[A-Z_]*__' "$USERDATA" | sort -u)" >&2; exit 1; fi

if [ "$DRY_RUN" = 1 ]; then
  echo "LINEUP=$LINEUP would launch a $TYPE with a ${DISK} GB root volume, firewall open on ports ${PORTS// /, }, deleting itself after $MINUTES minutes."
  echo "--- user-data.sh (Laya API keys redacted) ---"
  # The freshly generated Laya keys are only for the box; never print them.
  sed -e "s|$LAYA_KEY|<redacted>|g" -e "s|$LAYA05_KEY|<redacted>|g" "$USERDATA"
  exit 0
fi

owner_name "$NAME_SUFFIX"
TAGS="{Key=Project,Value=decision-bench},{Key=Name,Value=$NAME},{Key=Owner,Value=$OWNER}"
AMI=$(aws ec2 describe-images --owners amazon \
  --filters 'Name=name,Values=Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 22.04)*' 'Name=state,Values=available' \
  --query 'sort_by(Images,&CreationDate)[-1].ImageId' --output text)
MY_IP=$(curl -s https://checkip.amazonaws.com)

# Throwaway SSH key, replaced on every launch.
aws ec2 delete-key-pair --key-name $NAME >/dev/null 2>&1 || true
rm -f $KEY_FILE
aws ec2 create-key-pair --key-name $NAME --key-type ed25519 \
  --tag-specifications "ResourceType=key-pair,Tags=[$TAGS]" --query KeyMaterial --output text > $KEY_FILE
chmod 600 $KEY_FILE

# Firewall: only this machine's current IP, on SSH and the model ports. A group
# left over from a box that deleted itself is reused, with its old rules removed.
VPC=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=$NAME Name=vpc-id,Values=$VPC --query 'SecurityGroups[0].GroupId' --output text)
if [ "$SG" = "None" ]; then
  SG=$(aws ec2 create-security-group --group-name $NAME --vpc-id "$VPC" \
    --description "decision-bench: self-hosted decision models from one IP" \
    --tag-specifications "ResourceType=security-group,Tags=[$TAGS]" --query GroupId --output text)
else
  OLD=$(aws ec2 describe-security-group-rules --filters Name=group-id,Values=$SG \
    --query 'SecurityGroupRules[?!IsEgress].SecurityGroupRuleId' --output text)
  [ -n "$OLD" ] && aws ec2 revoke-security-group-ingress --group-id "$SG" --security-group-rule-ids $OLD >/dev/null
fi
for port in $PORTS; do
  aws ec2 authorize-security-group-ingress --group-id "$SG" --protocol tcp --port $port --cidr "$MY_IP/32" >/dev/null
done

# GPU capacity runs out zone by zone, so try each default subnet (one per zone) until one has room.
SUBNETS=$(aws ec2 describe-subnets --filters Name=default-for-az,Values=true --query 'Subnets[].SubnetId' --output text)
ID=""
ERR=$(mktemp)
trap 'rm -f "$USERDATA" "$ERR"' EXIT  # the user data holds the Laya keys
for SUBNET in $SUBNETS; do
  ID=$(aws ec2 run-instances --image-id "$AMI" --instance-type "$TYPE" --count 1 \
    --key-name $NAME --security-group-ids "$SG" --subnet-id "$SUBNET" --user-data "file://$USERDATA" \
    --instance-initiated-shutdown-behavior terminate \
    --block-device-mappings "DeviceName=/dev/sda1,Ebs={VolumeSize=$DISK,VolumeType=gp3,DeleteOnTermination=true}" \
    --tag-specifications "ResourceType=instance,Tags=[$TAGS]" "ResourceType=volume,Tags=[$TAGS]" \
    --query 'Instances[0].InstanceId' --output text 2>"$ERR") && break
  grep -qE "InsufficientInstanceCapacity|Unsupported" "$ERR" || { cat "$ERR" >&2; exit 1; }
  echo "No $TYPE capacity in $(aws ec2 describe-subnets --subnet-ids "$SUBNET" --query 'Subnets[0].AvailabilityZone' --output text); trying the next zone." >&2
done
[ -n "$ID" ] && [ "$ID" != None ] || { echo "No $TYPE capacity in any zone of $AWS_REGION right now. Try again later, or set INSTANCE_TYPE." >&2; exit 1; }
echo "Started $ID; it deletes itself after $MINUTES minutes (deploy/ec2/teardown.sh removes it sooner)."
aws ec2 wait instance-running --instance-ids "$ID"
IP=$(aws ec2 describe-instances --instance-ids "$ID" --query 'Reservations[0].Instances[0].PublicIpAddress' --output text)
GPU=$(aws ec2 describe-instance-types --instance-types "$TYPE" --query 'InstanceTypes[0].GpuInfo.Gpus[0].Name' --output text)
ENDS=$(date -u -d "+$MINUTES minutes" +%H:%MZ)

# Point the arena at the box. The fallback owns only its E4B URL and metadata; the
# main box leaves those alone when a fallback is already recorded in .env.
if [ "$LINEUP" = december-e4b ]; then
  sed -i -E "/^($(e4b_ec2_env_keys | paste -sd'|')|STRANDS_E4B_BASE_URL)=/d" .env
  {
    echo "EC2_E4B_ID=$ID"
    echo "EC2_E4B_IP=$IP"
    echo "EC2_E4B_ENDS_AT=$ENDS"
    printf 'STRANDS_E4B_BASE_URL=http://%s:8003\n' "$IP"
  } >> .env
else
  sed -i -E "/^($(main_box_env_keys | paste -sd'|'))=/d" .env
  {
    echo "EC2_INSTANCE_ID=$ID"
    echo "EC2_IP=$IP"
    echo "EC2_ENDS_AT=$ENDS"
    if [ "$LINEUP" = december ]; then
      printf 'LAYA_BASE_URL=http://%s:8000\nLAYA_API_KEY=%s\nLAYA_HOST_NOTE="self-hosted on an %s GPU in %s"\n' "$IP" "$LAYA_KEY" "$GPU" "$AWS_REGION"
      printf 'LAYA05_BASE_URL=http://%s:8010\nLAYA05_API_KEY=%s\nLAYA05_HOST_NOTE="self-hosted on an %s GPU in %s"\n' "$IP" "$LAYA05_KEY" "$GPU" "$AWS_REGION"
      printf 'STRANDS_BASE_URL=http://%s:8001\nSTRANDS_HOST_NOTE="self-hosted on an %s GPU in %s"\n' "$IP" "$GPU" "$AWS_REGION"
      printf 'STRANDS_E2B_BASE_URL=http://%s:8002\n' "$IP"
      # A separate E4B box (if one is running) keeps its address; only point E4B here
      # when no fallback is recorded.
      [ -n "$(env_get EC2_E4B_ID)" ] || printf 'STRANDS_E4B_BASE_URL=http://%s:8003\n' "$IP"
    else
      [ "${WITH_LAYA:-1}" = 1 ] && printf 'LAYA_BASE_URL=http://%s:8000\nLAYA_API_KEY=%s\nLAYA_HOST_NOTE="self-hosted on an %s GPU in %s"\n' "$IP" "$LAYA_KEY" "$GPU" "$AWS_REGION"
      printf 'STRANDS_BASE_URL=http://%s:8001\nSTRANDS_HOST_NOTE="self-hosted on an %s GPU in %s"\n' "$IP" "$GPU" "$AWS_REGION"
    fi
  } >> .env
fi
chmod 600 .env
echo "Launched $ID ($TYPE, $GPU) at $IP; firewall $SG open to $MY_IP on ports ${PORTS// /, }; deletes itself at $ENDS."
echo "Next: deploy/ec2/wait-ready.sh"
