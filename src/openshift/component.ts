/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import { KubeConfig, KubernetesObject } from '@kubernetes/client-node';
import { platform } from 'os';
import * as path from 'path';
import { which } from 'shelljs';
import { commands, debug, DebugConfiguration, DebugSession, Disposable, extensions, ProgressLocation, Uri, window, workspace } from 'vscode';
import { deployComponent } from '../devfile/deploy';
import { loadDeployStateFor } from '../devfile/deployStateFile';
import { describeComponent, describeComponentYAML } from '../devfile/describe';
import { forceStopDevSession, startDevSession, stopDevSession, syncDevSession } from '../devfile/dev';
import { DevfileCommandRunner } from '../devfile/devfileCommandRunner';
import { createDevTerminalBridge } from '../devfile/inner-loop/devTerminalBridge';
import { undeployComponent } from '../devfile/undeploy';
import { OpenShiftExplorer } from '../explorer';
import { BindableService } from '../k8s/servicebinding/bindableService';
import { BindingRecord, loadBindingRecords } from '../k8s/servicebinding/bindingStateFile';
import { Oc } from '../oc/ocWrapper';
import { CommandProvider } from '../devfile/componentTypeDescription';
import { ComponentWorkspaceFolder } from '../devfile/workspace';
import sendTelemetry from '../telemetry';
import { ChildProcessUtil, CliExitData, OpenshiftChannel } from '../util/childProcessUtil';
import { Progress } from '../util/progress';
import { Util as fs } from '../util/utils';
import { requireArgument, vsCommand, VsCommandError } from '../vscommand';
import AddServiceBindingViewLoader, { ServiceBindingFormResponse } from '../webview/add-service-binding/addServiceBindingLoader';
import CreateComponentLoader from '../webview/create-component/createComponentLoader';
import { OpenShiftTerminalManager } from '../webview/openshift-terminal/openShiftTerminal';
import {
    componentStates,
    ComponentContextState,
    ComponentDevState,
    DevProcessStopRequest,
    fireComponentStateChanged,
    onComponentStateChanged,
} from './componentStateFile';
import OpenShiftItem, { clusterRequired, projectRequired } from './openshiftItem';

function createStartDebuggerResult(language: string, message = '') {
    const result: any = new String(message);
    result.properties = {
        language
    }
    return result;
}

// Re-export for backward compatibility
export { ComponentContextState } from './componentStateFile';
export type { ComponentDevState, DevProcessStopRequest } from './componentStateFile';

export class ComponentStateRegex {
    public static readonly COMPONENT_DEV_STARTING = /openshift\.component\.dev-str.*/;
    public static readonly COMPONENT_DEV_RUNNING = /openshift\.component\.dev-run.*/;
    public static readonly COMPONENT_DEV_STOPPING = /openshift\.component\.dev-stp.*/;
    public static readonly COMPONENT_DEB_STARTING = /openshift\.component.*\.deb-str.*/;
    public static readonly COMPONENT_DEB_RUNNING = /openshift\.component.*\.deb-run.*/;
    public static readonly COMPONENT_DEB_STOPPING = /openshift\.component.*\.deb-stp.*/;
    public static readonly COMPONENT_DEP_STARTING = /openshift\.component.*\.dep-str.*/;
    public static readonly COMPONENT_DEP_RUNNING = /openshift\.component.*\.dep-run.*/;
    public static readonly COMPONENT_DEP_STOPPING = /openshift\.component.*\.dep-stp.*/;
}

export class Component extends OpenShiftItem {
    private static debugSessions = new Map<string, DebugSession>();

    public static onDidStateChanged(listener: (context: string) => any) {
        return onComponentStateChanged(listener);
    }

    public static onContextChanged(): void {
        let kc: KubeConfig;
        try {
            kc = new KubeConfig();
            kc.loadFromDefault();
        } catch {
            return;
        }
        const currentCluster = kc.getCurrentCluster()?.server;
        const currentContext = kc.getContextObject(kc.getCurrentContext());
        const currentNamespace = currentContext?.namespace || 'default';

        for (const [contextPath, state] of componentStates) {
            if (state.deployStatus === ComponentContextState.DEP_RUNNING
                || state.deployStatus === ComponentContextState.DEP) {
                void Component.reconcileDeployState(contextPath, state, currentCluster, currentNamespace);
            }
        }
    }

    private static async reconcileDeployState(
        contextPath: string, state: ComponentDevState,
        currentCluster: string, currentNamespace: string,
    ): Promise<void> {
        const deployState = await loadDeployStateFor(currentCluster, currentNamespace, contextPath);
        const newStatus = deployState
            ? ComponentContextState.DEP_RUNNING
            : ComponentContextState.DEP;

        if (state.deployStatus !== newStatus) {
            state.deployStatus = newStatus;
            fireComponentStateChanged(contextPath);
        }
    }

