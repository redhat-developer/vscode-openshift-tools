/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/
import * as fs from 'fs/promises';
import * as path from 'path';
import { WebviewPanel } from 'vscode';
import { parse } from 'yaml';
import { DevfileInfo, DevfileRegistryInfo  } from '../../devfile-registry/devfileInfo';
import { DevfileRegistry } from '../../devfile-registry/devfileRegistryWrapper';
import * as NameValidator from '../../openshift/nameValidator';
import { ValidationResult, ValidationStatus } from '../common/validationResult';

const DEVFILE_CANDIDATES = ['devfile.yaml', 'devfile.yml', 'devfile.json', '.devfile.yaml', '.devfile.yml', '.devfile.json'];

/**
 * Returns a ValidationResult indicating whether the project folder is valid.
 *
 * @param folder the parent folder
 * @param componentName the name of the component, which will be used for the child folder
 * @param workspaceFolders physical paths of the current workspace folders, used to tell whether
 * an existing component is part of the workspace and to detect duplicate component names
 * @returns a ValidationResult indicating whether the project folder is valid.
 */
export async function isValidProjectFolder(
    folder: string,
    componentName: string,
    workspaceFolders?: string[]
): Promise<ValidationResult> {
    if (!folder) { // Folder cannot be Undefined
        return {
            status: ValidationStatus.error,
            message: 'Please specify a valid folder path'
        };
    }
    if (!componentName || componentName.trim().length === 0) {
        return {
            status: ValidationStatus.error,
            message: 'Please enter a component name.'
        };
    }

    // Normalize to physical paths so symlinks/aliases resolve to the same identity
    let physicalFolder = folder;
    try {
        physicalFolder = await fs.realpath(folder);
    } catch {
        // Folder doesn't exist yet - existence checks below treat it as non-existing
    }

    let projectFolderExists = false;
    try {
        const stats = await fs.stat(physicalFolder);
        projectFolderExists = stats.isDirectory();
    } catch {
        // do nothing
    }

    let projectFolderWritable = false;
    if (projectFolderExists) {
        try {
            await fs.access(physicalFolder, fs.constants.W_OK);
            projectFolderWritable = true;
        } catch {
            // do nothing
        }
    }

    const childFolder = path.join(physicalFolder, componentName);
    let childFolderExists = false;
    if (projectFolderExists && projectFolderWritable) {
        try {
            await fs.access(childFolder);
            childFolderExists = true;
        } catch {
            // do nothing
        }
    }

    let validationMessage: string;
    let validationStatus: ValidationStatus = ValidationStatus.ok;
    let existingComponentNotInWorkspace: string;
    if (!projectFolderExists) {
        if (await canRecursivelyCreateProjectFolder(folder)) {
            validationStatus = ValidationStatus.warning;
            validationMessage = `Project can be created in ${childFolder}`;
        } else {
            validationStatus = ValidationStatus.error;
            validationMessage = `Project folder ${folder} doesn't exist`;
        }
    } else if (!projectFolderWritable) {
        validationStatus = ValidationStatus.error;
        validationMessage = `Project folder ${folder} is not writable`;
    } else if (childFolderExists) {
        if (!await isDirectory(childFolder)) {
            validationStatus = ValidationStatus.error;
            validationMessage = `${childFolder} exists and is not a folder`;
        } else if (await folderContainsComponent(childFolder)) {
            validationStatus = ValidationStatus.error;
            if (await isWorkspaceFolder(childFolder, workspaceFolders)) {
                validationMessage = `A component already exists in ${childFolder} and is already in the workspace`;
            } else {
                existingComponentNotInWorkspace = childFolder;
                validationMessage = `A component already exists in ${childFolder} but it is not in the workspace. It can be added to the workspace instead of creating a new component`;
            }
        } else {
            const entries = await fs.readdir(childFolder);
            if (entries.length === 0) {
                if (await isWritable(childFolder)) {
                    validationMessage = `Component will be created in existing folder ${childFolder}`;
                } else {
                    validationStatus = ValidationStatus.error;
                    validationMessage = `Folder ${childFolder} is not writable`;
                }
            } else {
                validationStatus = ValidationStatus.error;
                validationMessage = `${childFolder} exists and is not empty`;
            }
        }
    } else {
        validationMessage = `Project will be created in ${childFolder}`;
    }

    if (validationStatus === ValidationStatus.ok) {
        // A component with the same name in another physical folder of the workspace
        const duplicate = await findComponentWithName(workspaceFolders, componentName, childFolder);
        if (duplicate) {
            validationStatus = ValidationStatus.warning;
            validationMessage = `A component named '${componentName}' already exists in ${duplicate}`;
        }
    }

    return { status: validationStatus, message: validationMessage, existingComponentNotInWorkspace };
}

