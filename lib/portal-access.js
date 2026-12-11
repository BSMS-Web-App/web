/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Which developer may see and deploy which branch.
 * A null value means every branch. A login that is not listed gets nothing.
 */

export const BRANCH_ACCESS = {
    jellyfishjelly13: null,
    ticklepickle42: ['dev3', 'dev5'],
    justredbacon: ['dev4', 'dev6']
};

function loginKey(login) {
    return String(login || '').trim().toLowerCase();
}

export function isDeveloper(login) {
    return Object.prototype.hasOwnProperty.call(BRANCH_ACCESS, loginKey(login));
}

// Returns null for every branch, or the list of branch names (lower case).
export function assignedBranches(login) {
    const key = loginKey(login);
    if (!Object.prototype.hasOwnProperty.call(BRANCH_ACCESS, key)) return [];
    const list = BRANCH_ACCESS[key];
    return list === null ? null : list.slice();
}

export function canUseBranch(login, ref) {
    const list = assignedBranches(login);
    if (list === null) return true;
    return list.includes(String(ref || '').trim().toLowerCase());
}
