# dsh-vm

Run [cc_to_dsh](https://github.com/stansz/cc_to_dsh) handoffs inside a **microVM**. Claude Code
plans, dsh executes with **full access** (no sandbox, no approvals) inside a throwaway VM, and
Claude Code verifies the result before anything touches your repo.

Why: dsh's own sandbox has to block a lot (browsers, package installs, random tools) to stay safe.
Here the VM is the security boundary instead, so dsh can do anything inside it, and the worst case
is a wrecked VM that gets deleted anyway.

```
Claude Code (host) ── writes .handoff/plan.md
      │
      └─ dsh-vm run ─▶ git clone --no-hardlinks → ~/.cache/dsh-vm/runs/<repo>-<time>/
                        podman run --runtime krun   (own kernel, 2 GB, 2 CPUs, --rm)
                          ├─ the clone mounted at /work (virtiofs)
                          ├─ DEEPSEEK_API_KEY + network
                          └─ dsh --profile headless --permission-mode danger-full-access
      │
Claude Code (host) ── reviews the diff in the run dir, runs Acceptance there
      │
      └─ dsh-vm apply ─▶ changes land in your repo as uncommitted changes → you commit
```

## What the VM can and cannot reach

| Inside the VM | Not inside the VM |
|---|---|
| A clone of the repo (with `.handoff/`) | Your real checkout and its `.git` |
| `DEEPSEEK_API_KEY` | SSH keys, `gh` token, any git remote: **it cannot push** |
| HTTP and HTTPS, through the egress proxy (DeepSeek API, npm, web) | Any other kind of network traffic: no DNS, no raw TCP, no UDP, no SSH |
| This repo's own npm cache and `~/.cache` (podman volumes, one pair per repo) | The host kernel (libkrun gives the VM its own) |
| | This computer and every other non-public address: the proxy refuses them |

Each VM sits alone on its own podman `--internal` network, which has no route out and no DNS.
Its one neighbour is a proxy container (not a VM) that is also on podman's normal network. The
proxy resolves every name itself, refuses any address that is not public space, and connects to
the address it vetted — so a DNS answer that changes after the check cannot get around it. That
means HTTP and HTTPS to public addresses only: raw TCP, UDP, DNS, SSH and the LAN have no path,
even for a program that ignores `HTTPS_PROXY`. Each run gets its own network and proxy, so runs
can overlap, and both are removed when dsh-vm exits (after a `kill -9`:
`podman network ls --filter name=dsh-vm-`). `DSH_VM_EGRESS=direct` restores the old open pasta network.

The clone uses `--no-hardlinks`, so the VM can't modify your repo's object files through shared
inodes. The key is the one secret inside; use a spend-capped key.

**The run dir is the agent's, so the host never runs git or the agent's code in it.** The agent
controls the clone's `.git` (hooks, `core.fsmonitor`, filter and diff drivers that host git would
run) and its scripts. `dsh-vm diff` and `dsh-vm apply` make the patch with git inside a throwaway
VM with no network, and the host only `git apply`s it to your repo, from the commit it recorded
at clone time. `dsh-vm exec` runs a check (say, the plan's tests) in a VM without the API key.
`apply` copies `report.md` and `last-run.log` only when they are regular files, not symlinks the
agent planted. The host writes the log through a descriptor opened before the VM starts.

**Nothing lands in your repo unscanned.** `dsh-vm apply` (and `dsh-vm scan`) runs the run's patch
through the output scanner vendored from agent-hive (`image/scan/`), in a container with no network.
It reads added lines only:

- **Blocks** when one of your API keys appears: the DeepSeek key the VM was given, and any other
  provider or GitHub token set in your environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
  `OPENROUTER_API_KEY`, `GH_TOKEN`, … plus names you add in `DSH_VM_SCAN_VARS`). `apply` refuses,
  with no override.
- **Warns** about secret-looking strings, changes that run code outside the sandbox once you commit
  and push (CI workflows, `package.json` install hooks, submodules, new executables), and code that
  often hides a payload (`curl … | sh`, long base64/hex blobs, reads of `~/.ssh`, `~/.aws`, `.netrc`).
  `apply` stops until you re-run it with `--yes`.

It is patterns, not a model, so text in the diff cannot talk its way past it. Keys reach the
scanner on stdin and are only ever shown masked (first four characters and the length).