    public static init(): Disposable[] {
        return [
            debug.onDidStartDebugSession((session) => {
                if (session.configuration.contextPath) {
                    Component.debugSessions.set(session.configuration.contextPath, session);
                    // Update debug state when VS Code debugger attaches
                    const componentState = componentStates.get(session.configuration.contextPath);
                    if (componentState) {
                        componentState.debugStatus = ComponentContextState.DEB_RUNNING;
                        fireComponentStateChanged(session.configuration.contextPath);
                    }
                }
            }),
            debug.onDidTerminateDebugSession((session) => {
                if (session.configuration.contextPath) {
                    Component.debugSessions.delete(session.configuration.contextPath);
                    // Restore debug state when VS Code debugger detaches (but dev might still be running)
                    const componentState = componentStates.get(session.configuration.contextPath);
                    if (componentState && componentState.devStatus === ComponentContextState.DEV_RUNNING) {
                        // Reset to DEB (debugger available but not attached)
                        componentState.debugStatus = ComponentContextState.DEB;
                        fireComponentStateChanged(session.configuration.contextPath);
                    }
                }
            })
        ];
    }

    static getComponentDevState(folder: ComponentWorkspaceFolder): ComponentDevState {
        let state = componentStates.get(folder.contextPath);
        if (!state) {
            state = {
                devStatus: folder.component?.devfileData?.supportedFeatures?.dev ? ComponentContextState.DEV : undefined,
                debugStatus: folder.component?.devfileData?.supportedFeatures?.debug ? ComponentContextState.DEB : undefined,
                deployStatus: folder.component?.devfileData?.supportedFeatures?.deploy ? ComponentContextState.DEP : undefined,
            };
            if (folder.component?.devfileData?.supportedFeatures !== undefined) {
                componentStates.set(folder.contextPath, state);
                if (state.deployStatus === ComponentContextState.DEP) {
                    void Component.detectDeployedState(folder);
                }
            }
        }
        return state;
    }

    private static detectDeployedState(folder: ComponentWorkspaceFolder): void {
        let kc: KubeConfig;
        try {
            kc = new KubeConfig();
            kc.loadFromDefault();
        } catch {
            return;
        }
        const currentCluster = kc.getCurrentCluster()?.server;
        const currentContext = kc.getContextObject(kc.getCurrentContext());
        const currentNamespace = currentContext?.namespace || 'default';
        const state = componentStates.get(folder.contextPath);
        if (state) {
            void Component.reconcileDeployState(folder.contextPath, state, currentCluster, currentNamespace);
        }
    }

    public static generateContextStateSuffixValue(folder: ComponentWorkspaceFolder): string {
        const state = componentStates.get(folder.contextPath);
        let contextSuffix = '';
        if (state.devStatus) {
            contextSuffix = contextSuffix.concat('.').concat(state.devStatus);
        }
        if (state.debugStatus) {
            contextSuffix = contextSuffix.concat('.').concat(state.debugStatus);
        }
        if (state.deployStatus) {
            contextSuffix = contextSuffix.concat('.').concat(state.deployStatus);
        }
        return contextSuffix;
   }

    public static generateContextValue(folder: ComponentWorkspaceFolder): string {
        return `openshift.component${this.generateContextStateSuffixValue(folder)}`;
    }

    public static renderLabel(folder: ComponentWorkspaceFolder) {
        return `${folder.component.devfileData.devfile.metadata.name}${Component.renderStateLabel(folder)}`
    };

    public static renderStateLabel(folder: ComponentWorkspaceFolder) {
        let label = '';
        const state = Component.getComponentDevState(folder);
        let runningOnSuffix = '';
        if (state.runOn) {
            runningOnSuffix = ` on ${state.runOn}`;
        }
        if (state.devStatus === ComponentContextState.DEV_STARTING) {
            label = ` (dev starting${runningOnSuffix})`;
        } else if(state.devStatus === ComponentContextState.DEV_RUNNING) {
            label = ` (dev running${runningOnSuffix})`;
        } else if(state.devStatus === ComponentContextState.DEV_STOPPING) {
            label = ` (dev stopping${runningOnSuffix})`;
        }
        if (state.deployStatus === ComponentContextState.DEP_STARTING) {
            label += ' (deploying)';
        } else if (state.deployStatus === ComponentContextState.DEP_RUNNING) {
            label += ' (deployed)';
        } else if (state.deployStatus === ComponentContextState.DEP_STOPPING) {
            label += ' (undeploying)';
        }
        return label;
    }

    @vsCommand('openshift.component.showDevTerminal')
    static showDevTerminal(context: ComponentWorkspaceFolder) {
        requireArgument(context, 'component');
        componentStates.get(context.contextPath)?.devTerminal.focusTerminal();
    }

    static devModeExitTimeout(): number {
        return workspace
            .getConfiguration('openshiftToolkit')
            .get<number>('stopDevModeTimeout');
    }

