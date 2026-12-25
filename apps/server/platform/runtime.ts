import { knowledgeDataDirectory } from '../../../packages/core/knowledge-data-path.js';
import type { AppConfig } from '../../../shared/contracts.js';
import type { HostConfig } from '../../../shared/platform-contracts.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { platformSettings } from './settings.js';
import { noteService } from '../../../packages/core/notes.js';
import { assetService } from '../../../packages/core/assets.js';
import { recoveryService } from '../../../packages/core/recovery.js';
import { shareService } from '../../../packages/core/shares.js';
import { createKnowledgeRuntime } from '../agent/routes.js';
import { assertRoot } from '../../../packages/core/indexing/reconcile.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import { loadAgentConfig } from '../../../packages/core/agent/config.js';
import { collectionService } from '../../../packages/core/collections/service.js';
import { blogService } from '../../../packages/core/blog/service.js';
import { createToDooService } from '../../../packages/core/to-doo/service.js';
import { createToDooInterop } from '../../../packages/core/to-doo/interop.js';
import { createToDooNotifications } from '../../../packages/core/to-doo/notifications.js';
import { getToDooInstallationId } from '../to-doo/installation.js';
import { createGraphService } from '../../../packages/core/graph/service.js';
import { createGraphModel, type GraphBinding } from '../../../packages/core/graph/model.js';
import { createKnowledgeGraph } from '../../../packages/core/graph/knowledge-service.js';
import { officeSearchIndex } from '../../../packages/core/office/search.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

