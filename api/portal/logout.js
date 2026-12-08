/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { clearCookie, noStore, PORTAL_COOKIE } from '../../lib/portal-auth.js';

export default function handler(req, res) {
    noStore(res);

    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    clearCookie(res, PORTAL_COOKIE);
    return res.status(200).json({ ok: true });
}
