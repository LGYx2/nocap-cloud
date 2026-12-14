# Updates

```sh
sudo nocap update
```

This moves the server to the latest release:

1. **Check.** The new files and the image must carry the signature of this repository's release
   workflow, for exactly that version. If not, it stops and nothing has changed.
2. **Save.** The panel's database goes to `/opt/nocapcloud/backups`. The last five are kept.
3. **Switch.** The panel restarts. Your apps and their databases keep running. Apps may not be
   reachable for a few seconds if Traefik restarts too.
4. **Check again.** If the new version does not start, the old one comes back with its data.

The panel shows a notice when a newer version is out, and marks the ones that fix a security problem.
For that it asks GitHub for the list of releases once a day, and sends nothing about you or your
server. To turn it off, add `NOCAP_UPDATE_CHECK=false` to `/opt/nocapcloud/.env` and run
`cd /opt/nocapcloud && sudo docker compose up -d`.

## Going back

```sh
sudo nocap rollback
```

Returns to the version from before the last update, with the panel's data from that moment. What you
changed in the panel since then is lost, so it asks first. Apps and their databases stay as they are.

Going back from the version that brought domain status to an older one is an exception: apps that were
deployed in the meantime have no address until you deploy them again.

## What the backups hold

The backups hold the panel's own database: projects, apps, settings and encrypted secrets. They do not
hold your apps' databases, and they are on the same server. To keep a copy somewhere else, save
`/opt/nocapcloud/backups` and `/opt/nocapcloud/.env`. The `.env` file has the key that opens the
secrets, so keep it private, and apart from the backups.

## Check a release yourself

With [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) 3:

```sh
VERSION=v0.1.0
cosign verify ghcr.io/lgyx2/nocap:$VERSION \
  --certificate-identity "https://github.com/LGYx2/nocap-cloud/.github/workflows/release.yml@refs/tags/$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

`SHA256SUMS.sigstore.json` on the release page signs `SHA256SUMS`, which lists `install.sh`,
`nocap.sh` and `docker-compose.yml`:

```sh
cosign verify-blob --bundle SHA256SUMS.sigstore.json SHA256SUMS \
  --certificate-identity "https://github.com/LGYx2/nocap-cloud/.github/workflows/release.yml@refs/tags/$VERSION" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

The very first install trusts the `install.sh` that `get.nocapcloud.click` sends. To avoid that, download
the files from the release page, check them as above, and run `sudo sh install.sh`.