async function createRuntime(config: AppConfig, db: AppDatabase, graphBinding?:GraphBinding) {
  if (config.agentConfigFile)
    config.agent = loadAgentConfig(config.agentConfigFile, config.knowledgeRoot);
  assertRoot(config, db);
  const notes = noteService(config, db);
  const knowledge = await createKnowledgeRuntime(config, db, notes);
  let collections: ReturnType<typeof collectionService>;
  try {
    collections = collectionService(config, db, notes);
  } catch (error) {
    await knowledge.stopWatching();
    await Promise.allSettled([
      knowledge.worker.close(),
      knowledge.files.close(),
      knowledge.snapshots.close(),
      knowledge.indexing.close(),
    ]);
    throw error;
  }
  let toDooBundle: {
    service: ReturnType<typeof createToDooService>;
    interop: ReturnType<typeof createToDooInterop>;
    notifications: ReturnType<typeof createToDooNotifications>;
  } | undefined;
  let graph: ReturnType<typeof createGraphService> | undefined;
  let officeIndex: ReturnType<typeof officeSearchIndex> | undefined;
  const office = () => (officeIndex ??= officeSearchIndex(config, db));
  let graphBundle: { model: ReturnType<typeof createGraphModel>; knowledge: ReturnType<typeof createKnowledgeGraph> } | undefined;
  function fullGraph() {
    if (graphBundle) return graphBundle;
    const model = createGraphModel(config, db, graphBinding);
    const service = createKnowledgeGraph(config, db, notes, model);
    service.start();
    graphBundle = { model, knowledge: service };
    return graphBundle;
  }
  // Analysis starts with the library, without requiring the graph application to be opened.
  // A damaged optional graph domain remains isolated from normal note operations.
  try { fullGraph(); } catch { /* Its endpoints retain the recovery error; never replace user decisions. */ }
  const reconcileOffice = () => {
    try { office().schedule(); } catch { /* Optional derived data must not prevent ordinary note access. */ }
  };
  const officeIndexEnabled = config.indexing?.enabled !== false;
  if (officeIndexEnabled) reconcileOffice();
  const officeReconcile = officeIndexEnabled && config.indexing?.watch !== false
    ? setInterval(reconcileOffice, 5 * 60_000).unref()
    : undefined;
  function toDoo() {
    if (toDooBundle) return toDooBundle;
    const service = createToDooService(config, db, notes);
    let interop: ReturnType<typeof createToDooInterop> | undefined;
    let notifications: ReturnType<typeof createToDooNotifications> | undefined;
    try {
      interop = createToDooInterop(service, { db, dataRoot: config.dataRoot });
      notifications = createToDooNotifications(service, { db, dataRoot: config.dataRoot, installationId: getToDooInstallationId(db), origin: config.origin });
      notifications.start();
      interop.start();
      toDooBundle = { service, interop, notifications };
      return toDooBundle;
    } catch (error) {
      for (const stop of [() => notifications?.close(), () => interop?.close(), () => service.close()]) {
        try { void Promise.resolve(stop()).catch(() => {}); } catch { /* Preserve the initialization error. */ }
      }
      toDooBundle = undefined;
      throw error;
    }
  }
  // Corrupt optional application data must not make notes or the whole host unavailable.
  // Its own endpoints report the actual recovery error, and retry after the files are fixed.
  if (existsSync(join(knowledgeDataDirectory(config.knowledgeRoot), 'apps/to-doo/manifest.json'))) {
    try { toDoo(); } catch { /* Isolated to To Doo; do not replace or remove its data. */ }
  }
  return {
    config,
    notes,
    knowledge,
    collections,
    get officeSearch() { return office(); },
    closeOfficeSearch: async () => {
      clearInterval(officeReconcile);
      await officeIndex?.close();
    },
    get graph() { return graph ??= createGraphService(config, db, notes); },
    get graphModel() { return fullGraph().model; },
    get knowledgeGraph() { return fullGraph().knowledge; },
    closeGraph: async () => {
      await graphBundle?.knowledge.close(); graphBundle = undefined;
      await graph?.close(); graph = undefined;
    },
    blog: blogService(config, db, notes),
    get toDoo() { return toDoo().service; },
    get toDooInterop() { return toDoo().interop; },
    get toDooNotifications() { return toDoo().notifications; },
    closeToDoo: async () => {
      if (!toDooBundle) return;
      await toDooBundle.notifications.close();
      await toDooBundle.interop.close();
      toDooBundle.service.close();
      toDooBundle = undefined;
    },
    assets: assetService(config, db, notes),
    recovery: recoveryService(config, db, notes),
    shares: shareService(db, notes),
  };
}
export function platformRuntime(config: HostConfig, db: AppDatabase, graphBinding?:GraphBinding) {
  const settings = platformSettings(config, db);
  let runtime: Awaited<ReturnType<typeof createRuntime>> | undefined;
  let activation: Promise<void> | undefined;
  let error: string | undefined,
    closing = false;
  function activate() {
    if (activation) return activation;
    if (runtime || closing) return Promise.resolve();
    activation = (async () => {
      try {
        const resolved = settings.configured();
        if (!resolved) return;
        runtime = await createRuntime(resolved, db, graphBinding);
        error = undefined;
      } catch (e) {
        error = (e as any).code || 'RUNTIME_INITIALIZATION_FAILED';
      }
    })().finally(() => {
      activation = undefined;
    });
    return activation;
  }
  function get() {
    if (closing) fail(503, 'RUNTIME_STOPPING');
    if (!runtime) fail(503, error || 'SETUP_REQUIRED', '知识库尚未就绪', true);
    assertRoot(runtime.config, db);
    return runtime;
  }
  return {
    settings,
    activate,
    get,
    status: () => {
      const value = settings.status(!!runtime, !!activation, error);
      const search = runtime?.knowledge.worker.readiness();
      value.components.search = !!search?.tokenizerReady && !!search?.vectorReady;
      return value;
    },
    reconfigureSearch: (updates: Partial<AppConfig>) => get().knowledge.reconfigureSearch(updates),
    close: async () => {
      closing = true;
      await activation;
      if (!runtime) return;
      const k = runtime.knowledge;
      await runtime.closeOfficeSearch();
      await runtime.closeGraph();
      await runtime.closeToDoo();
      await runtime.collections.close();
      await k.stopWatching();
      await k.worker.close();
      await k.files.close();
      await k.snapshots.close();
      await k.indexing.close();
    },
  };
}
export function lazyService<T extends object>(read: () => T): T {
  return new Proxy({} as T, {
    get:
      (_target, key) =>
      (...args: unknown[]) => {
        const instance = read();
        const member = (instance as any)[key];
        return typeof member === 'function' ? member.apply(instance, args) : member;
      },
  });
}
