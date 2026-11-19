/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import { window } from 'vscode';
import { KubeConfigInfo } from '../../util/kubeUtils';
import { readStateFile, stateFilePath, writeStateFile } from '../../devfile/stateDirectory';

/**
 * A service binding recorded for a component. Bindings are persisted so that
 * they can be listed, unbound, and — for `projection`-mode bindings — re-applied
 * whenever the component's workload is (re)deployed.
 */
export interface BindingRecord {
    /** User-chosen name of the binding; also the directory under SERVICE_BINDING_ROOT. */
    name: string;
    /** How the binding is realized: a `servicebinding.io` CR, or direct workload projection. */
    mode: 'cr' | 'projection';
    /** Name of the Secret referenced by the service's `.status.binding.name`. */
    secretName: string;
    /** The bound Provisioned Service. */
    service: {
        apiVersion: string;
        kind: string;
        name: string;
        namespace: string;
    };
    /**
     * The workload the binding was created against. Projection-mode re-apply
     * uses it to target this workload only, instead of every workload in the
     * component's deploy manifest.
     */
    workload?: {
        kind: string;
        name: string;
    };
    createdAt: string;
}

interface BindingContextState {
    bindings: BindingRecord[];
}

interface BindingStateFile {
    version: 1;
    contexts: Record<string, BindingContextState>;
}

const BINDING_STATE_FILE = 'bindstate.json';

/**
 * Builds a unique key identifying the cluster/namespace the bindings belong to,
 * so the same component can carry different bindings on different clusters.
 */
function currentBindingContextKey(): string {
    const kubeConfigInfo = new KubeConfigInfo();
    const kc = kubeConfigInfo.getEffectiveKubeConfig();
    const cluster = kc.getCurrentCluster?.()?.server ?? 'unknown';
    const namespace = kubeConfigInfo.findContext(kc.currentContext)?.namespace ?? 'default';
    return `${cluster}/${namespace}`;
}

/**
 * Reads the binding state file, distinguishing a missing file (the component
 * simply has no bindings yet) from a corrupted one: a file that exists but
 * cannot be parsed or has an unexpected shape must never be treated as empty
 * state, or a subsequent save would silently overwrite all existing records.
 *
 * @param componentPath the root path of the component
 * @returns the parsed state, plus whether the on-disk file is corrupted
 */
async function readBindingStateFile(
    componentPath: string,
): Promise<{ file: BindingStateFile; corrupted: boolean }> {
    let raw: string | null;
    try {
        raw = await readStateFile(componentPath, BINDING_STATE_FILE);
    } catch {
        raw = null;
    }

    if (raw === null) {
        return { file: { version: 1, contexts: {} }, corrupted: false };
    }

    try {
        const parsed = JSON.parse(raw);

        if (parsed?.version === 1 && parsed.contexts) {
            return { file: parsed as BindingStateFile, corrupted: false };
        }
    } catch {
        // reported as corruption below
    }

    return { file: { version: 1, contexts: {} }, corrupted: true };
}

/** Paths already warned about, so a corrupted file produces a single notification. */
const reportedCorrupted = new Set<string>();

/**
 * Surfaces a corrupted-state warning once per file. Called from the read paths,
 * which must keep working (tree refresh, deploy/dev re-apply); the write paths
 * refuse to touch a corrupted file instead of overwriting it.
 *
 * @param componentPath the root path of the component
 */
function reportCorruptedStateFile(componentPath: string): void {
    const filePath = stateFilePath(componentPath, BINDING_STATE_FILE);
    if (reportedCorrupted.has(filePath)) {
        return;
    }
    reportedCorrupted.add(filePath);
    void window.showErrorMessage(
        `The service binding state file '${filePath}' is corrupted and cannot be read. Fix or delete it; service bindings will not be saved until then.`,
    );
}

/**
 * Guards the write paths: never modifies a state file that exists but cannot
 * be parsed, so no existing binding records are ever lost to a bad overwrite.
 *
 * @param componentPath the root path of the component
 * @param corrupted whether the on-disk file is corrupted
 * @throws an error when the file is corrupted
 */
function assertStateFileWritable(componentPath: string, corrupted: boolean): void {
    if (corrupted) {
        throw new Error(
            `The service binding state file '${stateFilePath(componentPath, BINDING_STATE_FILE)}' is corrupted; refusing to overwrite it. Fix or delete the file to continue.`,
        );
    }
}

async function writeBindingStateFile(componentPath: string, file: BindingStateFile): Promise<void> {
    await writeStateFile(componentPath, BINDING_STATE_FILE, JSON.stringify(file, null, 2));
}

/**
 * Returns the service bindings recorded for the component in the current
 * cluster/namespace context, in `.openshift-toolkit/bindstate.json`.
 *
 * @param componentPath the root path of the component
 * @returns the recorded bindings, empty when none exist
 */
export async function loadBindingRecords(componentPath: string): Promise<BindingRecord[]> {
    const { file, corrupted } = await readBindingStateFile(componentPath);

    if (corrupted) {
        reportCorruptedStateFile(componentPath);
        return [];
    }

    return file.contexts[currentBindingContextKey()]?.bindings ?? [];
}

/**
 * Records (or replaces, when a binding with the same name exists) a service
 * binding for the component in the current cluster/namespace context.
 *
 * @param componentPath the root path of the component
 * @param record the binding to record
 * @throws when the state file exists but is corrupted — it is never overwritten
 */
export async function saveBindingRecord(componentPath: string, record: BindingRecord): Promise<void> {
    const { file, corrupted } = await readBindingStateFile(componentPath);
    assertStateFileWritable(componentPath, corrupted);

    const key = currentBindingContextKey();
    const context = file.contexts[key] ?? { bindings: [] };

    const index = context.bindings.findIndex((binding) => binding.name === record.name);

    if (index >= 0) {
        context.bindings[index] = record;
    } else {
        context.bindings.push(record);
    }

    file.contexts[key] = context;

    await writeBindingStateFile(componentPath, file);
}

/**
 * Removes the binding with the given name from the component's recorded
 * bindings in the current cluster/namespace context.
 *
 * @param componentPath the root path of the component
 * @param bindingName the name of the binding to remove
 * @throws when the state file exists but is corrupted — it is never overwritten
 */
export async function removeBindingRecord(componentPath: string, bindingName: string): Promise<void> {
    const { file, corrupted } = await readBindingStateFile(componentPath);
    assertStateFileWritable(componentPath, corrupted);

    const key = currentBindingContextKey();
    const context = file.contexts[key];

    if (!context) {
        return;
    }

    context.bindings = context.bindings.filter((binding) => binding.name !== bindingName);
    file.contexts[key] = context;

    await writeBindingStateFile(componentPath, file);
}
