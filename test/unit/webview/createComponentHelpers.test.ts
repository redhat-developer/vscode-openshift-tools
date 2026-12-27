/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import * as fs from 'fs/promises';
import rawFs = require('fs/promises');
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import { isValidProjectFolder } from '../../../src/webview/common-ext/createComponentHelpers';
import { ValidationStatus } from '../../../src/webview/common/validationResult';

const { expect } = chai;

suite('webview/common-ext/createComponentHelpers', () => {
    let root: string;
    let sandbox: sinon.SinonSandbox;

    const writeDevfile = async (folder: string, name: string): Promise<void> => {
        await fs.mkdir(folder, { recursive: true });
        await fs.writeFile(path.join(folder, 'devfile.yaml'), `schemaVersion: 2.2.0\nmetadata:\n  name: ${name}\n`);
    };

    setup(async () => {
        sandbox = sinon.createSandbox();
        // Resolve symlinks/short names (e.g. /var -> /private/var on macOS, RUNNER~1 on
        // Windows) so paths derived here match the realpath-normalized paths the validator
        // returns
        root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ost-folder-validation-')));
    });

    teardown(async () => {
        sandbox.restore();
        await fs.rm(root, { force: true, recursive: true });
    });

    test('returns error for missing folder', async () => {
        const result = await isValidProjectFolder(undefined, 'nodejs');
        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.equal('Please specify a valid folder path');
    });

    test('returns error for missing component name without throwing', async () => {
        const result = await isValidProjectFolder(root, undefined);
        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.equal('Please enter a component name.');
    });

    test('returns error for empty component name without throwing', async () => {
        const result = await isValidProjectFolder(root, '   ');
        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.equal('Please enter a component name.');
    });

    test('allows an existing empty target folder', async () => {
        const child = path.join(root, 'nodejs');
        await fs.mkdir(child);
        const result = await isValidProjectFolder(root, 'nodejs');
        expect(result.status).to.equal(ValidationStatus.ok);
        expect(result.message).to.include('Component will be created in existing folder');
        expect(result.existingComponentNotInWorkspace).to.be.undefined;
    });

    test('warns when the project folder does not exist yet', async () => {
        const result = await isValidProjectFolder(path.join(root, 'missing'), 'nodejs');
        expect(result.status).to.equal(ValidationStatus.warning);
        expect(result.message).to.include('Project can be created in');
    });

    test('blocks a non-empty target folder without a component', async () => {
        const child = path.join(root, 'nodejs');
        await fs.mkdir(child);
        await fs.writeFile(path.join(child, 'notes.txt'), 'leftover');
        const result = await isValidProjectFolder(root, 'nodejs');
        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.include('exists and is not empty');
    });

    test('blocks an existing component that is part of the workspace', async () => {
        const child = path.join(root, 'nodejs');
        await writeDevfile(child, 'nodejs');
        const result = await isValidProjectFolder(root, 'nodejs', [child]);
        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.include('already in the workspace');
        expect(result.existingComponentNotInWorkspace).to.be.undefined;
    });

    test('blocks an existing component not in the workspace and flags it', async () => {
        const child = path.join(root, 'nodejs');
        await writeDevfile(child, 'nodejs');
        const result = await isValidProjectFolder(root, 'nodejs', [path.join(root, 'other-ws')]);
        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.include('not in the workspace');
        expect(result.existingComponentNotInWorkspace).to.equal(child);
    });

    test('warns when a component with the same name exists in another workspace folder', async () => {
        const otherWs = path.join(root, 'sub1');
        await writeDevfile(otherWs, 'nodejs');
        const result = await isValidProjectFolder(root, 'nodejs', [otherWs]);
        expect(result.status).to.equal(ValidationStatus.warning);
        expect(result.message).to.equal(`A component named 'nodejs' already exists in ${otherWs}`);
        expect(result.existingComponentNotInWorkspace).to.be.undefined;
    });

    test('does not warn about duplicate names when the target already errors', async () => {
        const child = path.join(root, 'nodejs');
        await writeDevfile(child, 'nodejs');
        const otherWs = path.join(root, 'sub1');
        await writeDevfile(otherWs, 'nodejs');
        const result = await isValidProjectFolder(root, 'nodejs', [otherWs]);
        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.include('not in the workspace');
    });

    test('blocks a target path that exists as a file', async () => {
        await fs.writeFile(path.join(root, 'nodejs'), 'not a folder');

        const result = await isValidProjectFolder(root, 'nodejs');

        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.include('exists and is not a folder');
    });

    test('blocks a target folder that is not writable', async () => {
        const child = path.join(root, 'nodejs');
        await fs.mkdir(child);
        // Simulate EACCES on the child's write check only; this behaves the same on every
        // platform (directory permissions cannot be expressed portably, e.g. on Windows)
        const realAccess = rawFs.access;
        sandbox.stub<any, any>(rawFs, 'access').callsFake((target: string, mode?: number) =>
            target === child && mode === rawFs.constants.W_OK
                ? Promise.reject(Object.assign(new Error('EACCES: permission denied, access'), { code: 'EACCES' }))
                : realAccess(target, mode));

        const result = await isValidProjectFolder(root, 'nodejs');

        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.include('is not writable');
    });

    test('treats a target folder that cannot be inspected as not a folder', async () => {
        const child = path.join(root, 'nodejs');
        await fs.mkdir(child);
        // access() succeeds but stat() fails - the defensive catch path
        const realStat = rawFs.stat;
        sandbox.stub<any, any>(rawFs, 'stat').callsFake((target: string) =>
            target === child
                ? Promise.reject(Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }))
                : realStat(target));

        const result = await isValidProjectFolder(root, 'nodejs');

        expect(result.status).to.equal(ValidationStatus.error);
        expect(result.message).to.include('exists and is not a folder');
    });

    test('ignores a duplicate component whose devfile cannot be read', async () => {
        const otherWs = path.join(root, 'sub1');
        await fs.mkdir(otherWs);
        // A directory shadowing the devfile: access() succeeds but reading it fails
        await fs.mkdir(path.join(otherWs, 'devfile.yaml'));

        const result = await isValidProjectFolder(root, 'nodejs', [otherWs]);

        expect(result.status).to.equal(ValidationStatus.ok);
        expect(result.message).to.include('Project will be created in');
        expect(result.message).to.not.include('already exists');
    });
});