    private static exitDevelopmentMode(componentContextPath: string) : DevProcessStopRequest {
        const componentState = componentStates.get(componentContextPath);
        if (componentState) {
            let sigAbortSent = false;
            let devCleaningTimeout = setTimeout( () => {
                void window.showWarningMessage('Exiting development mode is taking too long.', 'Keep waiting', 'Force exit')
                    .then((action) => {
                        if (!devCleaningTimeout) {
                            void window.showInformationMessage('The warning message has expired and requested action cannot be executed.');
                        } else {
                            if (action === 'Keep waiting') {
                                devCleaningTimeout.refresh();
                            } else if (action === 'Force exit') {
                                sigAbortSent = true;
                                componentState.devTerminal.forceKill();
                                void Component.stopDevSessionAndUpdateState(componentContextPath, true);
                            }
                        }
                    });
            }, Component.devModeExitTimeout());
            return {
                dispose: () => {
                    clearTimeout(devCleaningTimeout);
                    devCleaningTimeout = undefined;
                },
                // test devProcess.signalCode approach and switch back to Disposable
                isSigabrtSent: () => sigAbortSent,
                sendSigabrt: () => {
                    sigAbortSent = true;
                    componentState.devTerminal.forceKill();
                    void Component.stopDevSessionAndUpdateState(componentContextPath, true);
                }
            }
        }
    }

    /**
     * Tears down the running dev session (via `dev.ts`) and updates the tree/context-menu state
     * to reflect it. `force: true` uses `forceStopDevSession()` (never throws, best-effort) for
     * the "user already chose force exit, move on regardless" path; `force: false` uses
     * `stopDevSession()`, which propagates a platform teardown failure to the user.
     */
    private static async stopDevSessionAndUpdateState(componentContextPath: string, force: boolean): Promise<void> {
        const componentState = componentStates.get(componentContextPath);
        if (!componentState) {
            return;
        }

        // Output to the dev terminal if it exists
        const sendOutput = (text: string) => {
            if (componentState.devTerminal) {
                componentState.devTerminal.sendText(text.endsWith('\r\n') ? text : `${text}\r\n`);
            }
        };

        try {
            sendOutput(force ? 'Force stopping dev mode...' : 'Stopping dev mode...');
            if (force) {
                await forceStopDevSession(componentContextPath);
            } else {
                await stopDevSession(componentContextPath);
            }
            sendOutput('Dev mode stopped. Press Ctrl-C to close terminal.');
            // Refresh only for cluster mode (podman creates no cluster resources)
            if (!componentState.runOn) {
                OpenShiftExplorer.getInstance().refresh();
            }
        } catch (err) {
            sendOutput(`Error stopping dev mode: ${err.toString()}`);
            void window.showErrorMessage(err.toString());
        } finally {
            if (componentState.devProcessStopRequest) {
                componentState.devProcessStopRequest.dispose();
                componentState.devProcessStopRequest = undefined;
            }
            componentState.devStatus = ComponentContextState.DEV;
            componentState.debugStatus = undefined; // Clear debug state when dev stops
            fireComponentStateChanged(componentContextPath);
        }
    }

    @vsCommand('openshift.component.dev.onPodman')
    static async devOnPodman(component: ComponentWorkspaceFolder) {
        requireArgument(component, 'component');
        if (await Component.checkForPodman()) {
            return Component.devRunOn(component, 'podman');
        }
    }

    @vsCommand('openshift.component.dev.onPodman.manual')
    static async devOnPodmanManualRebuild(component: ComponentWorkspaceFolder) {
        requireArgument(component, 'component');
        if (await Component.checkForPodman()) {
            return Component.devRunOn(component, 'podman', true);
        }
    }

    private static async checkForPodman(): Promise<boolean> {
        const podmanPath = which('podman');
        if (podmanPath) {
            if (platform() === 'linux') {
                return true;
            }
            try {
                const resultRaw: CliExitData = await ChildProcessUtil.Instance.execute(`"${podmanPath}" machine list --format json`);
                const resultObj: { Running: boolean }[] = JSON.parse(resultRaw.stdout);
                if (resultObj.length === 1 && resultObj[0].Running) {
                    return true;
                }
            } catch {
                // do nothing; something is wrong with the podman setup
            }
            const SETUP_INSTRUCTIONS = 'Open setup instructions';
            void window.showErrorMessage('Podman is present on the system, but is not fully set up yet.', SETUP_INSTRUCTIONS)
                .then(result => {
                    if (result === SETUP_INSTRUCTIONS) {
                        void commands.executeCommand('vscode.open', Uri.parse('https://podman.io/docs/installation'));
                    }
                });
        } else {
            void window.showErrorMessage('Podman is not present in the system, please install podman on your machine and try again.', 'Install podman')
                .then(async (result) => {
                    if (result === 'Install podman') {
                        await commands.executeCommand('vscode.open', Uri.parse('https://podman.io/'));
                    }
                });
        }
        return false;
    }