dsh runs as **root** inside the VM, so it can `dnf install` whatever a task needs. Under rootless
Podman that root is your own unprivileged user on the host, and files it writes come back owned
by you. (sudo would not work anyway: under krun the image reaches the VM over virtiofs, where
setuid binaries don't get root.) Chromium runs with `--no-sandbox`, since the VM is the sandbox.

## What's in the image

Fedora 45 with: Node 24 (npm, plus pnpm and yarn via corepack), dsh, git, headless Chromium,
gcc/g++/make for native modules, python3, ripgrep, fd, jq, curl, unzip/tar/xz, patch, less,
file, tree. Anything else: dsh can `dnf install` it during the run.

Browser automation: Playwright and Puppeteer work in the VM, with their own browser download
(kept in the `~/.cache` volume, so it happens once per version) or pointed at the system Chromium
(`executablePath: '/usr/lib64/chromium-browser/chromium-browser'`).

## Why libkrun, not Firecracker

Both are minimal Rust VMMs with similar overhead (~100 ms boot, a few MB). libkrun wins here
because it shares a host folder over **virtiofs** (Firecracker has block devices only), runs
**rootless** with no TAP/NAT setup (its TSI networking proxies guest sockets through the host),
and takes an ordinary container image via `podman --runtime krun`.

TSI has a guest-kernel bug: `getsockopt(IPPROTO_IPV6, IPV6_V6ONLY)` on some TSI stream sockets
oopses the kernel, which Chromium's network thread hits now and then and hangs the browser. So
dsh-vm starts dsh through `no-ipv6` (built from `image/no-ipv6.c`), a seccomp wrapper that makes
`socket(AF_INET6, ...)` fail as on a host without IPv6; everything in the VM uses IPv4.

## Requirements

- Linux with KVM (`/dev/kvm`), rootless Podman, and `crun-krun` (Fedora: `sudo dnf install crun-krun`)
- `DEEPSEEK_API_KEY` in the environment Claude Code runs in

## Install

```bash
git clone https://github.com/stansz/dsh-vm ~/code/dsh-vm
cd ~/code/dsh-vm
bin/dsh-vm build                                   # ~2.5 GB image, a few minutes
ln -sf "$PWD/bin/dsh-vm" ~/.local/bin/dsh-vm
mkdir -p ~/.claude/skills && cp -r skills/handoff ~/.claude/skills/
```

This installs the VM handoff as **the** `handoff` skill. If you already have the
[cc_to_dsh](https://github.com/stansz/cc_to_dsh) `handoff` skill and want to keep it as a
no-VM fallback, copy it to `handoff-local` first and rename it:

```bash
cp -r ~/.claude/skills/handoff ~/.claude/skills/handoff-local
sed -i 's/^name: handoff$/name: handoff-local/' ~/.claude/skills/handoff-local/SKILL.md
```

and change its `description:` so it only triggers on "handoff-local" / "without a VM".

The image bakes in the dsh profile from `image/` (bundles: base and headless; agent teams are
part of base; model `deepseek-flash`, reasoning low). Edit `image/cordis.patch.yml`, or bump `DSH_VERSION`
with `bin/dsh-vm build --build-arg DSH_VERSION=<version>`, then rebuild.

## Use

In Claude Code: "hand this off" (or `/handoff`). By hand:

```bash
cd your-repo                         # clean tree, .handoff/plan.md written
dsh-vm run "Implement .handoff/plan.md exactly as written."   # prints the run dir first
dsh-vm list
dsh-vm log                                # follow the newest run's log live (Ctrl+C stops watching)
dsh-vm diff ~/.cache/dsh-vm/runs/<run> --stat   # what changed (the patch is made in a VM)
dsh-vm exec ~/.cache/dsh-vm/runs/<run> -- npm test   # run a check in a VM, without the key
dsh-vm scan ~/.cache/dsh-vm/runs/<run>    # check the changes for your keys and risky code
dsh-vm apply ~/.cache/dsh-vm/runs/<run>   # scan, then replay changes into the repo (uncommitted)
dsh-vm apply ~/.cache/dsh-vm/runs/<run> --yes   # apply despite warnings, after reviewing them
dsh-vm clean ~/.cache/dsh-vm/runs/<run>   # or: dsh-vm clean --all
dsh-vm build                              # rebuild the image (new dsh, edited profile)
```

| Variable | Default | |
|---|---|---|
| `DSH_VM_MEMORY` | `2g` | VM memory cap (unused memory goes back to the host) |
| `DSH_VM_CPUS` | `2` | CPU-time quota (the guest still sees every core) |
| `DSH_VM_TIMEOUT_MIN` | `110` | The VM is stopped after this many minutes; the log says it timed out. Keep it at 110 or less when Claude Code runs dsh-vm (its Bash limit is 120) |
| `DSH_VM_STALL_MIN` | `15` | The VM is stopped when no file in the run dir changes for this many minutes (the agent is looping); the log says it stalled. `0` turns it off |
| `DSH_VM_DISK_MAX_GB` | `20` | The VM is stopped when the run dir uses more than this many GB; `0` turns it off |
| `DSH_VM_MIN_FREE_GB` | `2` | ...or when its disk has less than this many GB free; `0` turns it off |
| `DSH_VM_EGRESS` | `proxy` | `proxy` puts the VM on its own internal network whose only way out is the proxy (HTTP/HTTPS, public addresses only); `direct` restores the open pasta network |
| `DSH_VM_EGRESS_DEBUG` | `0` | `1` logs every refused destination to the proxy's stderr |
| `DSH_VM_NETWORK` | *(from `DSH_VM_EGRESS`)* | Advanced: a podman `--network` value to use instead; no proxy is started |
| `DSH_VM_RUNTIME` | `krun` | `crun` runs it as a plain container, for debugging |
| `DSH_VM_IMAGE` | `localhost/dsh-vm:latest` | |
| `DSH_VM_RUNS` | `~/.cache/dsh-vm/runs` | Where run dirs go; `apply`/`clean` refuse anything else |
| `DSH_VM_NPM_CACHE` | `dsh-vm-npm` | Prefix of the per-repo podman volume for npm's download cache (`<prefix>-<repo hash>`) |
| `DSH_VM_CACHE` | `dsh-vm-cache` | Prefix of the per-repo podman volume for `~/.cache`: Playwright/Puppeteer browsers, corepack's pnpm/yarn |
| `DSH_VM_SCAN_VARS` | (empty) | extra environment variable names whose values the output scan treats as keys that block an apply |

## Tests

```bash
node --test test/scan.test.ts   # the output scan (Node 24, no dependencies)
```

The last test checks `image/scan/output-scan.ts` is byte-identical to agent-hive's when agent-hive
is checked out next to this repo. CI runs it on every PR, and also builds the image and checks that
dsh is the pinned version, the scan runs, and the egress proxy passes public sites, refuses private
addresses and is the only way off its network. CI has no libkrun, so it runs these as plain
containers; after a dsh bump, a real run on the host is still worth doing (see Updating).

[Renovate](https://docs.renovatebot.com/) (`renovate.json`) opens PRs for new dsh releases
(`DSH_VERSION`), the Fedora base image, Node and the GitHub Actions, one PR per update,
majors included. Renovate merges each one itself once CI passes; a PR with failing CI stays open. A dsh PR updates the VM only: after merging
it, bump the host copy and profile by hand as Updating describes.

## Updating

| What | How |
|---|---|
| This repo (script, skill, image recipe) | `cd ~/code/dsh-vm && git pull`, then the two lines below |
| The skill | `cp -r skills/handoff ~/.claude/skills/` (start a new Claude Code session to load it) |
| The image | `bin/dsh-vm build` (only needed when `image/` changed) |
| dsh | Bump `ARG DSH_VERSION` in `image/Containerfile`, then `bin/dsh-vm build`. Or try one without editing: `bin/dsh-vm build --build-arg DSH_VERSION=<version>`. Versions: `npm view @deepseek-ai/dsh versions` |
| Fedora packages and Chromium | `bin/dsh-vm build --no-cache` (a plain build reuses the cached dnf layer) |
| The dsh profile (model, reasoning, bundles) | Edit `image/cordis.patch.yml` or `image/package.json`, then `bin/dsh-vm build` |
| libkrun / crun-krun | Host packages: `sudo dnf upgrade` |

dsh runs in two places, each with its own copy of the headless profile: in the VM (this image,
`ARG DSH_VERSION` and the profile files in `image/`, live only after `dsh-vm build`) and on the host
for the `handoff-local` skill (`npm i -g @deepseek-ai/dsh@<version>`, profile in
`~/.dsh/profiles/headless/`). Bump both together and keep `~/.dsh/profiles/headless/*` identical to
the profile files in `image/`: a version that drops a profile bundle breaks whichever copy lags.
Before bumping, pull this repo and check its open pull requests; then `dsh-vm build`, sync the host
profile, and smoke-test both paths (a shell command and a subagent delegation).

`dsh-vm build` removes the dangling image layers it leaves behind. Each repo has its own cache
volumes, so a run on one repo can't plant anything a run on another uses. List them with
`podman volume ls --filter name=dsh-vm-` and remove one with `podman volume rm <name>`; volumes
from before this change (`dsh-vm-npm`, `dsh-vm-cache`) are no longer used and can be removed.

## Resources

The VM itself costs ~30 MB. What runs inside costs the same as on the host: dsh ~200 MB, a Vite
build or test run ~500 MB, headless Chromium ~0.5–1 GB. On a 7–8 GB machine run one
browser-heavy handoff at a time.

On a 4-core, ~7 GB host, run handoffs with `DSH_VM_CPUS=3 DSH_VM_MEMORY=4g` (one core stays free
for the desktop), and add `DSH_VM_STALL_MIN=30` for long CPU-bound runs such as a balance harness.
Avoid heavy host jobs (host-side browser checks, benchmarks) while a VM run is going.
