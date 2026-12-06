/** Explicit MAIN registration census. Entries do not grant authority; the handler and effect scopes enforce it. */
export const OPERATION_REGISTRY={
  "app-update:manual-status": {
    "principal":"Current trusted application window and main frame",
    "resolver":"MAIN verified installer discovery",
    "scope":"Current installed Windows application",
    "availability":"Passive status for Studio and MuxBot",
    "schema":"Zero arguments",
    "policy":"Validate the sender and return the current display state",
    "effect":"Read in-memory status",
    "projection":"Sequence number, state and verified version when available"
  },
  "app-update:download-installer": {
    "principal":"Current trusted application window and main frame",
    "resolver":"MAIN selects the signed release and installer binding",
    "scope":"Save a verified Windows installer in the native folder chooser",
    "availability":"Requires an independently authenticated newer release",
    "schema":"Zero arguments",
    "policy":"Recheck the frame, protected policy, signature, file digest and size before publishing",
    "effect":"Save the verified file and reveal it in Explorer",
    "projection":"Void"
  },
  "app-update:open": {"principal":"Current trusted MAIN window and main frame; app-wide in Studio and MuxBot, never a guest/subframe","resolver":"MAIN update controller with frame-owned opaque lease; no conversation/project/provider authority","scope":"Current installed application update only; no provider, file-disclosure or conversation grant","availability":"Registered by registerAppUpdateIpc through secureIpc and conversationAuthorityIpc; unconfigured dependencies fail closed","schema":"Zero arguments; no renderer feed, URL, identity or version","policy":"Current sender/frame revalidated; replaces only this frame-owned update lease; no install/restart consent","effect":"Passive discovery only when trusted installed capability, source, clock and ledger exist","projection":"Opaque lease and bounded authenticated update state; no remote content"},
  "app-update:status": {"principal":"Current trusted MAIN window and main frame; app-wide in Studio and MuxBot, never a guest/subframe","resolver":"MAIN update controller with frame-owned opaque lease; no conversation/project/provider authority","scope":"Current installed application update only; no provider, file-disclosure or conversation grant","availability":"Registered by registerAppUpdateIpc through secureIpc and conversationAuthorityIpc; unconfigured dependencies fail closed","schema":"Exact current opaque lease only","policy":"Current sender/frame and owned lease; revalidate security state before projection","effect":"Read update status only; no download, install or restart","projection":"Bounded update state and earned opaque consent token only"},
  "app-update:action": {"principal":"Current trusted MAIN window and main frame; app-wide in Studio and MuxBot, never a guest/subframe","resolver":"MAIN update controller with frame-owned opaque lease; no conversation/project/provider authority","scope":"Current installed application update only; no provider, file-disclosure or conversation grant","availability":"Registered by registerAppUpdateIpc through secureIpc and conversationAuthorityIpc; unconfigured dependencies fail closed","schema":"Current lease plus exact kind/token/approved:true object; no URL/version/configuration","policy":"Current sender/frame/lease, single-use earned token and live security state; explicit Download & Install; separate restart approval plus idle/saved-state admission lock","effect":"Verify quarantined bytes/package before committing acceptance and preparing; restart only at final revalidated boundary","projection":"Bounded current update state; stale asynchronous replies withheld"},
  "app-update:close": {"principal":"Current trusted MAIN window and main frame; app-wide in Studio and MuxBot, never a guest/subframe","resolver":"MAIN update controller with frame-owned opaque lease; no conversation/project/provider authority","scope":"Current installed application update only; no provider, file-disclosure or conversation grant","availability":"Registered by registerAppUpdateIpc through secureIpc and conversationAuthorityIpc; unconfigured dependencies fail closed","schema":"Exact current opaque lease only","policy":"Current sender/frame and owned lease; invalidate only that update session","effect":"Abort discovery/action context and revoke tokens; no native application close","projection":"Void"},
  "jev:status": {"principal":"Current trusted MAIN frame and profile-owned Jev Settings","schema":"No credential or owner payload","resolver":"MAIN JevCredentials with fixed profile owner and captured current frame","policy":"secureIpc sender gate plus JevActor revalidation after awaits; no conversation or provider grant","effect":"Read protected-vault availability and bounded configured/validation/connection state","scope":"Current local profile Jev decision credential only","projection":"JevStatus; no credential bytes","availability":"Registered by registerJevIpc"},
  "jev:save": {"principal":"Current trusted MAIN frame and profile-owned Jev Settings","schema":"Exact requestId revision key object; bounded header-safe key","resolver":"MAIN fixed profile owner and current credential revision","policy":"Existing current-frame, stale-revision, request-replay and serialized protected-vault checks","effect":"Explicitly save or replace customer Jev credential; revoke pending tests/leases","scope":"Current local profile Jev credential only; no provider or Host permission","projection":"Bounded JevStatus; key never returned","availability":"Registered by registerJevIpc"},
  "jev:remove": {"principal":"Current trusted MAIN frame and profile-owned Jev Settings","schema":"Exact requestId revision object","resolver":"MAIN fixed profile owner and current credential revision","policy":"Existing current-frame, stale-revision, request-replay and serialized vault checks","effect":"Explicit local Jev credential removal and pending test/lease revocation","scope":"Current local profile Jev credential only; remote provider data unchanged","projection":"Bounded JevStatus; no credential bytes","availability":"Registered by registerJevIpc"},
  "jev:test": {"principal":"Current trusted MAIN frame explicitly requesting Jev connection test","schema":"Exact requestId revision object","resolver":"MAIN fixed profile owner and protected customer credential lease","policy":"Existing sender/frame/revision checks; only explicit bounded probe; cancellation and credential revocation preserved","effect":"Run existing fixed synthetic connection check through customer Jev decision endpoint","scope":"One requested customer-key probe; no project content or provider entitlement","projection":"Bounded JevStatus; no credential bytes","availability":"Registered by registerJevIpc"},
  "jev:cancel": {"principal":"Current trusted MAIN frame owning a Jev test","schema":"Exact requestId object","resolver":"MAIN pending test identity and captured owning frame","policy":"Existing sender ownership and pending-test identity checks","effect":"Request cancellation of the matching Jev test","scope":"One pending test; no remote-quiescence guarantee","projection":"Existing bounded cancellation result; no credential bytes","availability":"Registered by registerJevIpc"},
 "muse:activity":{principal:"trusted main-frame composer input",schema:"no payload or composer text",resolver:"configured ordinary Muse provider only",policy:"existing sender/frame gate; authenticated availability; debounce and lifecycle epoch; never dispatch a turn",effect:"reset idle deadline and request one pre-wake",scope:"ordinary Muse transport; retained durable authority verified on wake",projection:"void",availability:"registered"},
 "authority:messageFile":{principal:"selected MAIN conversation",schema:"opaque file and exact message IDs; bounded action/page",resolver:"registry message membership plus private AttachmentStore run binding",policy:"MAIN selection fence before/after every await and native dialog; source/hash revalidation",effect:"local bounded preview, native Save As or explicit Reveal",scope:"one exact retained or tool-created file",projection:"safe metadata/content only; no model-input grant",availability:"registered"},
 "authority:exportResponse":{principal:"selected MAIN conversation",schema:"owner and persisted assistant message ID only",resolver:"exact completed assistant response in selected owner registry",policy:"selection fence around every await; native destination; bounded TXT atomic write/hash",effect:"user-invoked response text export",scope:"one persisted response; no workspace artifact authority",projection:"save result and hash only",availability:"registered"},
 "authority:navigate":{principal:"authenticated main-frame navigation",schema:"bounded existing conversation ID only",resolver:"MAIN registry; canonical project re-resolved after draft flush and operation drain",policy:"sender/frame check; new MAIN epoch; revoke existing disclosures; no consent grant",effect:"select one conversation for local navigation",scope:"selected conversation",projection:"conversation/project IDs and MAIN epoch/expiry",availability:"registered"},
 "authority:draft":{principal:"authenticated main-frame navigation",schema:"bounded existing project ID or null",resolver:"MAIN registry project membership rechecked after flush and operation drain",policy:"sender/frame check; new MAIN epoch; revoke existing disclosures; no consent grant",effect:"select an empty draft/project context without creating a record",scope:"selected draft project",projection:"null conversation ID, project ID and MAIN epoch/expiry",availability:"registered"},
 "session:list":{principal:"Studio metadata",schema:"projectId nullable bounded string",resolver:"MAIN registry project membership",policy:"main-frame sender",effect:"read metadata only",scope:"registry metadata",projection:"conversationListMetadata; no messages/drafts",availability:"registered"},
 "session:new":{principal:"Studio",schema:"bounded canonical project path",resolver:"trusted selection creation",policy:"use trusted draft/adoption flow",effect:"no direct session creation",scope:"selected draft",projection:"USE_TRUSTED_CONVERSATION_RESUME",availability:"compatibility handler directs to supported trusted creation"},
 "approval:decide":{principal:"MAIN admitted legacy run",schema:"approvalId and choiceId bounded IDs",resolver:"legacyApprovalSessions and taskControl",policy:"original run/session and offered approval choice",effect:"resolve one existing Host approval",scope:"original admitted task",projection:"terminal boolean",availability:"registered"},
 "muxboost:inspectAvailability":{principal:"public capability metadata",schema:"no arguments",resolver:"actual product Inspect registration and unchanged entitlement",policy:"main-frame sender",effect:"read bounded capability state",scope:"current build/product",projection:"registered, entitled, enabled, busy, reason",availability:"always registered with product Inspect"},
  "authority:attachmentChoice": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:crossFiles": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:revokeFiles": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:state": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:pick": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:newDraft": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:content": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:suspend": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:search": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "authority:saveRun": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:add": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:bulkArchive": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:file": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:observeFile": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:reasoning": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:remove": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:responseRating": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:stopFile": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "conv:update": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "turn:send": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "turn:stop": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "terminal:task": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "terminal:tasks": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "session:resume": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "session:usage": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "approval:get": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "approval:set": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "perms:get": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "perms:set": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "model:list": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "model:select": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "model:contributors": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "session:messages": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "question:answer": {
    "principal": "Studio native selection / conversation",
    "effect": "Native selection; create/open/archive/delete/edit; run/history persistence; provider turns; approval/question handling; local files and history. Resolve targets in MAIN and recheck after awaits.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "project:add": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "project:listRecent": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "project:pickFolder": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "project:probe": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "project:remove": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "project:update": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:githubReviewPrepare": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:githubReviewRun": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:inspectPrepare": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:inspectRun": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:inspectCancel": {
    "principal": "Exact active Cross-Review consent and trusted sender/frame/owner proof",
    "effect": "Abort only the admitted local review signal or original isolated provider session. Retain busy admission until work and cancellation settle; no remote-quiescence claim.",
    "schema": "MAIN validates bounded consentId against its active review and rechecks its captured native authority proof.",
    "projection": "Request acknowledgement only; no transcript or provider session identifiers."
  },
  "muxboost:inspectMessages": {
    "principal": "Studio project/workspace",
    "effect": "Project authoring, probing, review/inspection. Keep existing scope proof, entitlement, confirmation and destination checks; never grant arbitrary path access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:thread": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:chat": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:assist": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:preview": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:remember": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:prepareTurn": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:refreshVisibleTurn": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:sendLocalConversation": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:openLocalConversation": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:newLocalConversation": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:stopLocalConversation": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:decideLocalAction": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:localApprovalPolicy": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:setLocalApprovalPolicy": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:conversationMeta": {
    "principal": "Selected Studio conversation via legacy MuxBoost",
    "effect": "Preserve legacy local chat/thread, stream, stop, approval cards/decisions, preview, memory save, prepare/refresh and history. Resolve project-only calls to the selected local conversation in MAIN and adapt to MainLocalChat/action services. Renderer projectId alone is not authority. muxboost:apply is not registered.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:snapshot": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:configure": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:download": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:cancelDownload": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:remove": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:setupTools": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:load": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:unload": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:benchmark": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:stop": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:cancelAssist": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:localSkills": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:setLocalSkill": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:importLocalChats": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:clearCache": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxboost:clearMemory": {
    "principal": "MuxBoost engine/model administration and diagnostics",
    "effect": "Preserve explicit engine/model setup, diagnostics, local skill toggles, import and user-initiated cache/memory cleanup. Distinguish read/status from durable global mutations.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:list": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:detail": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:catalog": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:historyPage": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:select": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:create": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:update": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:archive": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:remove": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:send": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:cancel": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:decide": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:taskCreate": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:taskUpdate": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:taskDelete": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:taskRun": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:usage": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:react": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:setCapability": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:connectivity": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:attachPick": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:attachBytes": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:attachCancel": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:attachStatus": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:attachRemove": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:attachPreview": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:fileRootAdd": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:fileRootRemove": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelConnect": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelPair": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelEnable": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelBot": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelUnpair": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelDisconnect": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelTest": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelLinkBegin": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelLinkConfirm": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelLinkCancel": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelPairConfirm": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelPairDismiss": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelDeepLink": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:channelOpenChat": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:deliver": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:codingRouteView": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:codingRoute": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:codingNoticeOpen": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:watchCreate": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:watchRevoke": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:studioReportContext": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:studioDeliveryState": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:studioRouteView": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:studioRoute": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:studioReportOpen": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "personal:studioReportFetch": {
    "principal": "Established Personal bot/session principal",
    "effect": "Preserve selection/history, direct send/stop/approval, tasks, capability, channels, delivery, scoped file roots, and Studio reports. The authority is the Personal bot/task/channel and its own capability/root scope, never current Studio selection.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:list": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:detail": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:createProject": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:selectProject": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:updateProject": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:deleteProject": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:createOffice": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:updateOffice": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:moveOffice": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:deleteOffice": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:assignBot": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:updateBot": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:moveBot": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:removeBot": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:catalog": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:taskPreview": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:taskStart": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:taskControl": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:botControl": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:officeControl": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:linkCreate": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:linkUpdate": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:linkDelete": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:artifactPut": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:artifactDelete": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:taskResolve": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:decide": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:jobDetail": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:jobPin": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:activity": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:usage": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:tools": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:filesList": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "muxbot:filesRead": {
    "principal": "MuxBot project/job/bot principal",
    "effect": "Preserve team/project authoring, task preview/start/control, completion, approvals, activity/artifacts, usage and scoped workspace reads. Authority derives from MAIN-loaded job/bot/assignment/workspace. Do not inherit Studio-selection revocation.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:list": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:connect": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:cancelConnect": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:disconnect": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:signOut": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:setup": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:runtimePick": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:loginOpen": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:models": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:usage": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:skills": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:skillSet": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:usageVisible": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:context": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "runtime:repair": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "runtime:status": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "auth:beginLogin": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "auth:cancel": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "auth:signOut": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "auth:status": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "skills:list": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "skills:inspect": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "skills:set": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "skills:import": {
    "principal": "Provider account/runtime/catalog control",
    "effect": "Preserve login, account connection, runtime setup, catalog/usage and skill management. Keep read/status distinct from account, setup and skill mutations; preserve confirmation and busy rules.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:conversationNew": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:conversationOpen": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:conversationModel": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:send": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:stop": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:decide": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:approvalGet": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:approvalSet": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:commands": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "provider:commandResolve": {
    "principal": "Provider conversation/session",
    "effect": "Preserve create/open/model, send, stop, approval and command flows. Bind conversation, session and run; retain provider/workspace scopes at dispatch.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:states": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:vault": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:configure": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:storeToken": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:forget": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:openWorkspaceWeb": {
    "principal": "Plugin/local connector",
    "effect": "Open the selected Workspace service in the system browser after a user action.",
    "schema": "Only the built-in gmail and drive identifiers. MAIN selects the fixed HTTPS destination.",
    "projection": "No URL, account, token, or page content is returned."
  },
  "plugin:workspaceView": {
    "principal": "Foreground desktop user",
    "effect": "Native confirmation and account-scoped Google connector reads for a local native result window.",
    "schema": "Drive or Gmail, bounded query, supported language; sender and frame validated.",
    "projection": "No content returned to renderer, model, history, external channel or logs."
  },
  "plugin:connectStart": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:connectOpen": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:connectCancel": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:proposeWrite": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:decide": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:pending": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:writeAudit": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:localAction": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:localWrite": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:redetect": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:setupInfo": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:install": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:installCancel": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "plugin:openDownload": {
    "principal": "Plugin/local connector",
    "effect": "Preserve status/config, explicitly requested credential operations, write proposals/decisions/audit, local actions and install. Keep credential writes and effects separate with approval and generation fences.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:marketCandles": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:report": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:connection": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:connect": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:disconnect": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:state": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:setPolicy": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:start": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:prepare": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:approve": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:setPaperFee": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:reconcile": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "trading:cancel": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:quote": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:brokerGateway": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:wallets": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:sandboxStatus": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:accountStatus": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:accountConnect": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:accountVerify": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:accountDisconnect": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingConnectors:openSetup": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:status": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:accept": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:arm": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:disarm": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:killSwitch": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:account": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:preview": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:confirm": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:orders": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "tradingLive:cancel": {
    "principal": "Trading account/job principal",
    "effect": "Preserve report/market, paper/live controls, preview, explicit accept/arm/confirm and emergency controls. Resolve job/account/order effect in MAIN; do not collapse to generic project access.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:view": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:pickFiles": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:stageText": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:stageFile": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:stageBytes": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:previewText": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:previewImage": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:previewMedia": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:previewPdf": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:cancelPdf": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:stat": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:readText": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:remove": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:recordSent": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:budget": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:candidates": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:purge": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:sweep": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "attach:commitDraft": {
    "principal": "Attachment scoped owner",
    "effect": "Preserve picker/staging/preview/scoped read, budget, send retention and cleanup. Preserve owner/token/hash/draft scope; internal-only routes remain internal.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "startup:mark": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "window:chrome": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "close:resolve": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "persistence:flushed": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "native:getState": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "native:setLoginItem": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "notify:emit": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "work:report": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "settings:get": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "settings:set": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "profile:get": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "profile:set": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "brand-overrides:list": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "avatar:pick": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "avatar:preview": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "avatar:crop": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "avatar:publish": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "avatar:cancel": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "avatar:staged-url": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "banner:preview": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  },
  "shell:openExternal": {
    "principal": "Public app/window/profile/diagnostics",
    "effect": "Preserve window/quit/persistence, OS integration, preferences/profile, branding/avatar and permitted external opening. Validate sender; distinguish diagnostics/read from mutations and external effects.",
    "schema": "Existing typed channel handler validates payload; MAIN owner/session/project resolver runs before service entry.",
    "projection": "Existing bounded channel result; registry corpus uses metadata projection."
  }
} as const;
export function requireOperation(channel:string){if(!Object.hasOwn(OPERATION_REGISTRY,channel))throw Error('IPC_POLICY_UNREGISTERED: '+channel);return OPERATION_REGISTRY[channel as keyof typeof OPERATION_REGISTRY];}