    @vsCommand('openshift.component.binding.add')
    @clusterRequired()
    static async addBinding(component: ComponentWorkspaceFolder) {
        requireArgument(component, 'component');
        let bindableServices: KubernetesObject[] = [];
        await Progress.execFunctionWithProgress('Getting bindable services', async () => {
            bindableServices = await BindableService.Instance.getBindableServices();
        });

        if (bindableServices.length === 0) {
            void window
                .showErrorMessage(
                    'No bindable services are available',
                    'Open Service Catalog in OpenShift Console',
                )
                .then((result) => {
                    if (result === 'Open Service Catalog in OpenShift Console') {
                        void commands.executeCommand(
                            'openshift.open.operatorBackedServiceCatalog',
                        );
                    }
                });
            return;
        }

        void sendTelemetry('startAddBindingWizard');

        let formResponse: ServiceBindingFormResponse = undefined;
        try {
            formResponse = await new Promise<ServiceBindingFormResponse>(
                (resolve, reject) => {
                    void AddServiceBindingViewLoader.loadView(
                        component.contextPath,
                        bindableServices.map(
                            (service) => `${service.kind}: ${service.metadata.namespace}/${service.metadata.name}`,
                        ),
                        component.component.devfileData.devfile.metadata.name,
                        (panel) => {
                            panel.onDidDispose((_e) => {
                                reject(new Error('The \'Add Service Binding\' wizard was closed'));
                            });
                            return async (eventData) => {
                                if (eventData.action === 'addServiceBinding') {
                                    resolve(eventData.params);
                                    await panel.dispose();
                                }
                            };
                        },
                    ).then(view => {
                        if (!view) {
                            // the view was already created
                            reject(undefined as Error);
                        }
                    });
                },
            );
        } catch {
            // The form was closed without submitting,
            // or the form already exists for this component.
            // stop the command.
            return;
        }

        const selectedServiceObject = bindableServices.filter(
            (service) =>
                `${service.kind}: ${service.metadata.namespace}/${service.metadata.name}` === formResponse.selectedService,
        )[0];

        void sendTelemetry('finishAddBindingWizard');

        await Progress.execFunctionWithProgress(
            `Adding binding service ${formResponse.bindingName}`,
            async () => {
                await BindableService.Instance.addBinding(
                    component.contextPath,
                    selectedServiceObject,
                    formResponse.bindingName,
                );
            },
        )
            .then(() => {
                void window.showInformationMessage(
                    `Service binding '${formResponse.bindingName}' was created successfully.`,
                );
                void commands.executeCommand('openshift.componentsView.refresh');
            })
            .catch((error) => {
                void window.showErrorMessage(
                    `Failed to create service binding: ${
                        error instanceof Error ? error.message : String(error)
                    }`,
                );
            });
    }

    @vsCommand('openshift.component.binding.remove')
    @clusterRequired()
    static async removeBinding(component: ComponentWorkspaceFolder & { record?: BindingRecord }) {
        requireArgument(component, 'component');
        const records = await loadBindingRecords(component.contextPath);

        if (records.length === 0) {
            void window.showInformationMessage(
                'No service bindings are recorded for this component.',
            );
            return;
        }

        // when invoked from a binding tree item, that binding is preselected
        let bindingName: string | undefined = component.record?.name;

        if (!bindingName) {
            if (records.length === 1) {
                bindingName = records[0].name;
            } else {
                const picked = await window.showQuickPick(
                    records.map((record) => ({
                        label: record.name,
                        description: `${record.service.kind}: ${record.service.name}`,
                    })),
                    { placeHolder: 'Select the service binding to remove' },
                );
                bindingName = picked?.label;
            }
        }

        if (!bindingName) {
            return;
        }

        await Progress.execFunctionWithProgress(
            `Removing service binding ${bindingName}`,
            async () => {
                await BindableService.Instance.removeBinding(component.contextPath, bindingName);
            },
        )
            .then(() => {
                void window.showInformationMessage(
                    `Service binding '${bindingName}' was removed successfully.`,
                );
                void commands.executeCommand('openshift.componentsView.refresh');
            })
            .catch((error) => {
                void window.showErrorMessage(
                    `Failed to remove service binding: ${
                        error instanceof Error ? error.message : String(error)
                    }`,
                );
            });
    }

    @vsCommand('openshift.component.dev')
    @clusterRequired()
    @projectRequired()
    static async dev(component: ComponentWorkspaceFolder) {
        requireArgument(component, 'component');
        return Component.devRunOn(component, undefined);
    }

    @vsCommand('openshift.component.dev.manual')
    @clusterRequired()
    @projectRequired()
    static async devManual(component: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(component, 'component');
        await Component.devRunOn(component, undefined, true);
    }

