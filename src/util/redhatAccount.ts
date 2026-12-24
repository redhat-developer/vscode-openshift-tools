/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import { authentication, AuthenticationGetSessionOptions, AuthenticationSession, commands, extensions, Uri, window } from 'vscode';

export const REDHAT_ACCOUNT_EXTENSION_ID = 'redhat.vscode-redhat-account';
const REDHAT_ACCOUNT_AUTH_PROVIDER = 'redhat-account-auth';
const REDHAT_ACCOUNT_URL = 'https://github.com/redhat-developer/vscode-redhat-account';

// one actionable notification per session, shared by all entry points
let notificationShown = false;

export function isRedHatAccountAvailable(): boolean {
    return !!extensions.getExtension(REDHAT_ACCOUNT_EXTENSION_ID);
}

async function notifyRedHatAccountUnavailable(): Promise<void> {
    if (notificationShown) {
        return;
    }
    notificationShown = true;
    const selection = await window.showErrorMessage(
        `The 'Red Hat Authentication' extension (${REDHAT_ACCOUNT_EXTENSION_ID}) is missing or disabled. ` +
        '\'Sign in with Red Hat\' and Red Hat cloud features are unavailable until it is installed.',
        'Install',
        'Learn More',
    );
    if (selection === 'Install') {
        try {
            await commands.executeCommand('workbench.extensions.installExtension', REDHAT_ACCOUNT_EXTENSION_ID);
        } catch {
            void window.showErrorMessage(
                'Couldn\'t install \'Red Hat Authentication\' automatically. ' +
                `Install the ${REDHAT_ACCOUNT_EXTENSION_ID} extension manually and try again.`,
            );
        }
    } else if (selection === 'Learn More') {
        // Open the extension's page in the Extensions editor - resolved
        // against the gallery configured for this VS Code build (Marketplace
        // or OpenVSX) - falling back to the repository page when it is not
        // available in any gallery.
        void commands.executeCommand('extension.open', REDHAT_ACCOUNT_EXTENSION_ID).then(
            undefined,
            () => commands.executeCommand('vscode.open', Uri.parse(REDHAT_ACCOUNT_URL)),
        );
        // Notification actions dismiss the toast; re-show it so the message
        // and its Install action stay available after opening the page.
        notificationShown = false;
        void notifyRedHatAccountUnavailable();
    }
}

/**
 * Verifies that the Red Hat Authentication extension is installed and enabled,
 * prompting the user to install it (once per session) when it is not.
 *
 * @returns `true` when the extension is available
 */
export async function ensureRedHatAccount(): Promise<boolean> {
    if (isRedHatAccountAvailable()) {
        return true;
    }
    await notifyRedHatAccountUnavailable();
    return false;
}

/**
 * Returns the Red Hat account authentication session, or `null` when the
 * Red Hat Authentication extension is missing or disabled. In that case a
 * single actionable notification (shared across call sites) is shown instead
 * of failing with an unhandled rejection.
 *
 * @param options session options passed through to `authentication.getSession`
 */
export async function getRedHatAccountSession(options: AuthenticationGetSessionOptions = {}): Promise<AuthenticationSession | null> {
    if (!isRedHatAccountAvailable()) {
        await notifyRedHatAccountUnavailable();
        return null;
    }
    try {
        const session = await authentication.getSession(REDHAT_ACCOUNT_AUTH_PROVIDER, ['openid'], options);
        return session ?? null;
    } catch (err) {
        if (err instanceof Error && err.message.includes('No authentication provider')) {
            // the extension is present but disabled, so its provider never registered
            await notifyRedHatAccountUnavailable();
            return null;
        }
        throw err;
    }
}
