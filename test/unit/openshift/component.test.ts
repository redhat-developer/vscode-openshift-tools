/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/
/* eslint-disable @typescript-eslint/no-unused-vars */

import * as chai from 'chai';
import { PathLike, RmOptions } from 'fs-extra';
import * as fs from 'fs/promises';
import * as path from 'path';
import pq from 'proxyquire';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import * as vscode from 'vscode';
import { CliChannel } from '../../../src/cli';
import { ComponentInfo, ComponentsTreeDataProvider } from '../../../src/componentsView';
import { DevfileInfo } from '../../../src/devfile-registry/devfileInfo';
import { DevfileRegistry } from '../../../src/devfile-registry/devfileRegistryWrapper';
import { Oc } from '../../../src/oc/ocWrapper';
import { Project } from '../../../src/oc/project';
import { CommandProvider } from '../../../src/devfile/componentTypeDescription';
import { ComponentWorkspaceFolder, ComponentWorkspace } from '../../../src/devfile/workspace';
import * as openShiftComponent from '../../../src/openshift/component';
import { Util } from '../../../src/util/async';
import { Util as fsp } from '../../../src/util/utils';
import { OpenShiftTerminalManager } from '../../../src/webview/openshift-terminal/openShiftTerminal';
import { comp1Folder, comp2Folder } from '../../fixtures';
import { DevfileCommandRunner } from '../../../src/devfile/devfileCommandRunner';
import { VsCommandError } from '../../../src/vscommand';

const { expect } = chai;
chai.use(sinonChai);

