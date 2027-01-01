// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

// Inspect the raw DACL so missing ACLs and unrecognized access rules fail closed.
const verifyWindowsTempRoot = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = $env:SARIF_QUICK_FIX_TEMP_ROOT
if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($root)).DriveType -ne 'Fixed') {
    throw 'The temporary directory is not on a local fixed drive.'
}
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
# Current user, SYSTEM, Administrators, and TrustedInstaller.
$trusted = @($user, 'S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
$fullControl = [int][Security.AccessControl.FileSystemRights]::FullControl
function Test-DirectoryAcl($directory) {
    if ($directory.Parent) { Test-DirectoryAcl $directory.Parent }
    if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'The temporary directory path contains a reparse point.'
    }
    $acl = $directory.GetAccessControl()
    $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
    if ($null -eq $descriptor.DiscretionaryAcl -or $descriptor.Owner.Value -notin $trusted) {
        throw 'The temporary directory path has an untrusted owner or no access list.'
    }
    $isTempRoot = $directory.FullName -eq $root
    $inheritsUserAccess = $false
    foreach ($ace in $descriptor.DiscretionaryAcl) {
        if ($ace -isnot [Security.AccessControl.CommonAce] -or $ace.IsCallback) {
            throw 'The temporary directory path has an unsupported access rule.'
        }
        if ($ace.AceQualifier -ne 'AccessAllowed') { continue }
        $flags = [int]$ace.AceFlags
        if ($ace.SecurityIdentifier.Value -in $trusted) {
            # Require file and directory inheritance without NoPropagate; InheritOnly is fine.
            if ($ace.SecurityIdentifier.Value -eq $user -and ($flags -band 7) -eq 3 -and
                ($ace.AccessMask -band $fullControl) -eq $fullControl) { $inheritsUserAccess = $true }
            continue
        }
        # Allow read, execute, and add-child rights on ancestors, but not replacing existing children.
        if ($isTempRoot -or (-not ($flags -band 8) -and ($ace.AccessMask -band (-bnot 0xa01200af)))) {
            throw 'The temporary directory path allows access by other users.'
        }
    }
    if ($isTempRoot -and -not $inheritsUserAccess) {
        throw 'The temporary directory does not pass private permissions to new files and directories.'
    }
}
Test-DirectoryAcl ([IO.DirectoryInfo]::new($root))
`;

async function verifyMacDirectoryAcl(directory: string) {
    const { stdout, stderr } = await promisify(execFile)('/bin/ls', ['-bden', '--', directory], {
        env: { LC_ALL: 'C' }, timeout: 10000,
    });
    const [entry, ...rules] = stdout.trimEnd().split('\n');
    // An @ marker can hide the + marker, so inspect the listed ACL entries either way.
    if (stderr || !/^d[rwxstST-]{9}[+@]?[ \t]/.test(entry) || (entry[10] === '+' && rules.length === 0) ||
        rules.some(rule => !/^\s*\d+: [\da-f-]{36}(?: inherited)? deny [a-z_,]+$/i.test(rule))) {
        throw new Error('Unable to verify private permissions for the quick-fix temporary directory.');
    }
}

export async function getPatchTempRoot() {
    const root = await fs.promises.realpath(os.tmpdir());
    if (process.platform === 'win32') {
        const systemRoot = process.env.SystemRoot;
        if (!systemRoot || !path.isAbsolute(systemRoot) || !/^[a-z]:\\$/i.test(path.parse(root).root)) {
            throw new Error('Unable to verify a private quick-fix temporary directory.');
        }
        const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        try {
            await promisify(execFile)(powershell, [
                '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(verifyWindowsTempRoot, 'utf16le').toString('base64'),
            ], { env: { ...process.env, SARIF_QUICK_FIX_TEMP_ROOT: root }, timeout: 10000, windowsHide: true });
        } catch {
            throw new Error('Unable to verify private permissions for the quick-fix temporary directory.');
        }
    } else {
        const directories = [root];
        while (path.dirname(directories[0]) !== directories[0]) {
            directories.unshift(path.dirname(directories[0]));
        }
        const uid = process.getuid();
        for (const directory of directories) {
            const stats = await fs.promises.lstat(directory);
            // A sticky shared directory cannot be used to replace another user's entries.
            if (!stats.isDirectory() || (stats.uid !== uid && stats.uid !== 0) ||
                ((stats.mode & 0o022) && !(stats.mode & 0o1000))) {
                throw new Error('Unable to verify private permissions for the quick-fix temporary directory.');
            }
            if (process.platform === 'darwin') await verifyMacDirectoryAcl(directory);
        }
    }
    return root;
}
