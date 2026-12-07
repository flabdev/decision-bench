# Self-hosting Laya and Strands Decider

Two families of decision models have open weights and run on hardware you provide:

- [Laya](https://github.com/NandhaKishorM/laya) (ConvAI Innovations, Apache 2.0): a
  421M-parameter ModernBERT encoder. Its `laya-serve` speaks the same `/v1/systemone` API as Jev.
  Two versions are hosted: `live-laya` (0.4.8) and `live-laya-05` (0.5.12).
- [AWS Strands Decider](https://github.com/strands-labs/strands-decider) (Apache 2.0): a
  family on Qwen3.5 and gemma4, from 1.9B to 31B. Its `strands-decider serve` speaks the
  same API. The bench hosts v1 (2B, `live-strands`) and the small v2 models
  (`live-strands-e2b`, `-e4b`). The larger v2 models are left out for cost: the 12B needs
  two L40S, and the 26B-A4B and 31B need an 80 GB GPU.

All plug into the Decision adapter unchanged; `models.json` reads their addresses from
one `*_BASE_URL` variable each (`LAYA_BASE_URL`, `LAYA05_BASE_URL`, `STRANDS_BASE_URL`,
`STRANDS_E2B_BASE_URL`, `STRANDS_E4B_BASE_URL`).

## On AWS: a short-lived GPU box (recommended)

```sh
deploy/ec2/launch.sh        # g5.xlarge, NVIDIA A10G, $1.006/hour on demand in us-east-1
                            #   Laya 0.4.8 + Strands Decider 2B v1
LINEUP=december deploy/ec2/launch.sh   # g6e.xlarge (1 x L40S 48 GB), the five-model line-up
deploy/ec2/wait-ready.sh    # waits until every server answers real moves
deploy/ec2/launch.sh --dry-run         # print the box and its boot script, create nothing
bun dev                     # restart so the page uses the new address
deploy/ec2/teardown.sh      # when you're done
```

- `launch.sh` installs the line-up side by side, each server in its own virtualenv and
  systemd unit, opens the model ports and 22 to your current IP only, writes the
  `*_BASE_URL` values into `.env`, and has the box **delete itself** when its timer runs
  out (one hour for the classic box, five for the December one; pass other minutes as the
  first argument). It needs AWS credentials in `.env` and checks them first. The default
  `LINEUP=classic` is the g5.xlarge pair; `LINEUP=december` is the g6e.xlarge below.
  `WITH_LAYA=0` on the classic box serves Strands only.
- `LINEUP=december` packs five servers onto one g6e.xlarge (1 x L40S 48 GB, about
  $1.9/hour) with a 150 GB root volume, all on GPU 0 through `CUDA_VISIBLE_DEVICES`:
  the two Laya versions, Strands v1 2B, the E2B and the E4B. The units start in that
  order with `After=`, so they do not all build their checkpoints at once, and **E4B
  starts last**: if the L40S runs out of memory, it is E4B that fails (see the fallback
  box below). Strands v2 is pinned to the full commit
  `a775a0e0424d58eda2adcf41ad0d49a1b2b33c98` (its `serve` no longer takes
  `--strict-window`); v1 keeps its older pinned commit in its own virtualenv. The 12B
  was left out for cost: it needs two L40S, so it would not fit this one-GPU box.
  Pass `--dry-run` to see the rendered units and instance type without creating
  anything (the generated Laya keys are redacted).
- **If E4B runs out of memory next to the others**, `LINEUP=december-e4b` puts it on a
  second g6e.xlarge of its own (100 GB disk, port 8003). It is named per AWS user with an
  `-e4b` suffix, uses `.ec2-e4b-key.pem`, and records its address in its own `.env` keys
  (`EC2_E4B_ID`, `EC2_E4B_IP`, `EC2_E4B_ENDS_AT`), so it coexists with a running
  December box and either can be torn down on its own. It rewrites `STRANDS_E4B_BASE_URL`
  to point at itself. Plain `teardown.sh` removes the main box and leaves the fallback
  alone, but says so if one is recorded in `.env`.
- `wait-ready.sh` waits for real answers, not just health checks: Strands compiles its
  GPU kernels on its first requests, which takes 30–60 seconds, longer than the arena's
  timeout. It warms up every `*_BASE_URL` set in `.env` (two on the classic box, five on
  the December one, one on a bare fallback box; more if boxes overlap), prints setup
  errors from the boxes' boot logs as they appear, and ends with a test move through the
  arena's adapters for each model. It gives up after 25 minutes on the classic box and 45
  on the December one (pass other minutes as the first argument).
- `teardown.sh` removes the box sooner, and cleans up (firewall rule, SSH key, `.env`
  settings) after one that already deleted itself. Pass `LINEUP=december-e4b` to remove
  only the fallback box.
- Debugging: `ssh -i .ec2-key.pem ubuntu@$EC2_IP`, then `journalctl -u 'laya*' -u 'strands*'`
  or `/var/log/jev-setup.log`.
- Strands Decider needs an Ampere or newer GPU (bf16 and Triton kernels). For Laya
  alone, `INSTANCE_TYPE=g4dn.xlarge` (T4, $0.526/hour) works.
- Strands Decider's server has no authentication; the firewall rule is what protects it.
  If your public IP is shared (a company or mobile-carrier NAT), everyone behind it can
  reach the servers while the box is up.
- The scripts need bash 4+ and GNU tools: Linux, or WSL on Windows. They check this
  before creating anything. Box, firewall rule and key are named per AWS user, so people
  sharing an account don't touch each other's.
- When the box is gone (deleted on its timer or by `teardown.sh`), its models show as
  unavailable ("Not responding at …") within a couple of seconds: every `models.json`
  entry sets `healthCheck: "/health"`, so the server pings them instead of letting every
  move wait out the 30-second timeout.

## On your own machine

Laya runs on a CPU (hundreds of milliseconds per move) or any CUDA GPU:

```sh
python -m venv .venv && .venv/bin/pip install "laya[serve]==0.4.8"
LAYA_MODELS=typed-decisions LAYA_PRELOAD=1 LAYA_PORT=8000 .venv/bin/laya-serve
# 0.5.12 is the same command with the version and port swapped (live-laya-05, own venv)
```

Strands Decider needs a recent NVIDIA GPU, an Apple-silicon Mac (`--device mlx` or
`mps`) or a CPU (seconds per move). Install from GitHub, not PyPI: the PyPI release
0.1.0 is older than these checkpoints. The v2 gemma4 sizes need commit
`a775a0e0424d58eda2adcf41ad0d49a1b2b33c98` (it has `--device-map`, but its `serve` no
longer takes `--strict-window`); v1 keeps its older commit.

```sh
python -m venv .venv && .venv/bin/pip install "strands-decider @ git+https://github.com/strands-labs/strands-decider@b9fc83626bcca822d00f822d6c2e151b8d244ee9"
.venv/bin/strands-decider serve StrandsAgents/strands-decider-2B-qwen3.5-v1-2610 --port 8001 --strict-window

# A v2 size, each on its own port and GPU:
git+https://github.com/strands-labs/strands-decider@a775a0e0424d58eda2adcf41ad0d49a1b2b33c98
.venv/bin/strands-decider serve StrandsAgents/strands-decider-E2B-gemma4-v2-2611 --port 8002
```

Then in `.env`:

```
LAYA_BASE_URL=http://localhost:8000
STRANDS_BASE_URL=http://localhost:8001
LAYA_HOST_NOTE=self-hosted, CPU        # shown on the board
STRANDS_HOST_NOTE=self-hosted, M3 Mac
```

One address per model you run (`LAYA05_BASE_URL`, `STRANDS_E2B_BASE_URL`, …); the rest
stay unset and show as unavailable. Restart `bun dev`, tick them in the Models panel
and press **Test**.

## Before reading their numbers

- **Hardware is part of their latency.** Jev and Clef run on their providers'
  servers; these run on whatever you give them. Say which in the host notes, so it
  shows on the board.
- **Laya gets a larger token budget and four rotations** (`models.json`). At its
  default budget each of 34 options would be cut to about 7 tokens without a
  warning; rotations halve its preference for the first options. Neither makes it
  good at Tetris: see [findings.md](findings.md#laya).
- **Strands Decider gets no rotations**: its server ignores `option_order`, and it
  shows no position bias. See [findings.md](findings.md#strands-decider).

## Lessons from deploying

What went wrong the first time, and what `deploy/ec2/` now does about it:

| What happened | Fix |
|---|---|
| `pip install strands-decider` installed 0.1.0 from PyPI, older than the repository, and the server never started | Strands is pinned to a known-good commit; Laya to 0.4.8, which matches its repository |
| Laya's Docker image took 12 minutes to build on every launch | Laya is installed from PyPI into its own virtualenv, next to Strands: both are ready in about 4 minutes |
| Strands' first moves took 30–60 s while Triton compiled its kernels, longer than the arena's timeout | `wait-ready.sh` sends real warm-up moves before calling a model ready |
| A passing health check didn't mean a model could answer; one failure went unnoticed for 20 minutes | `wait-ready.sh` waits for real answers, and prints errors from the boot log as they appear |
| There was no way to log in to a failing box | A throwaway SSH key, with port 22 open to your current IP only; teardown removes both |
| Strands needs bf16 and Triton kernels, which the T4 lacks | g5.xlarge (A10G, $1.006/hour) by default; the T4 only for Laya alone |
| The December line-up's bigger models do not fit one GPU, and v1 and v2 need different commits | `LINEUP=december` on one g6e.xlarge (1 x L40S) with a 150 GB disk, five small models pinned to GPU 0 with `CUDA_VISIBLE_DEVICES`, ordered so E4B loads last; v2 gets the full commit `a775a0e0424d58eda2adcf41ad0d49a1b2b33c98`, v1 keeps its older commit and the only `--strict-window`. The 12B (two L40S) and the 26B-A4B/31B (80 GB) were dropped for cost; if E4B does not fit next to the others, `LINEUP=december-e4b` gives it a second g6e.xlarge |
| The firewall kept a previous IP's access after the address changed | Every launch clears old rules |
| Laya could silently fall back to the CPU | `LAYA_DEVICE=cuda`, so it fails loudly instead |
| Temporary AWS credentials expired between sessions | `launch.sh` checks them first |
