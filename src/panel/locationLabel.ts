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