    static async devRunOn(component: ComponentWorkspaceFolder, runOn?: 'podman', manualRebuild: boolean = false) {
        const cs = Component.getComponentDevState(component);
        cs.devStatus = ComponentContextState.DEV_STARTING;
        cs.runOn = runOn;
        fireComponentStateChanged(component.contextPath)

        const componentName = component.component.devfileData.devfile.metadata.name;

        try {
            const terminalTitle = runOn === 'podman'
                ? `Dev Mode: ${componentName} (Podman)`
                : `Dev Mode: ${componentName}`;

            const bridge = await createDevTerminalBridge(
                terminalTitle,
                component.contextPath,
                () => {
                    // Fires on a user-typed Ctrl-C in the terminal, or on our own kill() call from
                    // exitDevMode() below — both funnel through the same terminal input path.
                    if (cs.devStatus === ComponentContextState.DEV_STOPPING) {
                        return;
                    }

                    // If dev mode is already stopped, close this terminal
                    if (cs.devStatus === ComponentContextState.DEV) {
                        if (bridge.terminal) {
                            bridge.terminal.forceKill();
                            if (cs.devTerminal === bridge.terminal) {
                                cs.devTerminal = undefined;
                            }
                        }
                        return;
                    }

                    cs.devStatus = ComponentContextState.DEV_STOPPING;
                    cs.devProcessStopRequest = Component.exitDevelopmentMode(component.contextPath);
                    fireComponentStateChanged(component.contextPath);
                    void Component.stopDevSessionAndUpdateState(component.contextPath, false);
                },
            );
            cs.devTerminal = bridge.terminal;

            const debugEnabled = component.component.devfileData.supportedFeatures.debug;
            await startDevSession(
                component.component.devfileData.devfile,
                component,
                {
                    debug: debugEnabled,
                    runOn,
                    manualRebuild,
                },
                bridge.output,
            );

            cs.devStatus = ComponentContextState.DEV_RUNNING;
            // Set debug state if dev started with debugger support
            if (debugEnabled) {
                cs.debugStatus = ComponentContextState.DEB;
            }
            fireComponentStateChanged(component.contextPath);
        } catch (err) {
            cs.devStatus = ComponentContextState.DEV;
            cs.debugStatus = undefined;
            fireComponentStateChanged(component.contextPath);
            void window.showErrorMessage(err.toString());
        }
    }

    @vsCommand('openshift.component.exitDevMode')
    static exitDevMode(component: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(component, 'component');
        const componentState = componentStates.get(component.contextPath)
        if (componentState?.devTerminal) {
            componentState.devTerminal.focusTerminal();
            // Sends the same raw Ctrl-C byte a user typing into the terminal would — triggers the
            // devTerminalBridge's onStopRequested callback wired in devRunOn() above.
            componentState.devTerminal.kill();
        }
        return;
    }

    @vsCommand('openshift.component.forceExitDevMode')
    static async forceExitDevMode(component: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(component, 'component');
        const componentState = componentStates.get(component.contextPath)
        if (componentState?.devTerminal) {
            componentState.devTerminal.focusTerminal();
            componentState.devTerminal.forceKill();
        }
        await Component.stopDevSessionAndUpdateState(component.contextPath, true);
    }

    @vsCommand('openshift.component.dev.sync')
    static async syncDevFiles(component: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(component, 'component');
        try {
            await syncDevSession(component.contextPath);
        } catch (err) {
            void window.showErrorMessage(`Failed to sync files: ${err.message || err.toString()}`);
        }
    }

    @vsCommand('openshift.component.openInBrowser')
    @clusterRequired()
    static async openInBrowser(component: ComponentWorkspaceFolder): Promise<string | null | undefined> {
        requireArgument(component, 'component');
        const componentDescription = await describeComponent(component.contextPath);
        if (componentDescription.devForwardedPorts?.length === 1) {
            const fp = componentDescription.devForwardedPorts[0];
            await commands.executeCommand('vscode.open', Uri.parse(`http://${fp.localAddress}:${fp.localPort}`));
            return;
        } else if (componentDescription.devForwardedPorts?.length > 1) {
            const ports = componentDescription.devForwardedPorts.map((fp) => ({
                label: `${fp.localAddress}:${fp.localPort}`,
                description: `Forwards to ${fp.containerName}:${fp.containerPort}`,
            }));
            const port = await window.showQuickPick(ports, {placeHolder: 'Select a URL to open in default browser'});
            if(port) {
                await commands.executeCommand('vscode.open', Uri.parse(`http://${port.label}`));
                return;
            }
            return null;
        }
        return 'No forwarded ports available for component yet. Pleas wait and try again.';
    }

    static getDevPlatform(componentFolder: ComponentWorkspaceFolder): string {
        return Component.getComponentDevState(componentFolder).runOn;
    }

    @vsCommand('openshift.component.describe', true)
    static async describe(componentFolder: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(componentFolder, 'component');
        const componentName = componentFolder.component.devfileData.devfile.metadata.name;
        const devfilePath = componentFolder.component.devfilePath;

        const { description } = await describeComponentYAML(devfilePath, {
            namespace: undefined, // Current Kube config context will be used
            componentName,
            useBold: true
        });

        await OpenShiftTerminalManager.getInstance().writeToTerminal(
            description,
            componentFolder.contextPath,
            `Describe '${componentName}' Component`
        );
    }

