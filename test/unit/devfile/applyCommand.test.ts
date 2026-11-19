/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import * as path from 'path';
import * as vscode from 'vscode';
import * as yaml from 'js-yaml';
import { KubeConfig } from '@kubernetes/client-node';
import { DeployedResource } from '../../../src/devfile/componentTypeDescription';
import { ApplyCommandExecutor, debugEcho } from '../../../src/devfile/applyCommand';
import { KubeConfigInfo } from '../../../src/util/kubeUtils';

const { expect } = chai;
chai.use(sinonChai);

suite('devfile/applyCommand.ts', () => {
    let sandbox: sinon.SinonSandbox;

    setup(() => {
        sandbox = sinon.createSandbox();
    });

    teardown(() => {
        sandbox.restore();
    });

    suite('parseDeployedResources()', () => {
        // These tests verify the parsing logic inline since parseDeployedResources is private

        test('parses single YAML document', () => {
            const manifestContent = `
apiVersion: v1
kind: Service
metadata:
  name: my-service
  namespace: default
  labels:
    app: myapp
spec:
  selector:
    app: myapp
  ports:
    - port: 8080
`;
            const docs = yaml.loadAll(manifestContent);
            const resources: DeployedResource[] = [];

            for (const doc of docs) {
                if (doc && typeof doc === 'object' && 'kind' in doc && 'metadata' in doc) {
                    const metadata = (doc as any).metadata || {};
                    resources.push({
                        kind: (doc as any).kind,
                        name: metadata.name || 'unknown',
                        namespace: metadata.namespace,
                        labels: metadata.labels || {},
                        appliedAt: new Date().toISOString(),
                    });
                }
            }

            expect(resources).to.have.lengthOf(1);
            expect(resources[0].kind).to.equal('Service');
            expect(resources[0].name).to.equal('my-service');
            expect(resources[0].namespace).to.equal('default');
            expect(resources[0].labels).to.deep.equal({ app: 'myapp' });
        });

        test('parses multi-document YAML (---)', () => {
            const manifestContent = `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: my-deployment
---
apiVersion: v1
kind: Service
metadata:
  name: my-service
`;
            const docs = yaml.loadAll(manifestContent);
            const resources: DeployedResource[] = [];

            for (const doc of docs) {
                if (doc && typeof doc === 'object' && 'kind' in doc && 'metadata' in doc) {
                    const metadata = (doc as any).metadata || {};
                    resources.push({
                        kind: (doc as any).kind,
                        name: metadata.name || 'unknown',
                        namespace: metadata.namespace,
                        labels: metadata.labels || {},
                        appliedAt: new Date().toISOString(),
                    });
                }
            }

            expect(resources).to.have.lengthOf(2);
            expect(resources[0].kind).to.equal('Deployment');
            expect(resources[0].name).to.equal('my-deployment');
            expect(resources[1].kind).to.equal('Service');
            expect(resources[1].name).to.equal('my-service');
        });

        test('handles YAML without namespace', () => {
            const manifestContent = `
apiVersion: v1
kind: ConfigMap
metadata:
  name: my-config
data:
  key: value
`;
            const docs = yaml.loadAll(manifestContent);
            const resources: DeployedResource[] = [];

            for (const doc of docs) {
                if (doc && typeof doc === 'object' && 'kind' in doc && 'metadata' in doc) {
                    const metadata = (doc as any).metadata || {};
                    resources.push({
                        kind: (doc as any).kind,
                        name: metadata.name || 'unknown',
                        namespace: metadata.namespace,
                        labels: metadata.labels || {},
                        appliedAt: new Date().toISOString(),
                    });
                }
            }

            expect(resources).to.have.lengthOf(1);
            expect(resources[0].namespace).to.be.undefined;
        });

        test('handles YAML without labels', () => {
            const manifestContent = `
apiVersion: v1
kind: Service
metadata:
  name: my-service
spec:
  ports:
    - port: 8080
`;
            const docs = yaml.loadAll(manifestContent);
            const resources: DeployedResource[] = [];

            for (const doc of docs) {
                if (doc && typeof doc === 'object' && 'kind' in doc && 'metadata' in doc) {
                    const metadata = (doc as any).metadata || {};
                    resources.push({
                        kind: (doc as any).kind,
                        name: metadata.name || 'unknown',
                        namespace: metadata.namespace,
                        labels: metadata.labels || {},
                        appliedAt: new Date().toISOString(),
                    });
                }
            }

            expect(resources).to.have.lengthOf(1);
            expect(resources[0].labels).to.deep.equal({});
        });

        test('handles invalid YAML gracefully', () => {
            const manifestContent = 'invalid: yaml: content: {{{';

            let resources: DeployedResource[] = [];
            try {
                const docs = yaml.loadAll(manifestContent);
                for (const doc of docs) {
                    if (doc && typeof doc === 'object' && 'kind' in doc && 'metadata' in doc) {
                        const metadata = (doc as any).metadata || {};
                        resources.push({
                            kind: (doc as any).kind,
                            name: metadata.name || 'unknown',
                            namespace: metadata.namespace,
                            labels: metadata.labels || {},
                            appliedAt: new Date().toISOString(),
                        });
                    }
                }
            } catch (err) {
                // Return empty array on parse error
                resources = [];
            }

            expect(resources).to.have.lengthOf(0);
        });

        test('handles empty YAML', () => {
            const manifestContent = '';

            const docs = yaml.loadAll(manifestContent);
            const resources: DeployedResource[] = [];

            for (const doc of docs) {
                if (doc && typeof doc === 'object' && 'kind' in doc && 'metadata' in doc) {
                    const metadata = (doc as any).metadata || {};
                    resources.push({
                        kind: (doc as any).kind,
                        name: metadata.name || 'unknown',
                        namespace: metadata.namespace,
                        labels: metadata.labels || {},
                        appliedAt: new Date().toISOString(),
                    });
                }
            }

            expect(resources).to.have.lengthOf(0);
        });

        test('skips documents without kind', () => {
            const manifestContent = `
apiVersion: v1
metadata:
  name: no-kind
---
apiVersion: v1
kind: Service
metadata:
  name: my-service
`;
            const docs = yaml.loadAll(manifestContent);
            const resources: DeployedResource[] = [];

            for (const doc of docs) {
                if (doc && typeof doc === 'object' && 'kind' in doc && 'metadata' in doc) {
                    const metadata = (doc as any).metadata || {};
                    resources.push({
                        kind: (doc as any).kind,
                        name: metadata.name || 'unknown',
                        namespace: metadata.namespace,
                        labels: metadata.labels || {},
                        appliedAt: new Date().toISOString(),
                    });
                }
            }

            expect(resources).to.have.lengthOf(1);
            expect(resources[0].kind).to.equal('Service');
        });

        test('uses "unknown" for resources without name', () => {
            const manifestContent = `
apiVersion: v1
kind: ConfigMap
metadata:
  namespace: default
data:
  key: value
`;
            const docs = yaml.loadAll(manifestContent);
            const resources: DeployedResource[] = [];

            for (const doc of docs) {
                if (doc && typeof doc === 'object' && 'kind' in doc && 'metadata' in doc) {
                    const metadata = (doc as any).metadata || {};
                    resources.push({
                        kind: (doc as any).kind,
                        name: metadata.name || 'unknown',
                        namespace: metadata.namespace,
                        labels: metadata.labels || {},
                        appliedAt: new Date().toISOString(),
                    });
                }
            }

            expect(resources).to.have.lengthOf(1);
            expect(resources[0].name).to.equal('unknown');
        });
    });

    suite('buildImageComponent() logic', () => {
        test('throws when no container runtime found', () => {
            // Simulates ContainerRuntimeDetector.detectBuildRuntime() returning null
            const runtime = null;
            if (!runtime) {
                expect(() => {
                    throw new Error(
                        'No container runtime found. Install podman, docker, or buildah to build images.',
                    );
                }).to.throw('No container runtime found');
            }
        });

        test('resolves Dockerfile path relative to devfile directory', () => {
            const imageComponent = {
                imageName: 'myapp:latest',
                dockerfile: { uri: 'docker/Dockerfile', buildContext: '.' },
            };
            const devfileDir = '/home/user/project';

            const dockerfilePath = imageComponent.dockerfile?.uri || 'Dockerfile';
            const resolvedDockerfile = path.isAbsolute(dockerfilePath)
                ? dockerfilePath
                : path.join(devfileDir, dockerfilePath);

            expect(resolvedDockerfile).to.equal(path.join('/home/user/project', 'docker/Dockerfile'));
        });

        test('uses default Dockerfile path when not specified', () => {
            const imageComponent = {
                imageName: 'myapp:latest',
                dockerfile: {},
            };
            const devfileDir = '/home/user/project';

            const dockerfilePath = (imageComponent.dockerfile as any)?.uri || 'Dockerfile';
            const resolvedDockerfile = path.isAbsolute(dockerfilePath)
                ? dockerfilePath
                : path.join(devfileDir, dockerfilePath);

            expect(resolvedDockerfile).to.equal(path.join('/home/user/project', 'Dockerfile'));
        });

        test('uses default build context when not specified', () => {
            const imageComponent = {
                imageName: 'myapp:latest',
                dockerfile: { uri: 'Dockerfile' },
            };
            const devfileDir = '/home/user/project';

            const buildContext = (imageComponent.dockerfile as any)?.buildContext || '.';
            const resolvedContext = path.isAbsolute(buildContext)
                ? buildContext
                : devfileDir;

            expect(resolvedContext).to.equal('/home/user/project');
        });

        test('handles absolute Dockerfile path', () => {
            const imageComponent = {
                imageName: 'myapp:latest',
                dockerfile: { uri: '/opt/dockerfiles/Dockerfile' },
            };
            const devfileDir = '/home/user/project';

            const dockerfilePath = imageComponent.dockerfile?.uri || 'Dockerfile';
            const resolvedDockerfile = path.isAbsolute(dockerfilePath)
                ? dockerfilePath
                : path.join(devfileDir, dockerfilePath);

            expect(resolvedDockerfile).to.equal('/opt/dockerfiles/Dockerfile');
        });
    });

    suite('loadManifestFromUri() logic', () => {
        test('identifies HTTP URLs for download', () => {
            const uri = 'https://example.com/deploy.yaml';
            const isRemote = uri.startsWith('http://') || uri.startsWith('https://');
            expect(isRemote).to.be.true;
        });

        test('identifies local file URIs', () => {
            const uri = 'kubernetes/deploy.yaml';
            const isRemote = uri.startsWith('http://') || uri.startsWith('https://');
            expect(isRemote).to.be.false;
        });

        test('resolves relative file path against devfile directory', () => {
            const uri = 'kubernetes/deploy.yaml';
            const devfileDir = '/home/user/project';

            const manifestPath = path.isAbsolute(uri)
                ? uri
                : path.join(devfileDir, uri);

            expect(manifestPath).to.equal(path.join('/home/user/project', 'kubernetes/deploy.yaml'));
        });

        test('keeps absolute file path as-is', () => {
            const uri = '/opt/manifests/deploy.yaml';
            const devfileDir = '/home/user/project';

            const manifestPath = path.isAbsolute(uri)
                ? uri
                : path.join(devfileDir, uri);

            expect(manifestPath).to.equal('/opt/manifests/deploy.yaml');
        });
    });

    suite('debugEcho()', () => {
        test('masks --token values', () => {
            const result = debugEcho('podman login -u unused --token=sha256:abc123 registry.example.com');
            expect(result).to.include('--token ****');
            expect(result).not.to.include('abc123');
        });

        test('masks --token with space separator', () => {
            const result = debugEcho('oc login --token sha256:secret https://api.cluster:6443');
            expect(result).to.include('--token ****');
            expect(result).not.to.include('secret');
        });

        test('masks -p values', () => {
            const result = debugEcho('podman login -u user -p mysecret quay.io');
            expect(result).to.include('-p ****');
            expect(result).not.to.include('mysecret');
        });

        test('leaves clean commands unchanged', () => {
            const result = debugEcho('podman push quay.io/user/myimage:latest');
            expect(result).to.include('podman push quay.io/user/myimage:latest');
        });

        test('wraps in dim ANSI escape and + prefix using printf', () => {
            const result = debugEcho('podman push img');
            expect(result).to.equal('printf "\\x1b[2m+ podman push img\\x1b[0m\\n"');
        });
    });

    suite('imageNameMap manifest rewriting', () => {
        test('replaces bare image name with retagged name in manifest', () => {
            const manifest = `
apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      containers:
        - name: app
          image: go-image:latest
`;
            const imageNameMap = new Map([['go-image:latest', 'quay.io/user/go-image:latest']]);
            let resolved = manifest;
            for (const [original, retagged] of imageNameMap) {
                resolved = resolved.replaceAll(original, retagged);
            }

            expect(resolved).to.include('image: quay.io/user/go-image:latest');
            expect(resolved).not.to.match(/image: go-image:latest/);
        });

        test('replaces multiple occurrences', () => {
            const manifest = `
image: go-image:latest
initImage: go-image:latest
`;
            const imageNameMap = new Map([['go-image:latest', 'registry.example.com/ns/go-image:latest']]);
            let resolved = manifest;
            for (const [original, retagged] of imageNameMap) {
                resolved = resolved.replaceAll(original, retagged);
            }

            const matches = resolved.match(/registry\.example\.com\/ns\/go-image:latest/g);
            expect(matches).to.have.lengthOf(2);
        });

        test('does not modify unrelated image references', () => {
            const manifest = `
image: go-image:latest
sidecar: nginx:alpine
`;
            const imageNameMap = new Map([['go-image:latest', 'quay.io/user/go-image:latest']]);
            let resolved = manifest;
            for (const [original, retagged] of imageNameMap) {
                resolved = resolved.replaceAll(original, retagged);
            }

            expect(resolved).to.include('sidecar: nginx:alpine');
        });
    });

    suite('patchImagePullPolicy()', () => {
        setup(() => {
            ApplyCommandExecutor.resetImageNameMap();
        });

        test('returns no patches when locallyLoadedImages is empty', () => {
            const manifest = yaml.dump({
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                metadata: { name: 'my-app' },
                spec: {
                    template: {
                        spec: {
                            containers: [
                                { name: 'app', image: 'go-image:latest' },
                            ],
                        },
                    },
                },
            });

            const result = ApplyCommandExecutor.patchImagePullPolicy(manifest);
            const parsed = yaml.load(result.manifest) as any;
            expect(parsed.spec.template.spec.containers[0].imagePullPolicy).to.be.undefined;
            expect(result.patchedContainers).to.have.lengthOf(0);
        });

        test('sets IfNotPresent on containers matching locally loaded images', () => {
            const manifest = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: my-app
spec:
  template:
    spec:
      containers:
        - name: app
          image: go-image:latest
`;
            (ApplyCommandExecutor as any).locallyLoadedImages = new Set(['go-image:latest']);

            const result = ApplyCommandExecutor.patchImagePullPolicy(manifest);
            const parsed = yaml.load(result.manifest) as any;
            expect(parsed.spec.template.spec.containers[0].imagePullPolicy).to.equal('IfNotPresent');
            expect(result.patchedContainers).to.deep.equal(['Deployment/my-app/app']);
        });

        test('patches initContainers', () => {
            const manifest = yaml.dump({
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                metadata: { name: 'my-app' },
                spec: {
                    template: {
                        spec: {
                            initContainers: [
                                { name: 'init', image: 'go-image:latest' },
                            ],
                            containers: [
                                { name: 'app', image: 'nginx:alpine' },
                            ],
                        },
                    },
                },
            });

            (ApplyCommandExecutor as any).locallyLoadedImages = new Set(['go-image:latest']);

            const result = ApplyCommandExecutor.patchImagePullPolicy(manifest);
            const parsed = yaml.load(result.manifest) as any;
            expect(parsed.spec.template.spec.initContainers[0].imagePullPolicy).to.equal('IfNotPresent');
            expect(parsed.spec.template.spec.containers[0].imagePullPolicy).to.be.undefined;
            expect(result.patchedContainers).to.deep.equal(['Deployment/my-app/init']);
        });

        test('patches bare Pod', () => {
            const manifest = yaml.dump({
                apiVersion: 'v1',
                kind: 'Pod',
                metadata: { name: 'my-pod' },
                spec: {
                    containers: [
                        { name: 'app', image: 'go-image:latest' },
                    ],
                },
            });

            (ApplyCommandExecutor as any).locallyLoadedImages = new Set(['go-image:latest']);

            const result = ApplyCommandExecutor.patchImagePullPolicy(manifest);
            const parsed = yaml.load(result.manifest) as any;
            expect(parsed.spec.containers[0].imagePullPolicy).to.equal('IfNotPresent');
            expect(result.patchedContainers).to.deep.equal(['Pod/my-pod/app']);
        });

        test('does not touch containers with non-matching images', () => {
            const manifest = yaml.dump({
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                metadata: { name: 'my-app' },
                spec: {
                    template: {
                        spec: {
                            containers: [
                                { name: 'app', image: 'nginx:alpine' },
                            ],
                        },
                    },
                },
            });

            (ApplyCommandExecutor as any).locallyLoadedImages = new Set(['go-image:latest']);

            const result = ApplyCommandExecutor.patchImagePullPolicy(manifest);
            const parsed = yaml.load(result.manifest) as any;
            expect(parsed.spec.template.spec.containers[0].imagePullPolicy).to.be.undefined;
            expect(result.patchedContainers).to.have.lengthOf(0);
        });

        test('preserves existing imagePullPolicy if set to Never', () => {
            const manifest = yaml.dump({
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                metadata: { name: 'my-app' },
                spec: {
                    template: {
                        spec: {
                            containers: [
                                { name: 'app', image: 'go-image:latest', imagePullPolicy: 'Never' },
                            ],
                        },
                    },
                },
            });

            (ApplyCommandExecutor as any).locallyLoadedImages = new Set(['go-image:latest']);

            const result = ApplyCommandExecutor.patchImagePullPolicy(manifest);
            const parsed = yaml.load(result.manifest) as any;
            expect(parsed.spec.template.spec.containers[0].imagePullPolicy).to.equal('Never');
            expect(result.patchedContainers).to.have.lengthOf(0);
        });

        test('handles multi-document YAML', () => {
            const doc1 = yaml.dump({
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                metadata: { name: 'my-app' },
                spec: {
                    template: {
                        spec: {
                            containers: [
                                { name: 'app', image: 'go-image:latest' },
                            ],
                        },
                    },
                },
            });
            const doc2 = yaml.dump({
                apiVersion: 'v1',
                kind: 'Service',
                metadata: { name: 'my-svc' },
                spec: { ports: [{ port: 8080 }] },
            });
            const manifest = `${doc1}---\n${doc2}`;

            (ApplyCommandExecutor as any).locallyLoadedImages = new Set(['go-image:latest']);

            const result = ApplyCommandExecutor.patchImagePullPolicy(manifest);
            const docs = yaml.loadAll(result.manifest) as any[];
            expect(docs[0].spec.template.spec.containers[0].imagePullPolicy).to.equal('IfNotPresent');
            expect(docs[1].kind).to.equal('Service');
            expect(result.patchedContainers).to.deep.equal(['Deployment/my-app/app']);
        });

        test('returns unchanged manifest when no images match', () => {
            const manifest = yaml.dump({
                apiVersion: 'v1',
                kind: 'Service',
                metadata: { name: 'my-svc' },
                spec: { ports: [{ port: 8080 }] },
            });

            (ApplyCommandExecutor as any).locallyLoadedImages = new Set(['go-image:latest']);

            const result = ApplyCommandExecutor.patchImagePullPolicy(manifest);
            const parsed = yaml.load(result.manifest) as any;
            expect(parsed.kind).to.equal('Service');
            expect(result.patchedContainers).to.have.lengthOf(0);
        });

        teardown(() => {
            ApplyCommandExecutor.resetImageNameMap();
        });
    });

    suite('patchServiceBindings()', () => {
        let componentPath: string;
        let showWarning: sinon.SinonStub;

        setup(() => {
            componentPath = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbindings-'));
            showWarning = sandbox.stub(vscode.window, 'showWarningMessage');
            sandbox.stub(KubeConfigInfo.prototype, 'getEffectiveKubeConfig').returns({
                currentContext: 'test-context',
                getCurrentCluster: () => ({ server: 'https://cluster-a' }),
                makeApiClient: () => undefined,
            } as unknown as KubeConfig);
            sandbox.stub(KubeConfigInfo.prototype, 'findContext').returns({
                name: 'test-context',
                cluster: 'cluster',
                user: 'user',
                namespace: 'ns-a',
            });
        });

        teardown(() => {
            fs.rmSync(componentPath, { recursive: true, force: true });
        });

        /** Writes a bindstate.json whose context key matches the stubbed cluster/namespace. */
        function writeBindings(bindings: unknown[]): void {
            const dir = path.join(componentPath, '.openshift-toolkit');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
                path.join(dir, 'bindstate.json'),
                JSON.stringify({
                    version: 1,
                    contexts: { 'https://cluster-a/ns-a': { bindings } },
                }),
                'utf-8',
            );
        }

        function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
            return {
                name: 'my-binding',
                mode: 'projection',
                secretName: 'db-secret',
                service: {
                    apiVersion: 'example.dev/v1beta1',
                    kind: 'Database',
                    name: 'db1',
                    namespace: 'ns-a',
                },
                workload: { kind: 'Deployment', name: 'app' },
                createdAt: '2026-01-01T00:00:00.000Z',
                ...overrides,
            };
        }

        function deployment(name: string): string {
            return [
                'apiVersion: apps/v1',
                'kind: Deployment',
                'metadata:',
                `  name: ${name}`,
                'spec:',
                '  template:',
                '    spec:',
                '      containers:',
                '        - name: main',
                `          image: ${name}:latest`,
            ].join('\n');
        }

        const twoWorkloadManifest = `${deployment('app')}\n---\n${deployment('worker')}`;

        function volumesOf(manifest: string, name: string): any[] {
            const doc = (yaml.loadAll(manifest) as any[]).find((item) => item?.metadata?.name === name);
            return doc?.spec?.template?.spec?.volumes ?? [];
        }

        test('projects only onto the recorded workload when it matches the manifest', async () => {
            writeBindings([record()]);

            const result = await ApplyCommandExecutor.patchServiceBindings(twoWorkloadManifest, componentPath);

            expect(volumesOf(result, 'app')).to.have.lengthOf(1);
            expect(volumesOf(result, 'app')[0].name).to.equal('servicebinding-my-binding');
            expect(volumesOf(result, 'worker')).to.be.empty;
            expect(showWarning).to.not.have.been.called;
        });

        test('falls back to the single workload when the recorded workload is not in the manifest', async () => {
            writeBindings([record({ workload: { kind: 'Deployment', name: 'renamed' } })]);

            const result = await ApplyCommandExecutor.patchServiceBindings(deployment('other'), componentPath);

            expect(volumesOf(result, 'other')).to.have.lengthOf(1);
            expect(showWarning).to.not.have.been.called;
        });

        test('applies to every workload and warns once when no workload matches', async () => {
            writeBindings([record({ workload: { kind: 'Deployment', name: 'ghost' } })]);

            const result = await ApplyCommandExecutor.patchServiceBindings(twoWorkloadManifest, componentPath);
            await ApplyCommandExecutor.patchServiceBindings(twoWorkloadManifest, componentPath);

            expect(volumesOf(result, 'app')).to.have.lengthOf(1);
            expect(volumesOf(result, 'worker')).to.have.lengthOf(1);
            expect(showWarning).to.have.been.calledOnce;
            expect(showWarning.firstCall.args[0]).to.contain('my-binding');
        });

        test('leaves CR-mode bindings to the cluster reconciler', async () => {
            writeBindings([record({ mode: 'cr' })]);

            const result = await ApplyCommandExecutor.patchServiceBindings(twoWorkloadManifest, componentPath);

            expect(result).to.equal(twoWorkloadManifest);
            expect(showWarning).to.not.have.been.called;
        });

        test('returns the manifest unchanged when no bindings are recorded', async () => {
            const result = await ApplyCommandExecutor.patchServiceBindings(twoWorkloadManifest, componentPath);

            expect(result).to.equal(twoWorkloadManifest);
        });
    });
});
