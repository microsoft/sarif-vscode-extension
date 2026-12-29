// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

import '../shared/extension';

function decodeLabel(value: string) {
    // Decode runs of escaped bytes together for UTF-8, leaving literal percent signs alone.
    return value.replace(/(?:%[0-9a-f]{2})+/gi, bytes => {
        try {
            return decodeURIComponent(bytes);
        } catch {
            return bytes;
        }
    });
}

export function locationLabel(uri: string) {
    const { pathname } = new URL(uri, 'file:');
    // Split first so an escaped slash in a file name can't change its directory.
    return { file: decodeLabel(pathname.file), path: decodeLabel(pathname.path) };
}

export function locationPath(uri?: string) {
    if (!uri) return '-';
    // Keep drive letters and leading ../ segments intact for paths without a URL scheme.
    if (/^[a-z][a-z\d+.-]+:\//i.test(uri)) {
        try {
            const { protocol, host, pathname } = new URL(uri);
            const path = decodeLabel(pathname);
            if (protocol !== 'file:') return path;
            if (host) return '//' + host + path;
            // Firefox can drop the host of a file URL. Only strip the slash for local drives.
            if (/^file:\/\/[^/]/i.test(uri)) return path;
            return path.replace(/^\/([a-z]:\/)/i, '$1');
        } catch {
            // Fall back to the reported path for malformed URLs.
        }
    }
    return decodeLabel(uri.split(/[?#]/, 1)[0]) || '-';
}
