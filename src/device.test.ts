/** DeviceKeys uses readonly transactions for reads and fails cleanly on blocked opens. */
import { afterEach, expect, test, vi } from "vitest";
import { DeviceKeys } from "./device";

afterEach(() => {
  vi.unstubAllGlobals();
});

function request<T>(value: T) {
  const req = Object.assign(new EventTarget(), { result: value });
  queueMicrotask(() => req.dispatchEvent(new Event("success")));
  return req;
}

function keyOf(value: unknown, key?: string): string {
  if (key !== undefined) return key;
  if (
    typeof value === "object" &&
    value !== null &&
    "keyId" in value &&
    typeof value.keyId === "string"
  )
    return value.keyId;
  throw new Error("missing key");
}

function fakeIndexedDB() {
  const modes: IDBTransactionMode[] = [];
  const data: Record<string, Map<string, unknown>> = {
    devices: new Map(),
    settings: new Map(),
  };

  const db = {
    close: vi.fn(),
    transaction(_stores: string[], mode: IDBTransactionMode) {
      modes.push(mode);
      const tx = Object.assign(new EventTarget(), {
        objectStore(name: string) {
          const store = data[name];
          return {
            getAll: () => request([...store.values()]),
            get: (key: string) => request(store.get(key)),
            put: (value: unknown, key?: string) => {
              const id = keyOf(value, key);
              store.set(id, value);
              return request(id);
            },
            clear: () => {
              store.clear();
              return request(undefined);
            },
          };
        },
      });
      queueMicrotask(() => tx.dispatchEvent(new Event("complete")));
      return tx;
    },
  };

  return {
    modes,
    open: vi.fn(() => {
      const req = Object.assign(new EventTarget(), { result: db });
      queueMicrotask(() => req.dispatchEvent(new Event("success")));
      return req;
    }),
  };
}

test("uses readonly IndexedDB transactions for reads and readwrite for writes", async () => {
  const idb = fakeIndexedDB();
  vi.stubGlobal("indexedDB", { open: idb.open });

  const keys = new DeviceKeys();
  await keys.load();
  expect(await keys.readRouting()).toBeNull();
  expect(await keys.readPreferences()).toBeNull();
  await keys.writeRouting({ recordId: "r", namespace: "n" });
  expect(await keys.readRouting()).toEqual({ recordId: "r", namespace: "n" });

  expect(idb.modes).toEqual([
    "readonly",
    "readonly",
    "readonly",
    "readwrite",
    "readonly",
  ]);
});

test("fails with device_storage when IndexedDB open is blocked", async () => {
  vi.stubGlobal("indexedDB", {
    open: () => {
      const req = new EventTarget();
      queueMicrotask(() => req.dispatchEvent(new Event("blocked")));
      return req;
    },
  });

  await expect(new DeviceKeys().readRouting()).rejects.toMatchObject({
    code: "device_storage",
  });
});