    @vsCommand('openshift.component.openCreateComponent')
    static async createComponent(): Promise<void> {
        await CreateComponentLoader.loadView('Create Component');
    }

    /**
     * Create a component from the root folder in workspace through command palette
     *
     */
    @vsCommand('openshift.component.createFromRootWorkspaceFolder')
    static async createFromRootWorkspaceFolderPalette(context: { fsPath: string}): Promise<void> {
        const devFileLocation = path.join(context.fsPath, 'devfile.yaml');
        try {
            await fs.access(devFileLocation);
            await window.showErrorMessage('The selected folder already contains a devfile.');
            return;
        } catch {
            // do nothing
        }
        await CreateComponentLoader.loadView('Create Component', context.fsPath);
    }

    @vsCommand('openshift.component.debug', true)
    static async debug(component: ComponentWorkspaceFolder): Promise<string | null> {
        if (!component) return null;
        if (Component.debugSessions.get(component.contextPath)) return Component.startDebugger(component);
        return Progress.execFunctionWithProgress(`Starting debugger session for the component '${component.component.devfileData.devfile.metadata.name}'.`, () => Component.startDebugger(component));
    }

    static async startDebugger(component: ComponentWorkspaceFolder): Promise<string | undefined> {
        let result: undefined | string | PromiseLike<string> = null;
        if (Component.debugSessions.get(component.contextPath)) {
            const choice = await window.showWarningMessage(`Debugger session is already running for ${component.component.devfileData.devfile.metadata.name}.`, 'Show \'Run and Debug\' view');
            if (choice) {
                await commands.executeCommand('workbench.view.debug');
            }
            return result;
        }
        const isJava = component.component.devfileData.devfile.metadata.tags.includes('Java') ;
        const isNode = component.component.devfileData.devfile.metadata.tags.includes('Node.js');
        const isPython = component.component.devfileData.devfile.metadata.tags.includes('Python');
        const isGo = component.component.devfileData.devfile.metadata.tags.includes('Go');

        if (isJava || isNode || isPython || isGo) {
            if (isJava) {
                const JAVA_EXT = 'redhat.java';
                const JAVA_DEBUG_EXT = 'vscjava.vscode-java-debug';
                const jlsIsActive = extensions.getExtension(JAVA_EXT);
                const jdIsActive = extensions.getExtension(JAVA_DEBUG_EXT);
                if (!jlsIsActive || !jdIsActive) {
                    let warningMsg: string;
                    if (jlsIsActive && !jdIsActive) {
                        warningMsg = 'Debugger for Java (Publisher: Microsoft) extension is required to debug component';
                    } else if (!jlsIsActive && jdIsActive) {
                        warningMsg = 'Language support for Java ™ (Publisher: Red Hat) extension is required to support debugging.';
                    } else {
                        warningMsg = 'Language support for Java ™ and Debugger for Java extensions are required to debug component';
                    }
                    const response = await window.showWarningMessage(warningMsg, 'Install');
                    if (response === 'Install') {
                        await window.withProgress({ location: ProgressLocation.Notification }, async (progress) => {
                            progress.report({ message: 'Installing extensions required to debug Java Component ...' });
                            if (!jlsIsActive) await commands.executeCommand('workbench.extensions.installExtension', JAVA_EXT);
                            if (!jdIsActive) await commands.executeCommand('workbench.extensions.installExtension', JAVA_DEBUG_EXT);
                        });
                        await window.showInformationMessage('Please reload the window to activate installed extensions.', 'Reload');
                        await commands.executeCommand('workbench.action.reloadWindow');
                    }
                }
                if (jlsIsActive && jdIsActive) {
                    result = Component.startDevAndConnectDebugger(component, {
                        name: `Attach to '${component.component.devfileData.devfile.metadata.name}' component.`,
                        type: 'java',
                        request: 'attach',
                        hostName: 'localhost',
                        projectName: path.basename(component.contextPath)
                    });
                }
            } else if (isPython) {
                const PYTHON_EXT = 'ms-python.python';
                const pythonExtIsInstalled = extensions.getExtension('ms-python.python');
                if (!pythonExtIsInstalled) {
                    const response = await window.showWarningMessage('Python extension (Publisher: Microsoft) is required to support debugging.', 'Install');
                    if (response === 'Install') {
                        await window.withProgress({ location: ProgressLocation.Notification }, async (progress) => {
                            progress.report({ message: 'Installing extensions required to debug Python Component ...' });
                            await commands.executeCommand('workbench.extensions.installExtension', PYTHON_EXT);
                        });
                        await window.showInformationMessage('Please reload the window to activate installed extension.', 'Reload');
                        await commands.executeCommand('workbench.action.reloadWindow');
                    }
                }
                if (pythonExtIsInstalled) {
                    result = Component.startDevAndConnectDebugger(component, {
                        name: `Attach to '${component.component.devfileData.devfile.metadata.name}' component.`,
                        type: 'python',
                        request: 'attach',
                        connect: {
                            host: 'localhost'
                        },
                        pathMappings: [{
                            localRoot: component.contextPath,
                            remoteRoot: '/projects'
                        }],
                        projectName: path.basename(component.contextPath)
                    });
                }
            } else if (isGo) {
                const GO_EXT = 'golang.go';
                const goExtIsInstalled = extensions.getExtension(GO_EXT);
                if (!goExtIsInstalled) {
                    const response = await window.showWarningMessage('Go extension (Publisher: Go Team at Google) is required to support debugging.', 'Install');
                    if (response === 'Install') {
                        await window.withProgress({ location: ProgressLocation.Notification }, async (progress) => {
                            progress.report({ message: 'Installing extensions required to debug Go Component ...' });
                            await commands.executeCommand('workbench.extensions.installExtension', GO_EXT);
                        });
                        await window.showInformationMessage('Please reload the window to activate installed extension.', 'Reload');
                        await commands.executeCommand('workbench.action.reloadWindow');
                    }
                }
                if (goExtIsInstalled) {
                    result = Component.startDevAndConnectDebugger(component, {
                        name: `Attach to '${component.component.devfileData.devfile.metadata.name}' component.`,
                        type: 'go',
                        request: 'attach',
                        mode: 'remote',
                        cwd: component.contextPath,
                        substitutePath: [
                            {
                                from: component.contextPath,
                                to: '/projects'
                            }
                        ]
                    });
                }
            } else {
                result = Component.startDevAndConnectDebugger(component, {
                    name: `Attach to '${component.component.devfileData.devfile.metadata.name}' component.`,
                    type: 'pwa-node',
                    request: 'attach',
                    address: 'localhost',
                    localRoot: component.contextPath,
                    remoteRoot: '/projects'
                });
            }
        } else {
            void window.showWarningMessage('Debug command currently supports local components with Java, Node.js, Python, and Go component types.');
        }
        return result;
    }

