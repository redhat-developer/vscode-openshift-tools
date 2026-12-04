/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { DeployState } from '../../../src/devfile/componentTypeDescription';
import { deployContextKey, loadDeployState, loadDeployStateFor } from '../../../src/devfile/deployStateFile';

const { expect } = chai;

const CLUSTER = 'https://example-cluster:6443';
const NAMESPACE = 'my-namespace';
const OTHER_CLUSTER = 'https://other-cluster:6443';

function v1State(cluster = CLUSTER, namespace = NAMESPACE): DeployState {
    return {
        version: 1,
        cluster,
        namespace,
        resources: [],
    } as unknown as DeployState;
}

suite('devfile/deployStateFile.ts', () => {
    let componentPath: string;

    setup(async () => {
        componentPath = await fs.mkdtemp(path.join(os.tmpdir(), 'deploystate-test-'));
    });

    teardown(async () => {
        await fs.rm(componentPath, { recursive: true, force: true });
    });

    async function writeState(dirName: string, content: unknown): Promise<void> {
        const dir = path.join(componentPath, dirName);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'deploystate.json'), JSON.stringify(content), 'utf-8');
    }

    suite('loadDeployStateFor()', () => {
        test('returns null when no deploystate.json exists', async () => {
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.be.null;
        });

        test('loads a v1 state from .openshift-toolkit when cluster and namespace match', async () => {
            await writeState('.openshift-toolkit', v1State());
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.deep.equal(v1State());
        });

        test('returns null for a v1 state recorded for a different cluster', async () => {
            await writeState('.openshift-toolkit', v1State(OTHER_CLUSTER, NAMESPACE));
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.be.null;
        });

        test('falls back to the legacy .odo location written by older extension versions', async () => {
            await writeState('.odo', v1State());
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.deep.equal(v1State());
        });

        test('prefers the .openshift-toolkit file over the legacy .odo one', async () => {
            await writeState('.odo', v1State(OTHER_CLUSTER, NAMESPACE));
            await writeState('.openshift-toolkit', v1State());
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.deep.equal(v1State());
        });

        test('loads a v2 state for the matching cluster/namespace key', async () => {
            const state = v1State();
            await writeState('.openshift-toolkit', {
                version: 2,
                deployments: {
                    [deployContextKey(CLUSTER, NAMESPACE)]: state,
                    [deployContextKey(OTHER_CLUSTER, NAMESPACE)]: v1State(OTHER_CLUSTER, NAMESPACE),
                },
            });
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.deep.equal(state);
        });

        test('returns null for a v2 state without an entry for the context', async () => {
            await writeState('.openshift-toolkit', {
                version: 2,
                deployments: {
                    [deployContextKey(OTHER_CLUSTER, NAMESPACE)]: v1State(OTHER_CLUSTER, NAMESPACE),
                },
            });
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.be.null;
        });

        test('returns null for a v2 state in the legacy .odo location', async () => {
            const state = v1State();
            await writeState('.odo', {
                version: 2,
                deployments: { [deployContextKey(CLUSTER, NAMESPACE)]: state },
            });
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.deep.equal(state);
        });

        test('returns null when the state file is invalid JSON', async () => {
            const dir = path.join(componentPath, '.openshift-toolkit');
            await fs.mkdir(dir, { recursive: true });
            await fs.writeFile(path.join(dir, 'deploystate.json'), 'not json', 'utf-8');
            const result = await loadDeployStateFor(CLUSTER, NAMESPACE, componentPath);
            expect(result).to.be.null;
        });
    });

    suite('loadDeployState() legacy fallback', () => {
        test('falls back to the legacy .odo location written by older extension versions', async () => {
            await writeState('.odo', v1State());
            const result = await loadDeployState(componentPath);
            expect(result).to.deep.equal(v1State());
        });
    });
});
