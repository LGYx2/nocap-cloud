# Security policy

Nocap Cloud controls Docker on the servers where it runs, so security reports are my top priority.

## Reporting a vulnerability

Do not open a public issue. Use GitHub's private vulnerability reporting:
**Security tab → Report a vulnerability** on this repository.

Include what you found, how to reproduce it and the version you tested. I aim to reply within
3 working days and to agree on a disclosure date with you.

## Supported versions

Until v1.0, only the latest release gets security fixes. The panel shows a notice when one is out,
and `sudo nocap update` installs it. See [docs/updates.md](docs/updates.md), which also explains how to
check a release's signature yourself.

## What to expect

Nocap Cloud has not had an independent security test yet. The code is scanned on every change, and a
test installs the real stack and tries to get out of it (`infra/smoke-test.sh`), but that does not
replace one.
