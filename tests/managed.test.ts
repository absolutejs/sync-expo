import { expect, test } from "bun:test";
import {
  openSyncSession,
  createMemorySyncLocalStore,
} from "@absolutejs/sync/client";
import { createExpoManagedSyncBridge } from "../src/bridge";
async function fixture() {
  const page = new AbortController();
  const session = await openSyncSession({
    synthetic: true,
    store: createMemorySyncLocalStore(),
    namespace: "ns",
    identity: {
      tenant: "t",
      actor: "a",
      account: "c",
      sessionId: "s",
      permissionRevision: "p",
    },
    signal: new AbortController().signal,
    verify: () => true,
    readUntil: Date.now() + 60000,
  });
  const frame = { origin: "https://app.example", mainFrame: true };
  const state = {
    allowed: true,
    writes: 0,
    stops: 0,
    events: [] as unknown[],
    publish: (_v: unknown) => {},
  };
  const bridge = createExpoManagedSyncBridge({
    session,
    signal: page.signal,
    origin: frame.origin,
    authorize: async () => state.allowed,
    emit: (e) => state.events.push(e),
    routes: new Map([
      [
        "notes",
        {
          read: () => ({ id: 1, private: "hide" }),
          mutate: async () => ({ id: ++state.writes }),
          project: (v) => (v as { id: number }).id,
          subscribe: (_, emit) => {
            state.publish = emit;
            return () => {
              state.stops++;
            };
          },
        },
      ],
    ]),
  });
  return { page, session, state, frame, request: bridge.request };
}
test("native frame and named permissions bound every page mutation and reply", async () => {
  const { request, state, frame, session } = await fixture();
  const write = { kind: "mutate", name: "notes" };
  for (const bad of [
    { ...frame, mainFrame: false },
    { ...frame, origin: "https://another.example" },
  ])
    await expect(request(bad, write)).rejects.toThrow("denied");
  await expect(
    request(frame, { ...write, args: "x".repeat(66000) }),
  ).rejects.toThrow();
  await expect(
    request(frame, { ...write, name: "sync.store.begin" }),
  ).rejects.toThrow();
  expect(await request(frame, { kind: "read", name: "notes" })).toBe(1);
  expect(await request(frame, write)).toBe(1);
  state.allowed = false;
  await expect(request(frame, write)).rejects.toThrow();
  expect(state.writes).toBe(1);
  session.close();
});
test("check every projected update and detach on denial, navigation and logout", async () => {
  for (const mode of ["denied", "navigation", "logout"]) {
    const { request, state, frame, page, session } = await fixture();
    await request(frame, { kind: "subscribe", name: "notes" });
    state.publish({ id: 3, private: "hide" });
    await Bun.sleep(1);
    expect(state.events).toEqual([
      { state: "update", name: "notes", value: 3 },
    ]);
    state.publish({ id: 4 });
    if (mode === "denied") state.allowed = false;
    if (mode === "navigation") page.abort();
    if (mode === "logout") await session.logout();
    await Bun.sleep(1);
    expect(state.stops).toBe(1);
    expect(JSON.stringify(state.events)).not.toContain("4");
    session.close();
  }
});

import { createExpoSyncPageClient } from "../src/client";
test("page proxy pairs subscription and cleanup without exposing storage", async () => {
  const requests: unknown[] = [];
  let receive: (event: {
    name: string;
    state: "update" | "closed";
    value?: unknown;
  }) => void = () => {};
  let removed = false;
  const page = createExpoSyncPageClient({
    request: async (message) => {
      requests.push(message);
      return null;
    },
    onEvent: (listener) => {
      receive = listener;
      return () => {
        removed = true;
      };
    },
  });
  const values: unknown[] = [];
  const stop = await page.subscribe("notes", (v) => values.push(v));
  receive({ name: "notes", state: "update", value: 3 });
  receive({ name: "notes", state: "closed" });
  expect(values).toEqual([3, undefined]);
  await stop();
  await page.subscribe("notes", () => {});
  page.close();
  expect(removed).toBe(true);
  expect(requests).toHaveLength(3);
  expect(() => page.read("notes")).toThrow();
});