    static async startDevAndConnectDebugger(component: ComponentWorkspaceFolder, config: DebugConfiguration): Promise<string> {
            const componentDescription = await describeComponent(component.contextPath);
            if (componentDescription.devForwardedPorts?.length > 0) {
                // try to find debug port
                const debugPortsCandidates:number[] = [];
                componentDescription.devForwardedPorts.forEach((pf) => {
                    const devfile = componentDescription?.devfileData?.devfile;
                    const devComponent = devfile?.components?.find(item => item.name === pf.containerName);
                    if (devComponent?.container) {
                        const candidatePort = devComponent.container.endpoints.find(endpoint => endpoint.targetPort === pf.containerPort);
                        if (candidatePort.name.startsWith('debug')) {
                            debugPortsCandidates.push(candidatePort.targetPort);
                        }
                    }
                });
                const filteredForwardedPorts = debugPortsCandidates.length > 0
                    ? componentDescription.devForwardedPorts.filter(fp => debugPortsCandidates.includes(fp.containerPort))
                        : componentDescription.devForwardedPorts;
                const ports = filteredForwardedPorts.map((fp) => ({
                    label: `${fp.localAddress}:${fp.localPort}`,
                    description: `Forwards to ${fp.containerName}:${fp.containerPort}`,
                    fp
                }));

                const port = ports.length === 1 ? ports[0] : await window.showQuickPick(ports, {placeHolder: 'Select a port to start debugger session'});

                if (!port) return null;

                config.contextPath = component.contextPath;
                if (config.type === 'python') {
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                    config.connect.port = port.fp.localPort;
                } else if (config.type === 'go') {
                    // Go debugger needs host and port separately for remote mode
                    config.host = 'localhost';
                    config.port = port.fp.localPort;
                } else {
                    config.port = port.fp.localPort;
                }

                const result = await debug.startDebugging(workspace.getWorkspaceFolder(Uri.file(component.contextPath)), config);

                if (!result) {
                    return Promise.reject(new VsCommandError('Debugger session failed to start.', undefined, undefined, {language: config.type}));
                }
                return createStartDebuggerResult(config.type, 'Debugger session has successfully started.');
            }
            return createStartDebuggerResult(config.type, 'Component has no ports forwarded.');
    }

    @vsCommand('openshift.component.revealContextInExplorer')
    public static async revealContextInExplorer(context: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(context, 'component');
        await commands.executeCommand('workbench.view.explorer');
        await commands.executeCommand('revealInExplorer', context.contextPath);
    }

