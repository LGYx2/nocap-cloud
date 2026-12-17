// Looks for a newer release once a day, so the panel can say so. It only tells: installing one is
// done on the server with `sudo nocap update`, which the panel has no rights to run.
import type { UpdateNotice } from "@nocap/shared";
import type { Config } from "./config";
import type { Fetch } from "./git";

const RELEASES = "https://api.github.com/repos/LGYx2/nocap-cloud/releases?per_page=30";
const DAY = 24 * 60 * 60 * 1000;
const RETRY = 60 * 60 * 1000;

interface Release {
  tag_name: string;
  html_url: string;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
}

type Version = [major: number, minor: number, patch: number, final: number];

/** "v1.2.3" or "v1.2.3-rc.1". The last number puts a test version before the final one. */
export function parseVersion(text: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?$/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? 0 : 1] : null;
}

function compare(a: Version, b: Version): number {
  for (let i = 0; i < a.length; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The newest final release after `current`, marked when any release in between fixes security. */
export function findUpdate(current: string, releases: Release[]): UpdateNotice | null {
  const installed = parseVersion(current);
  if (!installed) return null;
  const newer = releases
    .flatMap((release) => {
      const version = parseVersion(release.tag_name);
      const skip = release.draft || release.prerelease || !version || version[3] === 0;
      return skip || compare(version, installed) <= 0 ? [] : [{ release, version }];
    })
    .sort((a, b) => compare(b.version, a.version));
  const latest = newer[0]?.release;
  if (!latest) return null;
  return {
    version: latest.tag_name,
    // The release notes come from CHANGELOG.md, where security fixes have their own heading.
    security: newer.some(({ release }) => /^#+\s*security\b/im.test(release.body ?? "")),
    url: `https://github.com/LGYx2/nocap-cloud/releases/tag/${latest.tag_name}`,
  };
}

export class UpdateCheck {
  private notice: UpdateNotice | null = null;
  private next = 0;
  private running: Promise<void> | null = null;

  constructor(
    private readonly config: Config,
    private readonly http: Fetch = fetch,
  ) {}

  /** What is known now. Looks again in the background when that is a day old. */
  get(now = Date.now()): UpdateNotice | null {
    if (this.config.NOCAP_UPDATE_CHECK && parseVersion(this.config.NOCAP_VERSION)) {
      if (now >= this.next && !this.running) {
        this.running = this.look(now).finally(() => (this.running = null));
      }
    }
    return this.notice;
  }

  /** For tests: wait for the look in progress. */
  async idle(): Promise<void> {
    await this.running;
  }

  private async look(now: number): Promise<void> {
    this.next = now + RETRY;
    try {
      const response = await this.http(RELEASES, {
        headers: { accept: "application/vnd.github+json", "user-agent": "nocap-cloud" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return;
      this.notice = findUpdate(this.config.NOCAP_VERSION, (await response.json()) as Release[]);
      this.next = now + DAY;
    } catch {
      // No internet or GitHub is down: the panel works without this, and tries again in an hour.
    }
  }
}
