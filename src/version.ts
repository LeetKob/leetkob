// GET /version — which commit this deployment runs (PA#5 criterion 1). The deployment is a git checkout
// (deploy/update.sh), so the commit is read from git once at start; GIT_COMMIT overrides it (e.g. in a
// container without .git).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function git(args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', ROOT, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

// deploy/update.sh writes REVISION (line 1: the commit, line 2: its tags) as root, so the API user does
// not need to run git in a directory it does not own.
function revisionFile(): [string | null, string[]] {
  try {
    const [commit, tags] = readFileSync(join(ROOT, 'REVISION'), 'utf8').split('\n');
    return [commit?.trim() || null, (tags ?? '').split(/[ ,]+/).filter(Boolean)];
  } catch {
    return [null, []];
  }
}
const [fileCommit, fileTags] = revisionFile();

export const VERSION = {
  commit: process.env.GIT_COMMIT || fileCommit || git(['rev-parse', 'HEAD']) || 'unknown',
  // The tags that point at this commit, e.g. ["pa5"].
  tags: fileCommit ? fileTags : (git(['tag', '--points-at', 'HEAD']) ?? '').split('\n').filter(Boolean),
  startedAt: new Date().toISOString(),
};
