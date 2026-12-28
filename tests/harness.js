import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

export const EXTENSION_DIR = path.join(import.meta.dirname, "..", "browser-extension");
const BACKGROUND_DIR = path.join(EXTENSION_DIR, "background");
const SERVICE_WORKER_FILE = "service-worker.js";
const LIBRARY_FILES = readdirSync(BACKGROUND_DIR).filter((file) => file !== SERVICE_WORKER_FILE);

function createStorageAreaStub(initial = {}) {
  const data = { ...initial };

  const readKeys = (keys) => {
    if (keys === null || keys === undefined) {
      return { ...data };
    }
    return Object.fromEntries([keys].flat().filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]));
  };

  return {
    data,
    get: async (keys) => readKeys(keys),
    set: async (values) => {
      Object.assign(data, values);
    },
    remove: async (keys) => {
      for (const key of [keys].flat()) {
        delete data[key];
      }
    },
    clear: async () => {
      for (const key of Object.keys(data)) {
        delete data[key];
      }
    }
  };
}

function createChromeStub({ storage = {}, version = "0.0.0-test" }) {
  const messageListeners = [];

  return {
    messageListeners,
    notifications: { create: async (id) => id },
    storage: { local: createStorageAreaStub(storage) },
    runtime: {
      getURL: (file) => `chrome-extension://test/${file}`,
      getManifest: () => ({ version }),
      onMessage: { addListener: (listener) => messageListeners.push(listener) }
    },
    tabs: {
      query: async () => [],
      create: async () => ({ id: 1 }),
      update: async () => ({ id: 1 }),
      get: async () => ({ id: 1, status: "complete" }),
      remove: async () => {},
      sendMessage: async () => ({ ok: true }),
      onUpdated: { addListener() {}, removeListener() {} }
    },
    scripting: {
      executeScript: async () => []
    }
  };
}

function createModuleLoader(context) {
  const modulesByUrl = new Map();

  const getModule = (url) => {
    if (!modulesByUrl.has(url)) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      modulesByUrl.set(url, new vm.SourceTextModule(source, { context, identifier: url }));
    }
    return modulesByUrl.get(url);
  };

  const overrideExports = (original, overrides) =>
    new vm.SyntheticModule(
      Object.keys(original.namespace),
      function setOverriddenExports() {
        for (const [name, value] of Object.entries(original.namespace)) {
          this.setExport(name, overrides[name] ?? value);
        }
      },
      { context }
    );

  return async (file, overrides = null) => {
    const module = getModule(pathToFileURL(path.join(BACKGROUND_DIR, file)).href);
    if (module.status === "unlinked") {
      await module.link((specifier, importer) => {
        const imported = getModule(new URL(specifier, importer.identifier).href);
        return overrides ? overrideExports(imported, overrides) : imported;
      });
    }
    await module.evaluate();
    return module.namespace;
  };
}

export async function loadExtension({ fetch, storage, version, skipWaiting = false } = {}) {
  const chrome = createChromeStub({ storage, version });
  const context = vm.createContext({
    chrome,
    console,
    crypto: globalThis.crypto,
    fetch: fetch || (async () => {
      throw new Error("fetch is not stubbed in this test");
    }),
    setTimeout: skipWaiting ? (callback) => setTimeout(callback, 0) : setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    Uint8Array,
    FormData,
    Blob
  });
  const loadModule = createModuleLoader(context);

  const extension = {};
  for (const file of LIBRARY_FILES) {
    Object.assign(extension, await loadModule(file));
  }

  return {
    extension,
    chrome,
    context,
    startServiceWorker: async (overrides = {}) => {
      await loadModule(SERVICE_WORKER_FILE, overrides);
      return chrome.messageListeners.at(-1);
    }
  };
}

export function withoutVmPrototypes(value) {
  return JSON.parse(JSON.stringify(value));
}
