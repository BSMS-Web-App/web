/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Branch list for the portal, with the latest commit of each branch.
 */

import { githubFetch, noStore, readSession, REPO_FULL } from '../../lib/portal-auth.js';
import { assignedBranches, isDeveloper } from '../../lib/portal-access.js';

const MAX_BRANCHES = 30;

function commitSummary(commit) {
    if (!commit) return null;
    const author = commit.author || commit.commit?.author || {};
    const info = commit.commit || {};
    return {
        sha: String(commit.sha || '').slice(0, 7),
        fullSha: commit.sha || '',
        message: (info.message || '').split('\n')[0],
        date: info.author?.date || null,
        login: author.login || '',
        name: info.author?.name || author.login || ''
    };
}

export default async function handler(req, res) {
    noStore(res);

    if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    const session = readSession(req);
    if (!session) return res.status(401).json({ error: 'Sign in with GitHub first.', code: 'NOT_SIGNED_IN' });

    if (!isDeveloper(session.login)) {
        return res.status(403).json({
            error: 'Your GitHub account is not on the developer list. Ask for an assigned branch.',
            code: 'NOT_ASSIGNED'
        });
    }

    try {
        const listResponse = await githubFetch('/repos/' + REPO_FULL + '/branches?per_page=' + MAX_BRANCHES, session.token);
        if (!listResponse.ok) {
            const status = listResponse.status === 401 ? 401 : 502;
            return res.status(status).json({ error: 'GitHub rejected the branch request.', code: 'GITHUB_ERROR' });
        }

        const all = await listResponse.json();
        const repoResponse = await githubFetch('/repos/' + REPO_FULL, session.token);
        const repo = repoResponse.ok ? await repoResponse.json() : {};

        const allowed = assignedBranches(session.login);
        const list = allowed === null
            ? all
            : all.filter((branch) => allowed.includes(String(branch.name).toLowerCase()));

        const branches = await Promise.all(list.map(async (branch) => {
            const commitResponse = await githubFetch(
                '/repos/' + REPO_FULL + '/commits/' + encodeURIComponent(branch.commit.sha),
                session.token
            );
            const commit = commitResponse.ok ? await commitResponse.json() : null;
            return {
                name: branch.name,
                protected: Boolean(branch.protected),
                default: branch.name === repo.default_branch,
                commit: commitSummary(commit)
            };
        }));

        return res.status(200).json({
            defaultBranch: repo.default_branch || 'main',
            repository: REPO_FULL,
            branches
        });
    } catch {
        return res.status(502).json({ error: 'Could not reach GitHub.', code: 'GITHUB_UNREACHABLE' });
    }
}
