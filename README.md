# @absolutejs/sync-expo

Expo-native persistence and lifecycle integration for
[`@absolutejs/sync`](https://github.com/absolutejs/sync).

- Expo SQLite durable cache, outbox, receipts, cursors, and dead letters.
- Principal-partitioned storage with the same migrations and policy contract as
  web and Capacitor.
- AES-256-GCM record protection with a device-only key held by Expo SecureStore.
- AppState and Expo Network wake-up handling.
- Bounded Expo Background Task integration.

AbsoluteJS provisions this package automatically for Expo applications that use
`@absolutejs/sync`. Direct package consumers can use the exported adapter
functions without AbsoluteJS.

The `@absolutejs/sync-expo/client` and `@absolutejs/sync-expo/bridge` subpaths
remain free of Expo and React Native runtime imports for WebViews and bridge
contract tests. Native bridge hosts inject `expoSyncRandomId`; WebView socket
identities use the browser Crypto API.

Background execution is an acceleration only. Foreground startup, resume, and
connectivity recovery remain authoritative because Android and iOS decide when
deferrable work is allowed to run.
## Cutover to Sync 4.7

Stop all previous writers, including suspended app versions and scheduled jobs. Disable the old endpoint before switching. Run quarantineSyncNamespace for each legacy namespace under offline review with evidence of stopped workers. Clear cached rows and retain protected pending work. Verify completion or no effect independently with reviewSyncOperation. Only verified no effect permits reissue with fresh approval and a new operation ID.

Open a fresh opaque namespace per verified login. Pass tenant, actor, account, permissionRevision and sessionId from the authenticated host, a read lease of at most 24 hours, an AbortSignal and live verify checks. Use session.store for managed access. Use the same session identity across workers and derive sessionKey and durableMutations.scope independently from server credentials. Default to review unless the server atomically retains exact receipts for the entire retry window.

Await session.logout() on account change, signal every runtime and revoke server credentials. An offline runtime needs the host signal or lease expiry to notice remote revocation. Keep keys available for protected review. Never restore a retired namespace. Generated clients using only a namespace need migration before this upgrade.

Run the managed client on the native side. Both raw WebView storage endpoints require synthetic: true for isolated tests. Never attach a production store to the raw bridge. For each defineExpoSyncBackgroundTask wake, return a new verified session handle, endpoint and fresh authorization headers from the async factory. The worker uses Sync's shared claims and closes that handle on exit.
## Managed WebView requests

Use Sync 4.7.1 or newer in 4.x. Bind one native host to one trusted main-frame document. Verify the document URL and frame in native code for every message. Reject callers if your WebView cannot establish these values independently. Abort the document signal before navigation and clear page views on logout. Never populate the frame argument from page JSON.

```ts
import { createExpoManagedSyncBridge } from '@absolutejs/sync-expo/bridge'

// notes belongs to the createSyncClient bound to session.store and session.
const bridge = createExpoManagedSyncBridge({
  session, signal: documentAbort.signal, origin: 'https://app.example',
  authorize: checkCurrentPermission, emit: sendToThisDocument,
  routes: new Map([
    ['notes', {
      read: () => notes.get(),
      subscribe: (_, emit) => notes.subscribe(emit),
      project: state => publicNotes(state)
    }],
    ['addNote', {
      mutate: args => notes.mutate({ name: 'addNote', args: validateNote(args) }),
      project: result => publicReceipt(result)
    }]
  ])
})
// Forward bridge.request(verifiedFrame, message) results only to the same document.
```

Use createExpoSyncPageClient from @absolutejs/sync-expo/client with request and onEvent from your WebView transport. Subscribe once per name. An undefined update clears the view. Each subscription emits projected snapshots, coalescing superseded updates while permission checks run. Supply synchronous projections and cleanup. Restrict input size before parsing native messages. Bridge requests and projected JSON are capped at 64 KiB, with 16 in-flight requests and 16 subscriptions per document. A queued mutation may outlive the page. A lost reply requires receipt lookup or review before another user action.
