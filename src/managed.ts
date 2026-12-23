import type { SyncSession } from "@absolutejs/sync/client";

type Kind = "read" | "mutate" | "subscribe";
type RequestInfo = { name: string; kind: Kind; args: unknown };
type PageEvent =
  | { name: string; state: "update"; value: unknown }
  | { name: string; state: "closed" };
export type ExpoManagedBridgeOptions = {
  session: SyncSession;
  /** One AbortSignal per top-level document. Abort before navigation or unmount. */
  signal: AbortSignal;
  origin: string;
  authorize: (request: RequestInfo, session: SyncSession) => Promise<boolean>;
  routes: ReadonlyMap<
    string,
    {
      read?: (args: unknown) => unknown;
      mutate?: (args: unknown) => Promise<unknown>;
      subscribe?: (args: unknown, emit: (value: unknown) => void) => () => void;
      project: (value: unknown, kind: Kind) => unknown;
    }
  >;
  emit: (event: PageEvent) => void;
};
function bounded(value: unknown) {
  const json = JSON.stringify(value);
  if (
    !json ||
    json.length > 65536 ||
    new TextEncoder().encode(json).length > 65536
  )
    throw Error();
  return JSON.parse(json) as unknown;
}
/** Trusted native glue supplies frame metadata, never use fields of the message. */
export function createExpoManagedSyncBridge(options: ExpoManagedBridgeOptions) {
  const { session, signal, origin, authorize, emit } = options;
  if (
    !origin.startsWith("https://") ||
    new URL(origin).origin !== origin ||
    signal.aborted ||
    !session.valid()
  )
    throw Error("Invalid Sync page");
  const routes = new Map(options.routes);
  const live = new Map<
    string,
    { stop: () => void; busy: boolean; queued?: { value: unknown } }
  >();
  let closed = false,
    pending = 0;
  const stop = (name: string) => {
    const sub = live.get(name);
    if (!sub) return;
    live.delete(name);
    try {
      sub.stop();
    } catch {}
    if (!signal.aborted)
      try {
        emit({ name, state: "closed" });
      } catch {}
  };
  const close = () => {
    closed = true;
    for (const name of [...live.keys()]) stop(name);
    signal.removeEventListener("abort", close);
    session.signal.removeEventListener("abort", close);
  };
  session.signal.addEventListener("abort", close, { once: true });
  signal.addEventListener("abort", close, { once: true });
  const assert = () => {
    if (closed || signal.aborted || !session.valid()) throw Error();
  };
  async function allow(info: RequestInfo) {
    assert();
    await session.check("read");
    assert();
    if (
      (await authorize({ ...info, args: bounded(info.args) }, session)) !== true
    )
      throw Error();
    assert();
  }
  return {
    close,
    async request(
      frame: { origin: string; mainFrame: boolean },
      message: unknown,
    ) {
      if (++pending > 16) {
        pending--;
        throw Error("Sync bridge busy");
      }
      try {
        assert();
        if (frame.origin !== origin || frame.mainFrame !== true) throw Error();
        const {
          kind,
          name,
          args = null,
        } = bounded(message) as
          | RequestInfo
          | { kind: "unsubscribe"; name: string; args?: unknown };
        if (typeof name !== "string" || !/^[a-zA-Z0-9._-]{1,80}$/.test(name))
          throw Error();
        const route = routes.get(name);
        if (!route) throw Error();
        if (kind === "unsubscribe") {
          stop(name);
          return null;
        }
        if (kind !== "read" && kind !== "subscribe" && kind !== "mutate")
          throw Error();
        const info = { kind, name, args };
        await allow(info);
        assert();
        if (kind !== "subscribe") {
          const fn = route[kind];
          if (!fn) throw Error();
          const result = await fn(bounded(args));
          await allow(info);
          assert();
          const value = bounded(route.project(result, kind));
          assert();
          return value;
        }
        if (!route.subscribe || live.has(name) || live.size >= 16)
          throw Error();
        const sub: {
          stop: () => void;
          busy: boolean;
          queued?: { value: unknown };
        } = { stop: () => {}, busy: false };
        live.set(name, sub);
        const publish = async (value: unknown) => {
          if (live.get(name) !== sub) return;
          if (sub.busy) {
            sub.queued = { value };
            return;
          }
          sub.busy = true;
          try {
            do {
              sub.queued = undefined;
              await allow(info);
              assert();
              if (live.get(name) !== sub) return;
              const queued = (sub as { queued?: { value: unknown } }).queued;
              if (queued) {
                value = queued.value;
                continue;
              }
              const projected = bounded(route.project(value, kind));
              assert();
              if (live.get(name) === sub)
                emit({ name, state: "update", value: projected });
              const latest = (sub as { queued?: { value: unknown } }).queued;
              if (!latest) break;
              value = latest.value;
            } while (true);
          } catch {
            if (live.get(name) === sub) stop(name);
          } finally {
            sub.busy = false;
          }
        };
        try {
          sub.stop = route.subscribe(bounded(args), (value) => {
            void publish(value);
          });
          if (live.get(name) !== sub) sub.stop();
          assert();
          return null;
        } catch {
          if (live.get(name) === sub) stop(name);
          throw Error();
        }
      } catch {
        throw Error("Sync page request denied");
      } finally {
        pending--;
      }
    },
  };
}