async function isDirectory(target: string): Promise<boolean> {
    try {
        return (await fs.stat(target)).isDirectory();
    } catch {
        return false;
    }
}

async function isWritable(target: string): Promise<boolean> {
    try {
        await fs.access(target, fs.constants.W_OK);
        return true;
    } catch {
        return false;
    }
}

async function folderContainsComponent(folder: string): Promise<boolean> {
    for (const candidate of DEVFILE_CANDIDATES) {
        try {
            await fs.access(path.join(folder, candidate));
            return true;
        } catch {
            // try next candidate
        }
    }
    return false;
}

async function getComponentName(folder: string): Promise<string | undefined> {
    for (const candidate of DEVFILE_CANDIDATES) {
        try {
            const content = await fs.readFile(path.join(folder, candidate), 'utf8');
            return parse(content)?.metadata?.name;
        } catch {
            // try next candidate
        }
    }
    return undefined;
}

async function isWorkspaceFolder(folder: string, workspaceFolders: string[]): Promise<boolean> {
    const realFolder = await fs.realpath(folder).catch(() => folder);
    return (await realpathPaths(workspaceFolders ?? [])).includes(realFolder);
}

async function findComponentWithName(
    workspaceFolders: string[],
    componentName: string,
    excludeFolder: string
): Promise<string | undefined> {
    const excludeReal = await fs.realpath(excludeFolder).catch(() => excludeFolder);
    for (const wsFolder of workspaceFolders ?? []) {
        const wsReal = await fs.realpath(wsFolder).catch(() => wsFolder);
        if (wsReal === excludeReal) continue;
        if (await folderContainsComponent(wsFolder)) {
            const name = await getComponentName(wsFolder);
            if (name === componentName) return wsFolder;
        }
    }
    return undefined;
}

async function realpathPaths(paths: string[]): Promise<string[]> {
    const resolved: string[] = [];
    for (const p of paths) {
        resolved.push(await fs.realpath(p).catch(() => p));
    }
    return resolved;
}

/**
 * Checks if project folder can be created, in case it doesn't exit.
 * In case of non-existing project folder - it is required tthat it can be created,
 * so it's nearest existing parent folder should be writable
 *
 * @param folder Expected (non-existing) project folder
 * @returns true if there is an existing and writable parent folder. false otherwise.
 */
async function canRecursivelyCreateProjectFolder(
    folder: string
): Promise<boolean> {
    if (!folder) return false; // Parent doesn't exist

    const folderPath = path.parse(folder);
    const root = folderPath.root;

    // Reconstruct the folder to avoid having `/` (or `\` on Windows) at the end
    let parentFolder: string = path.join(folderPath.dir, folderPath.base).toString();
    let parentFolderExists = false;
    while (parentFolder !== root && !parentFolderExists) {
        parentFolderExists = false;
        try {
            const stats = await fs.stat(parentFolder);
            parentFolderExists = stats.isDirectory();
            if (!parentFolderExists) {
                return false; // Parent exists, but not a directory
            }
        } catch {
            // do nothing
        }

        if (parentFolderExists) {
            try {
                await fs.access(parentFolder, fs.constants.W_OK);
                return true; // Parent exists and is writable
            } catch {
                return false; // Parent folder exists, but isn;t writable
            }
        }
        parentFolder = path.parse(parentFolder).dir;
    }

    return false; // Parent folder doesn't exist
}

/**
 * Returns the validation message if the component name is invalid, and undefined otherwise.
 *
 * @param name the component name to validate
 * @param isComponentBasedValidation component based validation or not
 * @returns the validation message if the component name is invalid, and undefined otherwise
 */