    @vsCommand('openshift.component.deploy')
    public static async deploy(context: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(context, 'component');
        const componentName = context.component.devfileData.devfile.metadata.name;

        try {
            // Update state
            const cs = Component.getComponentDevState(context);
            cs.deployStatus = ComponentContextState.DEP_STARTING;
            fireComponentStateChanged(context.contextPath);

            // Execute deployment
            await deployComponent(
                {
                    componentPath: context.contextPath,
                    logger: {
                        info: (msg) => OpenshiftChannel.Instance.print(msg),
                        warning: (msg) => OpenshiftChannel.Instance.print(`[WARNING] ${msg}`),
                        error: (msg) => OpenshiftChannel.Instance.print(msg),
                    }
                },
                context
            );

            // Update state
            cs.deployStatus = ComponentContextState.DEP_RUNNING;
            fireComponentStateChanged(context.contextPath);

            void window.showInformationMessage(`Component '${componentName}' deployed successfully`);
        } catch (err) {
            // Reset state
            const cs = Component.getComponentDevState(context);
            cs.deployStatus = ComponentContextState.DEP;
            fireComponentStateChanged(context.contextPath);

            void window.showErrorMessage(
                `Deploy failed: ${err.message}. You can retry - oc apply is idempotent.`
            );
        }
    }

    @vsCommand('openshift.component.undeploy')
    public static async undeploy(context: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(context, 'component');
        const componentName = context.component.devfileData.devfile.metadata.name;

        const response = await window.showWarningMessage(
            `Undeploy component '${componentName}'? This will delete all deployed resources.`,
            'Undeploy',
            'Cancel'
        );

        if (response !== 'Undeploy') return;

        try {
            const cs = Component.getComponentDevState(context);
            cs.deployStatus = ComponentContextState.DEP_STOPPING;
            fireComponentStateChanged(context.contextPath);

            await undeployComponent(
                {
                    componentPath: context.contextPath,
                    force: true,  // Use label-based cleanup if no state file
                    logger: {
                        info: (msg) => OpenshiftChannel.Instance.print(msg),
                        warning: (msg) => OpenshiftChannel.Instance.print(`[WARNING] ${msg}`),
                        error: (msg) => OpenshiftChannel.Instance.print(msg),
                    }
                },
                context
            );

            cs.deployStatus = ComponentContextState.DEP;
            fireComponentStateChanged(context.contextPath);

            void window.showInformationMessage(`Component '${componentName}' undeployed`);
        } catch (err) {
            const cs = Component.getComponentDevState(context);
            cs.deployStatus = ComponentContextState.DEP_RUNNING;
            fireComponentStateChanged(context.contextPath);

            void window.showErrorMessage(`Undeploy failed: ${err.message}`);
        }
    }

    @vsCommand('openshift.component.deleteConfigurationFiles')
    public static async deleteConfigurationFiles(context: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(context, 'component');
        const DELETE_CONFIGURATION = 'Delete Configuration';
        const CANCEL = 'Cancel';
        const response = await window.showWarningMessage(`Are you sure you want to delete the configuration for the component ${context.contextPath}?\nOpenShift Toolkit will no longer recognize the project as a component.`, DELETE_CONFIGURATION, CANCEL);
        if (response === DELETE_CONFIGURATION) {
            await Oc.Instance.deleteComponentConfiguration(context.contextPath);
            void commands.executeCommand('openshift.componentsView.refresh');
        }
    }

    @vsCommand('openshift.component.deleteSourceFolder')
    public static async deleteSourceFolder(context: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(context, 'component');
        const DELETE_SOURCE_FOLDER = 'Delete Source Folder';
        const CANCEL = 'Cancel';
        const response = await window.showWarningMessage(`Are you sure you want to delete the folder containing the source code for ${context.contextPath}?`, DELETE_SOURCE_FOLDER, CANCEL);
        if (response === DELETE_SOURCE_FOLDER) {
            await fs.rm(context.contextPath, { force: true, recursive: true });
            let workspaceFolderToRmIndex = -1;
            for (let i = 0; i < workspace.workspaceFolders.length; i++) {
                if (workspace.workspaceFolders[i].uri.fsPath === context.contextPath) {
                    workspaceFolderToRmIndex = i;
                    break;
                }
            }
            if (workspaceFolderToRmIndex !== -1) {
                workspace.updateWorkspaceFolders(workspaceFolderToRmIndex, 1);
            }
        }
    }

    @vsCommand('openshift.component.commands.command.run', true)
    static async runComponentCommand(componentFolder: ComponentWorkspaceFolder): Promise<void> {
        requireArgument(componentFolder, 'component');
        const componentName = componentFolder.component.devfileData.devfile.metadata.name;
        if ('getCommand' in componentFolder) {

            const componentCommand = (<CommandProvider>componentFolder).getCommand();

            if (!componentCommand) {
                void window.showErrorMessage(
                    `No Command found in Component '${componentName}'`,
                );
                return;
            }

            await DevfileCommandRunner.execute(
                componentFolder,
                componentCommand.id,
            );
        } else {
            void window.showErrorMessage(
                `No Command found in Component '${componentName}'`,
            );
        }
        return;
    }
}
