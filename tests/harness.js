"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION_DIR = path.join(__dirname, "..", "browser-extension");
const MODULE_FILES = [
  "vendor/crypto-js.min.js",
  "background/runtime.js",
  "background/garmin.js",
  "background/mywhoosh.js",
  "background/blocks.js",
  "background/strava.js"
];

function createStorageAreaStub(initial = {}) {
  const data = { ...initial };

  const readKeys = (keys) => {
    if (keys === null || keys === undefined) {
      return { ...data };
    }
    const list = Array.isArray(keys) ? keys : [keys];
    const result = {};
    for (const key of list) {
      if (Object.hasOwn(data, key)) {
        result[key] = data[key];
      }
    }
    return result;
  };

  return {
    data,
    get: async (keys) => readKeys(keys),
    set: async (values) => {
      Object.assign(data, values);
    },
    remove: async (keys) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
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

function createChromeStub(options = {}) {
  const notifications = [];

  return {
    notifications,
    storage: {
      local: createStorageAreaStub(options.storage || {})
    },
    runtime: {
      lastError: null,
      getURL: (file) => `chrome-extension://test/${file}`,
      getManifest: () => ({ version: options.version || "0.0.0-test" })
    },
    notificationsApi: null,
    tabs: {
      query: async () => [],
      create: async () => ({ id: 1 }),
      update: async () => ({ id: 1 }),
      get: async () => ({ id: 1, status: "complete" }),
      remove: async () => {},
      sendMessage: async () => ({ ok: true }),
      onUpdated: { addListener() {}, removeListener() {} },
      onRemoved: { addListener() {}, removeListener() {} }
    },
    scripting: {
      executeScript: async () => []
    }
  };
}

function loadMwg(options = {}) {
  const chromeStub = createChromeStub(options);
  chromeStub.notifications = {
    created: [],
    async create(id, opts) {
      chromeStub.notifications.created.push({ id, opts });
      return id;
    }
  };

  const sandbox = {
    MWG: {},
    chrome: chromeStub,
    console,
    crypto: globalThis.crypto,
    fetch: options.fetch || (async () => {
      throw new Error("fetch is not stubbed in this test");
    }),
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    FormData: globalThis.FormData,
    Blob: globalThis.Blob
  };

  const context = vm.createContext(sandbox);
  for (const file of MODULE_FILES) {
    const source = fs.readFileSync(path.join(EXTENSION_DIR, file), "utf8");
    vm.runInContext(source, context, { filename: file });
  }

  return { MWG: context.MWG, chrome: chromeStub, context };
}

function withoutVmPrototypes(value) {
  return JSON.parse(JSON.stringify(value));
}

module.exports = { loadMwg, createChromeStub, createStorageAreaStub, withoutVmPrototypes, EXTENSION_DIR };
