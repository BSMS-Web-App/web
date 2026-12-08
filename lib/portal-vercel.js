/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Small Vercel REST client for the developer portal.
 * The token stays on the server. The browser never sees it.
 */

const API_BASE = 'https://api.vercel.com';

export function projectId() {
    return process.env.VERCEL_PROJECT_ID || '';
}

export function teamId() {
    return process.env.VERCEL_TEAM_ID || '';
}

function withTeam(query) {
    const params = new URLSearchParams(query || {});
    if (teamId()) params.set('teamId', teamId());
    return params.toString();
}

export async function vercelFetch(path, init) {
    const token = process.env.VERCEL_API_TOKEN;
    if (!token) throw new Error('VERCEL_API_TOKEN is not set.');
    const options = init || {};
    const response = await fetch(API_BASE + path, {
        ...options,
        headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            ...(options.headers || {})
        }
    });
    const text = await response.text();
    let body = null;
    try {
        body = text ? JSON.parse(text) : null;
    } catch {
        body = null;
    }
    if (!response.ok) {
        const detail = (body && (body.error && (body.error.message || body.error.code))) || response.statusText;
        const error = new Error('Vercel API error ' + response.status + ': ' + detail);
        error.status = response.status;
        throw error;
    }
    return body;
}

export function mapState(state) {
    const value = String(state || '').toUpperCase();
    if (value === 'READY') return 'ready';
    if (value === 'ERROR') return 'failed';
    if (value === 'CANCELED' || value === 'CANCELLED') return 'canceled';
    return 'building';
}

export function mapDeployment(deployment) {
    const meta = deployment.meta || {};
    return {
        id: deployment.uid || deployment.id,
        url: deployment.url ? 'https://' + deployment.url : null,
        state: mapState(deployment.readyState || deployment.state),
        rawState: deployment.readyState || deployment.state || null,
        environment: deployment.target === 'production' ? 'Production' : 'Preview',
        branch: meta.githubCommitRef || deployment.name || '',
        sha: (meta.githubCommitSha || '').slice(0, 7),
        message: meta.githubCommitMessage || '',
        author: meta.githubCommitAuthorLogin || meta.githubCommitAuthorName || (deployment.creator && deployment.creator.username) || '',
        createdAt: deployment.createdAt || deployment.created || null,
        readyAt: deployment.ready || null,
        inspectorUrl: deployment.inspectorUrl || null
    };
}

export async function listDeployments(limit) {
    const query = withTeam({ projectId: projectId(), limit: String(limit || 24) });
    const body = await vercelFetch('/v6/deployments?' + query);
    return (body && body.deployments ? body.deployments : []).map(mapDeployment);
}

export async function getDeployment(id) {
    const query = withTeam({});
    const body = await vercelFetch('/v13/deployments/' + encodeURIComponent(id) + (query ? '?' + query : ''));
    return body ? mapDeployment(body) : null;
}

export async function createDeployment(options) {
    // No "target" field: the create API answers 400 for target "preview"
    // and builds a preview deployment when the field is left out.
    const body = {
        name: process.env.VERCEL_PROJECT_NAME || 'bsms-web',
        project: projectId(),
        gitSource: {
            type: 'github',
            repoId: process.env.VERCEL_REPO_ID || '1297996978',
            ref: options.ref
        }
    };
    if (options.sha) body.gitSource.sha = options.sha;

    const query = withTeam({ forceNew: '1' });
    const created = await vercelFetch('/v13/deployments?' + query, {
        method: 'POST',
        body: JSON.stringify(body)
    });
    const deployment = created ? mapDeployment(created) : null;

    // The portal must never deploy to production.
    if (deployment && deployment.environment === 'Production') {
        throw new Error('Vercel started a production deployment instead of a preview.');
    }

    return deployment;
}