export function validateName(name: string, isComponentBasedValidation = true): string {
    let validationMessage = NameValidator.emptyName(`Please enter a ${isComponentBasedValidation ? 'component' : ''} name.`, name);
    if (!validationMessage) {
        validationMessage = NameValidator.validateMatches(
            `Not a valid ${isComponentBasedValidation ? 'component' : ''} name.
        Please use lower case alphanumeric characters or '-', start with an alphabetic character, and end with an alphanumeric character`,
            name,
        );
    }
    if (!validationMessage) {
        validationMessage = NameValidator.lengthName(
            `${isComponentBasedValidation ? 'Component name' : 'Name'} should be between 2-63 characters`,
            name,
            0,
        );
    }
    return validationMessage;
}

/**
 * Returns the validation message if the component name is invalid, and undefined otherwise.
 *
 * @param portNumber the port number to validate
 * @returns the validation message if the component name is invalid, and undefined otherwise
 */
export function validatePortNumber(portNumber: number): string {
    let validationMessage: string | null;
    const port = portNumber ? portNumber.toString() : '';
    if (NameValidator.emptyName('Empty', port) === null) {
        validationMessage = NameValidator.lengthName(
            'Port number length should be between 1-5 digits',
            port,
            0,
            1,
            5
        );

        if (!validationMessage) {
            if (portNumber < 1 || portNumber > 65535) {
                validationMessage = 'Not a valid port number.'
            }
        }
    }
    return validationMessage;
}

/**
 * Returns a list of possible the devfile capabilities.
 *
 * Currently the capabilities are predefined and include:
 * - Debug Support
 * - Deploy Support
 *
 * @returns a list of the devfile capabilities
 */
export function getDevfileCapabilities(): string[] {
    return ['Debug', 'Deploy'];
}

/**
 * Returns a list of the devfile tags found in devfiles registries.
 *
 * @returns a list of the devfile tags
 */
export async function getDevfileTags(registryUrl?: string): Promise<string[]> {
    const devfileRegistries = await DevfileRegistry.Instance.getRegistryDevfileInfos(registryUrl);

    const devfileTags: string[] = [
        ...new Set(
            devfileRegistries
                .filter((devfileRegistry) => registryUrl ? devfileRegistry.registry.url === registryUrl : true)
                .flatMap((_devfile) => _devfile.tags))
    ]
    return devfileTags.filter((devfileTag) => !devfileTag.toLowerCase().includes('deprecate'));
}

export async function sendUpdatedRegistries(panel: WebviewPanel, registryUrl?: string): Promise<DevfileRegistryInfo[]> {
    if (panel) {
        const registries = await DevfileRegistry.Instance.getRegistries(registryUrl)
        void panel.webview.postMessage({
            action: 'devfileRegistries',
            data: registries,
        });
        return registries;
    }
    return undefined;
}

export function sendUpdatedCapabilities(panel: WebviewPanel) {
    if (panel) {
        void panel.webview.postMessage({
            action: 'devfileCapabilities',
            data: getDevfileCapabilities(),
        });
    }
}

export async function sendUpdatedTags(panel: WebviewPanel, registryUrl?: string) {
    if (panel) {
        void panel.webview.postMessage({
            action: 'devfileTags',
            data: await getDevfileTags(registryUrl),
        });
    }
}

export async function sendUpdatedDevfileInfos(panel: WebviewPanel, registryUrl?: string) {
    if (panel) {
        const devfileInfos = await DevfileRegistry.Instance.getRegistryDevfileInfos(registryUrl);
        void panel.webview.postMessage({
            action: 'devfileInfos',
            data: devfileInfos,
        });
    }
}

export async function sendDevfileForVersion(panel: WebviewPanel, devfileInfo?: DevfileInfo, version?: string) {
    if (panel && devfileInfo) {
        const devfile = await DevfileRegistry.Instance.getRegistryDevfile(devfileInfo.registry.url, devfileInfo.name, version);
        void panel.webview.postMessage({
            action: 'devfile',
            data: devfile
        });
    }
}