# Output scan

`output-scan.ts` is vendored unchanged from [Old-GenS/agent-hive](https://github.com/Old-GenS/agent-hive)
(`src/output-scan.ts`, MIT). It is the checkpoint between a run and your repo: `dsh-vm apply` and
`dsh-vm scan` read the run's patch (added lines only) and report

- **block**: one of the host's API keys appears (the DeepSeek key the VM was given, and any other
  provider or GitHub token set in the environment). `apply` refuses; there is no override.
- **warn**: secret-looking strings (private keys, GitHub/AWS/Slack tokens, `sk-` keys); changes that
  run code outside the sandbox once committed and pushed (CI workflows, `package.json` install hooks,
  `.gitmodules`, new executable files); and code that often hides a payload or a data grab (`curl`
  or `wget` piped to a shell, long base64/hex blobs outside lockfiles and data files, reads of
  `~/.ssh`, `~/.aws/credentials`, `.netrc`). `apply` stops until it is re-run with `--yes`.

It is patterns, not a model, so text in the diff cannot argue its way past it. Secret values never
appear in the output: findings show the first four characters and the length.

`scan.ts` is the command-line wrapper; `config.js` stands in for agent-hive's config module, which
the scanner imports only for a function dsh-vm does not use. Keep `output-scan.ts` byte-identical
so fixes can be diffed against upstream (`test/scan.test.ts` checks this when agent-hive is checked
out next to this repo); put local changes in `scan.ts`.

This directory is copied into the image at `/opt/scan` and runs in a container with no network and
a read-only root, never in the agent's VM and never against the agent's code.
