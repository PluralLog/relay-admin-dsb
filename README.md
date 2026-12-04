# PluralLog Relay Admin / Manager

The dashboard is still the dashboard. We don't need a local copy of the database to administer a relay, just its URL and the admin token. If we're hosting a relay ourselves, however, we need some means of getting the server onto the machine, running it, and getting the System and Friend clients to it. That's what the manager adds.

The two builds share the Next application. The desktop version starts a local copy of that application and adds a Hosting page, which communicates with the Electron process rather than going through the relay API. The normal web build does not have host controls or access to the host filesystem.

## Running the dashboard on its own

The relay already registers the admin API. Set `PLURALLOG_ADMIN_TOKEN` on the relay, then set `ADMIN_TOKEN` to the same value here.

```sh
npm ci
cp .env.example .env.local
node -e "console.log(require('bcryptjs').hashSync('your-password',12))"
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Put the two outputs in `ADMIN_PASSWORD_HASH` and `JWT_SECRET`, respectively, and set the URL and token in `.env.local`. Quote bcrypt hashes with single quotes or escape `$` in Next env files so the hash isn't expanded. If just testing HTTP locally, set `ADMIN_COOKIE_SECURE=false` (do not do this for a publicly accessible dashboard).

```sh
npm run dev
# or
npm run build
npm start
```

The Dockerfile and compose example are also retained. In production, use HTTPS and keep the admin dashboard and the relay admin API on a private network. Configure `JWT_SECRET` independently of the admin token; fallback to a configured token is retained for compatibility. If neither secret is provided, sessions cannot be issued. Never set `PLURALLOG_DESKTOP_SECRET` in a standalone deployment.

## Building for a host

The desktop application does not require Python, npm, Docker, or Node to be installed on the user's machine. PyInstaller packages Python and the relay dependencies into the relay executable, and Electron packages the dashboard's runtime separately. We don't want to repackage the dashboard every time a client or relay changes.

There are two versions of a desktop build:

- Without `RELAY_TAG`, the manager finds compatible `relay-v*` releases on the public Binaries repo when the user asks to install one.
- With `RELAY_TAG=relay-v2.1.1` (or another published native release), the executable is included with the manager and copied into the user's storage on first launch. No Python install or initial relay download is needed.

The normal Next build does not fetch releases. The desktop build stages the Next standalone server, copies static assets and the host modules, and optionally fetches the requested relay.

```sh
npm ci
npm test
# optional: export RELAY_TAG=relay-v2.1.1
npm install --prefix desktop
python scripts/stage-tools.py
npm run dist:desktop
```

The distribution command builds and stages the dashboard before packaging. For local development use `npm run build:desktop` followed by `npm run desktop`. To package an already staged build (as CI does), use `npm run dist --prefix desktop`. That command checks the staged files; the afterPack hook checks the resulting app.asar and dashboard resources. Skipping tool staging is only suitable for local/LAN testing.

On Windows set the env vars using PowerShell (`$env:RELAY_TAG = 'relay-v2.1.1'`, etc.). Python is required for the *developer* tool staging script, not the packaged app. Build on the target OS/architecture. The installer, DMG or AppImage ends up in `desktop/dist`.

The tool staging script takes the actual executable from the upstream cloudflared and Caddy assets, verifies the GitHub SHA-256 asset digest, then places it into the desktop resources. It fails if a digest is absent or if an upstream tag/asset isn't valid. Both tools are bundled even if the relay is fetched later. Their versions are set in `scripts/tool-versions.json`, not in workflow inputs. Updating the pins is a source change. These are upstream executables only; the build does not create a tunnel, configure DNS, start Caddy, or deploy any relay or dashboard. Each host configures their own connection after installing the manager.

## Building with Actions

There are two workflows here:

- `Standalone dashboard checks`: normal npm install/build, host unit tests, Docker build.
- `Build relay manager`: specify `relay_tag` (can be blank) and `publish`. It builds Windows x64, Linux x64, macOS arm64 and macOS x64. All builds check the actual packaged files before making the installer. The Linux job runs the packaged Electron executable with an isolated temporary profile before publication. Leave `publish` off while testing.

The latter attaches the installers to `manager-v<desktop/package.json version>` in `PluralLog/Binaries` if publishing is enabled. Set the `source-release` environment, `BINARIES_APP_CLIENT_ID` (var), `BINARIES_APP_PRIVATE_KEY` (secret), and install the GitHub App on Binaries with Contents write permission. These are the same names used in the relay repo. Reading published relay/tool assets does not need that credential; it is only issued in the publishing job. Nothing is uploaded from a normal standalone build. The desktop dependency tree should be locked after the first successful npm install (commit `desktop/package-lock.json` and change its workflow install to `npm ci`).

## Where the relay is run

For a managed instance we run two listeners against one Flask application. For instance, assume the user chooses port 8443.

```
Next dashboard --> 127.0.0.1:<private admin port> --+
                                                    | same app / sqlite / volumes