suite('OpenShift/Component', function () {
    let sandbox: sinon.SinonSandbox;
    let ocExecStub: sinon.SinonStub; let describeComponentStub: sinon.SinonStub;
    const fixtureFolder = path.join(__dirname, '..', '..', '..', 'test', 'fixtures').normalize();
    const comp1Uri = vscode.Uri.file(path.join(fixtureFolder, 'components', 'comp1'));
    const comp2Uri = vscode.Uri.file(path.join(fixtureFolder, 'components', 'comp2'));
    const wsFolder1 = { uri: comp1Uri, index: 0, name: 'comp1' };
    const wsFolder2 = { uri: comp2Uri, index: 1, name: 'comp2' };
    const projectItem = { name: 'myproject', active: false } as Project;
    const componentItem1: ComponentWorkspaceFolder = {
        contextPath: comp1Folder,
        component: {
            devfilePath: `${path.join(fixtureFolder, 'components', 'comp1', 'devfile.yaml')}`,
            devfileData: {
                devfile: {
                    schemaVersion: '2.1.0',
                    metadata: {
                        name: 'comp1',
                        version: '2.0.1',
                        displayName: 'React',
                        description: 'React is a free and open-source front-end JavaScript library for building user interfaces based on UI components. It is maintained by Meta and a community of individual developers and companies.',
                        tags: [
                            'Node.js',
                            'React'
                        ],
                        icon: 'https://raw.githubusercontent.com/devfile-samples/devfile-stack-icons/main/react.svg',
                        projectType: 'React',
                        language: 'Typescript',
                    },
                    parent: null,
                    starterProjects: [
                        {
                            name: 'nodejs-react-starter'
                        }
                    ],
                    components: [
                        {
                            name: 'runtime',
                            container: {
                                image: 'registry.access.redhat.com/ubi8/nodejs-16:latest',
                                memoryLimit: '1024Mi',
                                endpoints: [
                                    {
                                        name: 'http-react',
                                        targetPort: 3000
                                    }
                                ],
                                mountSources: false,
                                volumeMounts: [],
                            }
                        }
                    ],
                    commands: [
                        {
                            id: 'install',
                            exec: {
                                group: {
                                    kind: 'build',
                                    isDefault: true
                                },
                                commandLine: 'npm install',
                                component: 'runtime',
                                workingDir: '${PROJECT_SOURCE}'
                            }
                        },
                        {
                            id: 'run',
                            exec: {
                                group: {
                                    kind: 'run',
                                    isDefault: true
                                },
                                commandLine: 'npm run dev',
                                component: 'runtime',
                                workingDir: '${PROJECT_SOURCE}'
                            }
                        }
                    ],
                    events: {
                        postStart: []
                    }
                },
                commands: [],
                supportedFeatures: {
                    debug: true,
                    deploy: true,
                    dev: true
                }
            },
            runningIn: null,
            runningOn: null,
            managedBy: 'openshift-toolkit',
            devForwardedPorts: []
        }
    };
    const componentItem2: ComponentWorkspaceFolder = {
        contextPath: comp2Folder,
        component: {
            devfilePath: `${path.join(fixtureFolder, 'components', 'comp2', 'devfile.yaml')}`,
            devfileData: {
                devfile: {
                    schemaVersion: '2.1.0',
                    metadata: {
                        name: 'comp2',
                        version: '2.0.1',
                        displayName: 'React',
                        description: 'React is a free and open-source front-end JavaScript library for building user interfaces based on UI components. It is maintained by Meta and a community of individual developers and companies.',
                        tags: [
                            'Node.js',
                            'React'
                        ],
                        icon: 'https://raw.githubusercontent.com/devfile-samples/devfile-stack-icons/main/react.svg',
                        projectType: 'React',
                        language: 'Typescript',
                    },
                    parent: null,
                    starterProjects: [
                        {
                            name: 'nodejs-react-starter'
                        }
                    ],
                    components: [
                        {
                            name: 'runtime',
                            container: {
                                image: 'registry.access.redhat.com/ubi8/nodejs-16:latest',
                                memoryLimit: '1024Mi',
                                endpoints: [
                                    {
                                        name: 'http-react',
                                        targetPort: 3000
                                    }
                                ],
                                mountSources: false,
                                volumeMounts: [],
                            }
                        }
                    ],
                    commands: [
                        {
                            id: 'install',
                            exec: {
                                group: {
                                    kind: 'build',
                                    isDefault: true
                                },
                                commandLine: 'npm install',
                                component: 'runtime',
                                workingDir: '${PROJECT_SOURCE}'
                            }
                        },
                        {
                            id: 'run',
                            exec: {
                                group: {
                                    kind: 'run',
                                    isDefault: true
                                },
                                commandLine: 'npm run dev',
                                component: 'runtime',
                                workingDir: '${PROJECT_SOURCE}'
                            }
                        }
                    ],
                    events: {
                        postStart: []
                    }
                },
                commands: [],
                supportedFeatures: {
                    debug: true,
                    deploy: true,
                    dev: true
                }
            },
            runningIn: null,
            runningOn: null,
            managedBy: 'openshift-toolkit',
            devForwardedPorts: []
        }
    };
    let Component: typeof openShiftComponent.Component;
    let commandStub: sinon.SinonStub;

    setup(() => {
        sandbox = sinon.createSandbox();
        sandbox.stub(vscode.workspace, 'updateWorkspaceFolders');

        describeComponentStub = sandbox.stub().resolves(componentItem1.component);
        Component = pq('../../../src/openshift/component', {
            '../devfile/describe': {
                describeComponent: describeComponentStub
            }
        }).Component;

        ocExecStub = sandbox.stub(CliChannel.prototype, 'executeTool').resolves({ stdout: '', stderr: '', error: undefined });
        sandbox.stub(Oc.prototype, 'getProjects').resolves([projectItem]);
        sandbox.stub(ComponentWorkspace.prototype, 'getComponents').resolves([componentItem1]);
        sandbox.stub(Util, 'wait').resolves();
        commandStub = sandbox.stub(vscode.commands, 'executeCommand').resolves();
        sandbox.stub()
    });

    teardown(() => {
        sandbox.restore();
    });

    suite('reveal in explorer', () => {

        test('called revealInExplorer with component\'s context', async () => {
            await Component.revealContextInExplorer(componentItem1);
            expect(commandStub).calledWith('revealInExplorer', componentItem1.contextPath);
        });
    });

    suite('deleteConfigurationFiles', function () {

        let subSandbox: sinon.SinonSandbox;
        let showWarningMessageStub: sinon.SinonStub<any[], any> | sinon.SinonStub<unknown[], unknown>;

        suiteSetup(function () {
            subSandbox = sinon.createSandbox();
            subSandbox.stub(vscode.workspace, 'workspaceFolders').value([wsFolder1, wsFolder2]);
            subSandbox.stub(vscode.workspace, 'getWorkspaceFolder').returns(wsFolder1);
            showWarningMessageStub = subSandbox.stub<any, any>(vscode.window, 'showWarningMessage');
        });

        setup(function () {
            ocExecStub.reset();
            showWarningMessageStub.resetBehavior();
        });

        suiteTeardown(function () {
            subSandbox.restore();
        });

        test('confirm delete', async function () {
            const originalDevfile = await fs.readFile(componentItem1.component.devfilePath, 'utf-8');
            try {
                showWarningMessageStub.resolves('Delete Configuration');
                await Component.deleteConfigurationFiles({
                    component: {
                    name: 'comp1',
                    },
                    contextPath: wsFolder1.uri.fsPath
                } as unknown as ComponentWorkspaceFolder);

                expect(ocExecStub.called).to.be.true;

                const commands = ocExecStub.getCalls().map(call =>
                    call.args[0].toString()
                );

                expect(commands.some(cmd =>
                    cmd.includes('oc') && cmd.includes('delete')
                )).to.be.true;
            } finally {
                await fs.writeFile(componentItem1.component.devfilePath, originalDevfile, 'utf-8');
            }
        });

        test('cancel delete', async function () {
            showWarningMessageStub.resolves('Cancel');
            await Component.deleteConfigurationFiles({
                component: {
                    // these fields aren't used
                },
                contextPath: wsFolder1.uri.fsPath
            } as ComponentWorkspaceFolder);
            expect(ocExecStub).to.not.be.called;
        });

    });

    suite('deleteSourceFolder', function () {
        let subSandbox: sinon.SinonSandbox;
        let rmStub: sinon.SinonStub<[path: PathLike, options?: RmOptions], Promise<void>>;
        let showWarningMessageStub: sinon.SinonStub<any[], any> | sinon.SinonStub<unknown[], unknown>;

        const onDidFake = (listener): vscode.Disposable => {
            void Promise.resolve().then(() => { listener(undefined); });
            return {
                dispose: sandbox.stub()
            };
        };

        suiteSetup(function () {
            subSandbox = sinon.createSandbox();
            subSandbox.stub(vscode.workspace, 'workspaceFolders').value([wsFolder1, wsFolder2]);
            subSandbox.stub(vscode.workspace, 'getWorkspaceFolder').returns(wsFolder1);
            subSandbox.stub(vscode.workspace, 'onDidChangeWorkspaceFolders').callsFake(onDidFake);
            rmStub = subSandbox.stub(fsp, 'rm').resolves();
            showWarningMessageStub = subSandbox.stub<any, any>(vscode.window, 'showWarningMessage');
        });

        setup(function () {
            rmStub.reset();
            showWarningMessageStub.resetBehavior();
        });

        suiteTeardown(function () {
            subSandbox.restore();
        });

        test('confirm delete', async function () {
            showWarningMessageStub.resolves('Delete Source Folder');
            await Component.deleteSourceFolder({
                component: {
                    // these fields aren't used
                 },
                contextPath: wsFolder1.uri.fsPath
            } as ComponentWorkspaceFolder);
            expect(rmStub).to.be.called;
            expect(rmStub.lastCall.args[0]).to.equal(wsFolder1.uri.fsPath);
        });

        test('cancel delete', async function () {
            showWarningMessageStub.resolves('Cancel');
            await Component.deleteSourceFolder({
                component: {
                    // these fields aren't used
                },
                contextPath: wsFolder1.uri.fsPath
            } as ComponentWorkspaceFolder);
            expect(rmStub).to.not.be.called;
        });
    });

    suite('describe', function() {

        teardown(function() {
            sinon.restore();
        });

        test('runs the dev session in the OpenShift terminal', async function () {
            // We need to check the OpenShift terminal output
            // instead of stubbing 'executeInTerminal' expecting the command to be invoked on the terminal
            const compName = componentItem2.component.devfileData.devfile.metadata.name

            const writeStub = sinon.stub();
            sinon.stub(OpenShiftTerminalManager, 'getInstance').returns({
                writeToTerminal: writeStub
            } as any);

            await Component.describe(componentItem2);

            const output = writeStub.firstCall.args[0];
            expect(writeStub).calledOnce;
            expect(output).to.contain(compName);
        });
    });

    suite('component commands tree', function () {

        test('returns correct component commands tree nodes', async () => {
            const treeDataProvider = ComponentsTreeDataProvider.instance;

            // Expect 1 child node (`'comp1'`)
            const components: ComponentWorkspaceFolder[] = await treeDataProvider.getChildren();
            expect(components).length(1);
            const componentNode = components[0] as ComponentInfo;
            const componentTreeItem: vscode.TreeItem = treeDataProvider.getTreeItem(componentNode);
            expect(componentTreeItem.label === 'comp1').true;

            // Expect 1 child node (`Commands`)
            const componentCommands: ComponentWorkspaceFolder[] = await treeDataProvider.getChildren(componentNode);
            expect(componentCommands).length(1);
            const componentCommandsNode = componentCommands[0] as ComponentInfo;
            const componentCommandTreeItem: vscode.TreeItem = treeDataProvider.getTreeItem(componentCommandsNode);
            expect(componentCommandTreeItem.label === 'Commands').true;

            // Expect at least 2 child command node ('install', `run`)
            const componentCommandsCommands: ComponentWorkspaceFolder[] = await treeDataProvider.getChildren(componentCommandsNode);
            expect(componentCommandsCommands).length(2);

            // Expect commands 'install' and 'run' to exist
            const requiredCommands = ['install', 'run'];
            for (let i = 0; i < componentCommandsCommands.length; i++) {
                const componentCommandsCommandNode = componentCommandsCommands[i] as ComponentInfo;
                const componentCommandsCommandTreeItem: vscode.TreeItem = treeDataProvider.getTreeItem(componentCommandsCommandNode);
                expect(
                        requiredCommands.filter(id => id === componentCommandsCommandTreeItem.label))
                    .length(1);

                expect(componentCommandsCommandNode.getChildren).length(0);
                const commandProvider = componentCommandsCommandNode as unknown as CommandProvider;
                expect(commandProvider.getCommand).not.null;
            }
        });
    });

    suite.skip('debug', () => {
        test('without context exits if no component selected', async () => {
            const result = await Component.debug(undefined);
            expect(result).is.null;
            expect(ocExecStub).not.called;
        });

        test('add/remove debug session to collection when debug started/stopped', () => {
            let didStart: (session) => void;
            let didTerminate: (session) => void;
            const treeKillStub = sinon.stub();
            Component = pq('../../../src/openshift/component', {
                vscode: {
                    debug: {
                        onDidStartDebugSession: (didStartParam: (session) => void): void => {
                            didStart = didStartParam;
                        },
                        onDidTerminateDebugSession: (didTerminateParam: (session) => void): void => {
                            didTerminate = didTerminateParam;
                        }
                    }
                },
                'tree-kill': treeKillStub
            }).Component;
            Component.init();
            const session = {
                configuration: {
                    contextPath: {
                        fsPath: '/path/to/component'
                    },
                    devPid: 1
                }
            };
            didStart(session);
            didTerminate(session);
            expect(treeKillStub).calledWith(1);
        });

        test('shows warning if supported language is not detected for component', async () => {
            const devfileComponentItem2: ComponentWorkspaceFolder = {
                contextPath: comp1Folder,
                component: undefined,
            };
            sandbox.stub(DevfileRegistry.prototype, 'getRegistryDevfileInfos').resolves([
                {
                    name: 'componentType3',
                    displayName: 'componentType3',
                    description: 'description',
                } as DevfileInfo
            ]);
            const warningStub = sandbox.stub(vscode.window, 'showWarningMessage').resolves();

            await Component.debug(devfileComponentItem2);

            expect(warningStub).calledWith('Debug command currently supports local components with Java, Node.Js and Python component types.');
        });

        function mockComponent(startDebugging: sinon.SinonStub<any[], any>, exitCode = 0) {
            return pq('../../../src/openshift/component', {
                vscode: {
                    debug: {
                        startDebugging
                    }
                },
                'child_process': {
                    exec: () => ({
                        stdout: {
                            on: async (event: string, cb: (data: string) => Promise<void>) => {
                                await cb('- 8888:7777');
                            }
                        },
                        stderr: {
                            on: async (event: string, cb: (data: string) => Promise<void>) => {
                                await cb('Error stream output');
                            }
                        },
                        on: (event: string, cb: (data?: any) => Promise<void>) => {
                            if (event === 'exit') {
                                void cb(exitCode);
                            } else if (event !== 'error') {
                                void cb();
                            }
                        },
                    }),
                },
            }).Component as typeof openShiftComponent.Component;
        }

        test('starts java debugger for devfile component with java in builder image', async () => {
            const startDebugging = sandbox.stub().resolves(true);
            Component = mockComponent(startDebugging);

            const devfileComponentItem2: ComponentWorkspaceFolder = {
                contextPath: comp1Folder,
                component: undefined,
            };
            sandbox.stub(DevfileRegistry.prototype, 'getRegistryDevfileInfos').resolves([]);
            sandbox.stub(vscode.extensions, 'getExtension').returns({} as vscode.Extension<any>);
            const resultPromise = Component.debug(devfileComponentItem2);
            const result = await resultPromise;
            expect(startDebugging).calledOnce;
            expect(result).equals('Debugger session has successfully started.');
        });

        test('starts python debugger for devfile component with python in builder image', async () => {
            const startDebugging = sandbox.stub().resolves(true);
            Component = mockComponent(startDebugging);

            const devfileComponentItem2: ComponentWorkspaceFolder = {
                contextPath: comp1Folder,
                component: undefined,
            };
            sandbox.stub(DevfileRegistry.prototype, 'getRegistryDevfileInfos').resolves([]);
            sandbox.stub(vscode.extensions, 'getExtension').returns({} as vscode.Extension<any>);
            const resultPromise = Component.debug(devfileComponentItem2);
            const result = await resultPromise;
            expect(startDebugging).calledOnce;
            expect(result).equals('Debugger session has successfully started.');
        });

        test('throws error if debug.startDebugging fails to start debug session and returns \'false\'', async () => {
            const startDebugging = sandbox.stub().resolves(false);
            Component = mockComponent(startDebugging);

            const devfileComponentItem2: ComponentWorkspaceFolder = {
                contextPath: comp1Folder,
                component: undefined,
            };
            sandbox.stub(DevfileRegistry.prototype, 'getRegistryDevfileInfos').resolves([]);
            sandbox.stub(vscode.extensions, 'getExtension').returns({} as vscode.Extension<any>);
            const resultPromise = Component.debug(devfileComponentItem2);
            let caughtError;
            try {
                await resultPromise;
            } catch (err) {
                caughtError = err;
            }
            expect(startDebugging).calledOnce;
            expect(caughtError).not.undefined;
        });

        test('throws error if the port-forwarding command fails', async () => {
            const startDebugging = sandbox.stub().resolves(false);
            Component = mockComponent(startDebugging, 1);

            const devfileComponentItem2: ComponentWorkspaceFolder = {
                contextPath: comp1Folder,
                component: undefined,
            };
            sandbox.stub(DevfileRegistry.prototype, 'getRegistryDevfileInfos').resolves([]);
            sandbox.stub(vscode.extensions, 'getExtension').returns({} as vscode.Extension<any>);
            const resultPromise = Component.debug(devfileComponentItem2);
            let caughtError;
            try {
                await resultPromise;
            } catch (err) {
                caughtError = err;
            }
            expect(startDebugging).not.called;
            expect(caughtError).not.undefined;
        });
    });

    suite('runComponentCommand', () => {

        test('executes selected devfile command', async () => {
            const executeStub = sandbox.stub(
                DevfileCommandRunner,
                'execute'
            ).resolves();

            const commandProvider = {
                ...componentItem1,
                getCommand: () => ({
                    id: 'install'
                })
            } as ComponentWorkspaceFolder & CommandProvider;

            await Component.runComponentCommand(commandProvider);

            expect(executeStub).calledOnceWithExactly(
                commandProvider,
                'install'
            );
        });

    });

    suite('dev mode', () => {
        let DevModeComponent: typeof openShiftComponent.Component;
        let startDevSessionStub: sinon.SinonStub;
        let stopDevSessionStub: sinon.SinonStub;
        let forceStopDevSessionStub: sinon.SinonStub;
        let createDevTerminalBridgeStub: sinon.SinonStub;
        let fakeTerminal: { focusTerminal: sinon.SinonStub; kill: sinon.SinonStub; forceKill: sinon.SinonStub; sendText: sinon.SinonStub; id: string };
        let onStopRequested: () => void;

        setup(() => {
            startDevSessionStub = sandbox.stub().resolves();
            stopDevSessionStub = sandbox.stub().resolves();
            forceStopDevSessionStub = sandbox.stub().resolves();

            fakeTerminal = {
                focusTerminal: sandbox.stub(),
                kill: sandbox.stub().callsFake(() => onStopRequested()),
                forceKill: sandbox.stub(),
                sendText: sandbox.stub(),
                id: 'fake-terminal-id',
            };

            createDevTerminalBridgeStub = sandbox.stub().callsFake(
                async (_name: string, _cwd: string, stopCallback: () => void) => {
                    onStopRequested = stopCallback;
                    return { output: { onOutput: sandbox.stub() }, terminal: fakeTerminal };
                },
            );

            DevModeComponent = pq('../../../src/openshift/component', {
                '../devfile/dev': {
                    startDevSession: startDevSessionStub,
                    stopDevSession: stopDevSessionStub,
                    forceStopDevSession: forceStopDevSessionStub,
                },
                '../devfile/inner-loop/devTerminalBridge': {
                    createDevTerminalBridge: createDevTerminalBridgeStub,
                },
            }).Component as typeof openShiftComponent.Component;
        });

        suite('devRunOn()', () => {
            test('starts a dev session and transitions to DEV_RUNNING', async () => {
                await DevModeComponent.devRunOn(componentItem1, undefined, false);

                expect(createDevTerminalBridgeStub).calledOnce;
                expect(startDevSessionStub).calledOnceWith(
                    componentItem1.component.devfileData.devfile,
                    componentItem1,
                    { debug: true, runOn: undefined, manualRebuild: false },
                );
                expect(DevModeComponent.getComponentDevState(componentItem1).devStatus)
                    .to.equal(openShiftComponent.ComponentContextState.DEV_RUNNING);
            });

            test('passes runOn and manualRebuild through to startDevSession', async () => {
                await DevModeComponent.devRunOn(componentItem1, 'podman', true);

                expect(startDevSessionStub).calledOnceWith(
                    componentItem1.component.devfileData.devfile,
                    componentItem1,
                    { debug: true, runOn: 'podman', manualRebuild: true },
                );
            });

            test('reverts to DEV and shows an error message when startDevSession fails', async () => {
                startDevSessionStub.rejects(new Error('boom'));
                const errorStub = sandbox.stub(vscode.window, 'showErrorMessage').resolves();

                await DevModeComponent.devRunOn(componentItem1, undefined, false);

                expect(DevModeComponent.getComponentDevState(componentItem1).devStatus)
                    .to.equal(openShiftComponent.ComponentContextState.DEV);
                expect(errorStub).calledOnce;
            });
        });

        suite('exitDevMode()', () => {
            test('sends the stop signal through the terminal, stopping the session gracefully', async () => {
                await DevModeComponent.devRunOn(componentItem1, undefined, false);

                await DevModeComponent.exitDevMode(componentItem1);
                // the stop flow is kicked off but not awaited by exitDevMode() itself
                await new Promise(resolve => setImmediate(resolve));

                expect(fakeTerminal.focusTerminal).calledOnce;
                expect(fakeTerminal.kill).calledOnce;
                expect(stopDevSessionStub).calledOnceWith(componentItem1.contextPath);
                expect(DevModeComponent.getComponentDevState(componentItem1).devStatus)
                    .to.equal(openShiftComponent.ComponentContextState.DEV);
            });

            test('does not stop a session twice if triggered again while already stopping', async () => {
                await DevModeComponent.devRunOn(componentItem1, undefined, false);

                fakeTerminal.kill();
                fakeTerminal.kill();
                await new Promise(resolve => setImmediate(resolve));

                expect(stopDevSessionStub).calledOnce;
            });
        });

        suite('forceExitDevMode()', () => {
            test('force-kills the terminal and force-stops the session', async () => {
                await DevModeComponent.devRunOn(componentItem1, undefined, false);

                await DevModeComponent.forceExitDevMode(componentItem1);

                expect(fakeTerminal.focusTerminal).calledOnce;
                expect(fakeTerminal.forceKill).calledOnce;
                expect(forceStopDevSessionStub).calledOnceWith(componentItem1.contextPath);
                expect(DevModeComponent.getComponentDevState(componentItem1).devStatus)
                    .to.equal(openShiftComponent.ComponentContextState.DEV);
            });
        });

        suite('showDevTerminal()', () => {
            test('focuses the dev terminal', async () => {
                await DevModeComponent.devRunOn(componentItem1, undefined, false);

                DevModeComponent.showDevTerminal(componentItem1);

                expect(fakeTerminal.focusTerminal).calledOnce;
            });
        });
    });

    suite('missing component argument', () => {
        const missing = undefined as unknown as ComponentWorkspaceFolder;
        const guarded: [string, () => unknown][] = [
            ['showDevTerminal', () => Component.showDevTerminal(missing)],
            ['devOnPodman', () => Component.devOnPodman(missing)],
            ['devOnPodmanManualRebuild', () => Component.devOnPodmanManualRebuild(missing)],
            ['addBinding', () => Component.addBinding(missing)],
            ['removeBinding', () => Component.removeBinding(missing)],
            ['dev', () => Component.dev(missing)],
            ['devManual', () => Component.devManual(missing)],
            ['exitDevMode', () => Component.exitDevMode(missing)],
            ['forceExitDevMode', () => Component.forceExitDevMode(missing)],
            ['syncDevFiles', () => Component.syncDevFiles(missing)],
            ['openInBrowser', () => Component.openInBrowser(missing)],
            ['describe', () => Component.describe(missing)],
            ['revealContextInExplorer', () => Component.revealContextInExplorer(missing)],
            ['deploy', () => Component.deploy(missing)],
            ['undeploy', () => Component.undeploy(missing)],
            ['deleteConfigurationFiles', () => Component.deleteConfigurationFiles(missing)],
            ['deleteSourceFolder', () => Component.deleteSourceFolder(missing)],
            ['runComponentCommand', () => Component.runComponentCommand(missing)],
        ];

        setup(() => {
            // Let the clusterRequired()/projectRequired() method wrappers pass through
            // to the handler body instead of blocking on interactive login/namespace
            // prompts that would otherwise time out in the unit test host.
            sandbox.stub(Oc.prototype, 'canCreatePod').resolves(true);
            sandbox.stub(Oc.prototype, 'getActiveProject').resolves(projectItem.name);
        });

        for (const [name, invoke] of guarded) {
            test(`${name}() throws a friendly VsCommandError`, async () => {
                let thrown: unknown;
                try {
                    await invoke();
                } catch (err) {
                    thrown = err;
                }
                expect(thrown).to.be.instanceOf(VsCommandError);
                expect((thrown as Error).message).to.equal('No component selected. Select a component and try again.');
            });
        }
    });
});
