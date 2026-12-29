// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

import assert from 'assert';
import { locationLabel } from './locationLabel';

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