System/Friend --> 127.0.0.1:8443 -------------------+
```

The latter is the client listener, and is the only listener we give to the networking program. In LAN mode it binds on all IPv4 interfaces. It uses an allowlist of the actual client route rules (not simply a check that a request doesn't start with `/admin`). The private listener requires the admin token. The Electron main process adds an ephemeral header to requests to the loopback dashboard, so ordinary browsers on the same port are not automatically signed in.

Connectivity choices:

- This computer: a loopback HTTP endpoint.
- LAN: HTTP on the local network. Android may reject cleartext HTTP; don't change client transport security just to make this work. This is for testing on a trusted network. Allow the relay through the local firewall if needed.
- Cloudflare: make a remotely managed tunnel in your Cloudflare account, add a published application hostname to the HTTP origin shown in the manager, and paste the tunnel token. The manager runs cloudflared and stores the token using OS-backed encryption (Linux needs a working keyring). Cloudflare terminates HTTPS and can see transport metadata and any unencrypted fields.
- Port forwarding: make an A/AAAA record for the hostname as appropriate, forward external TCP 80 -> host 8080 and 443 -> host 8444, and allow those ports in the host firewall. Caddy handles HTTPS. Remove unusable AAAA records. Some networks (CGNAT, ISP restrictions) can't accept public connections. We don't automatically open ports or change the router. Do not forward the relay port itself.
- Existing proxy: localhost HTTP listener for a proxy the user manages.

The connection test checks the local listeners and, for public modes, the HTTPS health endpoint and denial of an admin route. It is a test from the host, not from the internet at large. Test a phone on a different network before sharing the URL. Multiple relay instances and automated Cloudflare API provisioning aren't implemented here.

## State

The user's Electron app-data directory has a `relay/` directory:

```
settings.json                local config, admin token, protected tunnel token
releases/relay-v2.1.1/      executable
 data/relay.db              SQLite and its sidecars
 data/volumes/              encrypted volume files
backups/                    cold copies of data and version
```

The admin token is stored in the private local settings file (not sent to the UI). The tunnel token uses Electron safeStorage. On Windows the directory is protected by the user's profile ACL, on Unix files/directories are created with owner-only permissions where applicable. Backups aren't separately encrypted; metadata is sensitive even when the volumes themselves are encrypted.

Installing an upgrade requires stopping the relay. The old executable is kept, and a cold copy of `data` is made before selecting the new release. A failed upgrade is not automatically rolled back; the database could have changed. Restore a compatible backup offline before selecting the older executable manually (stop and exit the manager, preserve the current data separately, replace `data` with the compatible backup, and set `tag` in `settings.json` to its `version.json` tag). This is intentionally not an automatic downgrade operation. Check your backup and keep off-machine copies before community use. Backup/restore with external PostgreSQL or S3 isn't part of managed mode.

Closing the window hides it in the tray if available. Exiting the manager stops the relay. On Windows/macOS the user can request launch and start on sign-in. This is not yet an independent OS service; no automatic restart loop, start-before-login or Linux autostart is implemented. A sleeping/offline machine cannot host a relay.

## Validation and remaining work

`npm test` covers host configuration, release filtering/checksum parsing, backup/state handling and a mock relay subprocess. `Build relay manager` includes a packaged Linux Electron smoke test; if a native relay is included it also exercises start/health/stop. The actual native relay's tests belong in the relay repository. We still need to validate real installers on each target OS, test with both Android clients, exercise Cloudflare and Caddy on real networks, verify proxy IP behavior, add safe restore/import UI, and sign the installers/releases. Hashes fetched from the same public repository verify integrity, not independent release authenticity. The desktop manager uses the supplied Next version/lock, so audit and upgrade that dependency tree before broad deployment.

The administration side is unchanged in scope: user, volume and sharing metadata, session expiry and cleanup. It does not decrypt user content or replace either Android app.
