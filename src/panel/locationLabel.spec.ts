// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

import assert from 'assert';
import { locationLabel, locationPath } from './locationLabel';

describe('locationLabel', () => {
    it('displays spaces in both plain and escaped file names', () => {
        assert.strictEqual(locationLabel('Privacy Policy.md').file, 'Privacy Policy.md');
        assert.strictEqual(locationLabel('Privacy%20Policy.md').file, 'Privacy Policy.md');
    });

    it('decodes the directory and file once, after splitting the path', () => {
        assert.deepStrictEqual(locationLabel('file:///my%20docs/caf%C3%A9%2F%2520.md?rev=1#L2'), {
            file: 'café/%20.md',
            path: 'my docs'
        });
    });

    it('keeps malformed escapes readable and handles missing locations', () => {
        assert.deepStrictEqual(locationLabel('my%20docs/100% ready.md'), { file: '100% ready.md', path: 'my docs' });
        assert.strictEqual(locationLabel('report%FF.txt').file, 'report%FF.txt');
        assert.deepStrictEqual(locationLabel(''), { file: '', path: '' });
    });
});

describe('locationPath', () => {
    it('distinguishes files with the same name in the result details', () => {
        assert.strictEqual(locationPath('common/dispatcher/README.md'), 'common/dispatcher/README.md');
        assert.strictEqual(locationPath('docs/README.md'), 'docs/README.md');
        assert.strictEqual(locationPath('README.md'), 'README.md');
        assert.strictEqual(locationPath('../other/README.md'), '../other/README.md');
    });

    it('displays the decoded path without a URI query or fragment', () => {
        assert.strictEqual(locationPath('file:///my%20docs/caf%C3%A9%23.md'), '/my docs/café#.md');
        assert.strictEqual(locationPath('https://example.org/docs/%2520.md?rev=1#L2'), '/docs/%20.md');
        assert.strictEqual(locationPath('notes/draft%3F.md?rev=1#L2'), 'notes/draft?.md');
        assert.strictEqual(locationPath('file:/work/README.md'), '/work/README.md');
        assert.strictEqual(locationPath('file://server/share/notes.md'), '//server/share/notes.md');
        assert.strictEqual(locationPath('C:/repo/notes.md'), 'C:/repo/notes.md');
        assert.strictEqual(locationPath('docs/100%/report%FF.txt'), 'docs/100%/report%FF.txt');
    });

    it('drops the leading slash only for local file URIs with a drive letter', () => {
        assert.strictEqual(locationPath('file:///c%3A/my%20docs/notes.md'), 'c:/my docs/notes.md');
        assert.strictEqual(locationPath('file:///D:/repo/notes.md'), 'D:/repo/notes.md');
        assert.strictEqual(locationPath('file://server/C:/notes.md'), '//server/C:/notes.md');
        assert.strictEqual(locationPath('https://example.org/C:/notes.md'), '/C:/notes.md');
    });

    it('shows a placeholder when the location has no URI', () => {
        assert.strictEqual(locationPath(undefined), '-');
        assert.strictEqual(locationPath(''), '-');
    });
});
