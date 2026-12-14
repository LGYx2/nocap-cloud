# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Monorepo with server, panel, database and shared packages.
- First-run setup that creates the admin account.
- Admin login with argon2 password hashing, httpOnly session cookie and rate limiting.
- Health endpoint and database migrations on start.
- Single Docker image, docker-compose stack (Nocap, Postgres, Traefik) and install script.
- CI for lint, typecheck, tests and build.
- Neutral black and white panel theme in the style of shadcn/ui, with a light, dark and system switch.
- Projects: create, search, rename and delete projects, with a confirm step before delete.
- Sidebar with icons, user menu and breadcrumbs.
- Landing page in `apps/site`, published to GitHub Pages.
- Demo mode for the panel with a fake API in the browser, deployed to Vercel.
- Website with Features, Roadmap (version tree) and Community (ideas with voting) pages,
  an interactive deploy graph and scroll animations.
- Short install address: `curl -fsSL https://get.nocapcloud.click | sudo sh`.
- Sign in with GitHub on the website to vote on ideas and suggest new ones without leaving the
  page. Ideas stay GitHub issues and votes stay 👍 reactions.
- Founder section on the home page.
- Applications from a Git repository or a Docker image, with deployments, live build logs,
  zero-downtime switch, domains with HTTPS, encrypted environment variables and app logs.
- Dashboard with server CPU, memory and disk, and a Deployments page with project filter.
- Git providers: a private GitHub App per install (manifest flow), GitLab tokens, private
  repositories, deploy on push with signed webhooks, and a deploy hook URL per app.
- Settings page with the panel's public address.
- One-click databases: PostgreSQL, MySQL, MariaDB, MongoDB and Redis, each with its own volume,
  a generated encrypted password, logs, start, stop and restart, and no public port.
- Link a database to an app: the app gets the connection URL (`DATABASE_URL` and others) on
  every deploy, without copying secrets around.
- Release command per app for migrations, with presets for Prisma, Drizzle, Django, Alembic,
  Laravel, Rails, Spring Boot and more. It runs before the switch; if it fails, the old version
  keeps serving.
- Project page as a services view: apps and databases together, with live CPU and memory.
- Deleting a project now also removes its containers and database volumes.
- Monitoring: CPU and memory history for the server and every app and database, uptime checks
  for apps, incidents, and alerts to a Slack, Discord or any other webhook. Stored in Postgres
  for 7 days, with no extra containers.
- Apps show the icon of their language or framework, found in the repository on deploy;
  databases and Git providers show their own marks.
- Dashboard reorganised: one summary strip, services grouped by project with live usage, the
  server next to them, then recent deployments.
- Log viewer with colors, steps you can fold, search, jump to the first error and download.
- New panel layout: a project has its own menu (services, deployments, domains, databases,
  monitoring, settings), and a switcher in the top bar opens another project on the same page.
- Databases and Monitoring can show one project. Each project has a page with all its domains.
- Deployments are grouped by day, and service cards show what each app and database is linked to.
- Theme switch in the sidebar and in Settings. The panel follows the system until you pick one.
- Log colors tell reads, changes, slow answers and failures apart, and a menu keeps only the lines
  with warnings or errors.
- Monitoring has a Logs page: what every app and database wrote, in one list, by project, service,
  time, level and search. Logs are kept for 7 days, also when a deployment replaces the container.
- Uptime page: 30 days of checks for every app, one bar a day, the page Nocap asks each app for,
  checks of addresses on other servers, and how long each certificate is still valid.
- Alerts page: rules for apps that stop answering, failed deployments, disk, memory, CPU and words
  in the log, for the whole server, a project or one app. Alerts go to Slack, Discord, Telegram or
  any webhook, with quiet hours at night. A webhook saved before keeps working.
- A page for each incident: what happened step by step, the log of those minutes, a probable cause
  when the readings show one, a note, and a report to download.
- Traffic page: requests a minute, response time and errors of every app, the slowest addresses, the
  most visited pages and where visitors come from. Counted from the server's own log, without
  cookies or a script in your site, and visitor addresses are not stored. Alert rules can watch
  errors and slow answers.
- Choose for each variable if the build gets it, the running app or both. Names starting with
  `NEXT_PUBLIC_`, `VITE_` and the like go to the build on their own, as build arguments.
- Import a .env file into an app, by pasting it, dropping it or choosing it. The panel shows what is
  new, what it replaces and what it skips before anything changes.
- Shared variables: set a value once in a project and every app in it gets it on its next deploy. An
  app that sets the same name keeps its own value.
- Go back to a version of an app that was live before, from its Deployments tab. It takes seconds:
  nothing is built, and the variables and the database stay as they are.
- Containers keep at most 60 MB of log each, so an app that writes a lot cannot fill the disk.
- Each domain says if it already points to the server, shows the DNS record to create, and when its
  HTTPS works. Adding, changing or removing a domain applies within seconds, without a new deploy.
  Apps deployed before this version keep their old routes until their next deploy.
- A domain can redirect to another one of the same app, and `www` is added with one click.
- Visitors move to a new version only once it is up, and the old one stays until they have moved.

### Security

- Sign in with a passkey, or with a password and a code from an authenticator app. Recovery codes
  cover a lost phone, and `reset-access` on the server covers everything else.
- The first setup asks for a code from the server, so a stranger cannot claim a new panel.
- Showing secrets and dangerous actions ask to confirm with a passkey or password.
- Variable values and deploy hook URLs are no longer sent to the browser until you ask for them.
- Security page: passkeys, two-factor codes, password, sessions and a list of allowed addresses.
- Activity page with a log that shows when entries were changed or removed.
- Alerts when someone signs in from a new browser.
- Repeated wrong passwords or codes make the next try wait longer, from any address.
- Requests sent by other websites, including apps on a neighbouring subdomain, are refused.
- A connected Git account's token is only sent to the server it belongs to.
- Apps can no longer use the panel's own domain.
- The panel is no longer open on port 3000. The installer sets up a WireGuard VPN and shows how to
  connect; an SSH tunnel and a public address with HTTPS are the other ways in.
- `nocap` command on the server: VPN devices, how the panel is reached, webhooks, and a guide.
- Webhooks can have a public address of their own while the panel stays private.
- The panel and Traefik no longer hold the Docker socket. A guard without a network passes on only
  the calls they need.
- Each project has its own network. Apps cannot reach other projects, the panel or its database.
- Containers run without the right to gain privileges, send raw packets or make device files, and
  with a limit on processes. Apps can get a memory and CPU limit.
- The installer ignored `--version` and the latest release, and asked for an image named after the
  Ubuntu version.
- Releases are signed. The installer checks the signature of its files and of the image, and changes
  nothing when it does not match.
- `sudo nocap update` saves the database first and goes back by itself when the new version does not
  start. `sudo nocap rollback` does the same by hand.
- The panel says when a newer version is out, and marks the ones that fix security problems.
- Updated packages with known flaws, and every change is now scanned: code, dependencies and image.
- Builds and clones no longer see the panel's own settings, and a Dockerfile link cannot point
  outside its repository.
