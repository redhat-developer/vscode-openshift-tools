/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/
import { commands, Uri, window, workspace } from 'vscode';
import { ValidationResult } from '../common/validationResult';

const notifiedComponentFolders = new Set<string>();

/**
 * Offers to add an existing component folder to the workspace when validation found a
 * component in the target folder that is not part of the workspace. Each folder is
 * notified about at most once until {@link resetNotifiedComponentFolders} is called.
 *
 * @param result the validation result to act on
 * @returns a Promise that resolves when the notification has been handled
 */
export async function notifyExistingComponentNotInWorkspace(result: ValidationResult): Promise<void> {
    const folderPath = result?.existingComponentNotInWorkspace;
    if (!folderPath || notifiedComponentFolders.has(folderPath)) {
        return;
    }
    notifiedComponentFolders.add(folderPath);
    const answer = await window.showInformationMessage(
        `A component already exists in ${folderPath} but it is not in the workspace. Do you want to add it to the workspace instead of creating a new component?`,
        'Add to Workspace'
    );
    if (answer === 'Add to Workspace') {
        workspace.updateWorkspaceFolders(
            workspace.workspaceFolders ? workspace.workspaceFolders.length : 0,
            null,
            { uri: Uri.file(folderPath) },
        );
        void commands.executeCommand('openshift.componentsView.refresh');
    }
}

/**
 * Returns the physical paths of the current workspace folders.
 *
 * @returns the workspace folder paths, or an empty array when there is no workspace
 */
export function getWorkspaceFolderPaths(): string[] {
    return workspace.workspaceFolders?.map((wsFolder) => wsFolder.uri.fsPath) ?? [];
}

/**
 * Clears the set of folders already notified about, allowing them to be notified again.
 */
export function resetNotifiedComponentFolders(): void {
    notifiedComponentFolders.clear();
}
