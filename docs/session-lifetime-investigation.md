# COD-572 — session-lifetime investigation (investigation-v2 A-D)

- **Issue:** COD-572 — GlotCap web UI: audio session dies after several minutes (teacher-call mode)
- **Promoted slice:** investigation-v2 A-D only, per PM gate comment `13d12d25-36ed-478b-8405-2b08335f0f57` and hydra-PM countersign `a7f263be-7c4d-4112-bb46-46354e1b0d6c` at scope revision `61fd308faf1f705d9bc11f48c164281669ea7ec762d29ecefc6d72d0117dce2a`; bound spec comment `6adae2c8-0552-4aa7-90b6-e196215a55d3` (digest `61c7bc21b69389268e71b4ec67514a75213bb47a5e462205509838fcb15c2156`).
- **Repository:** `TechGodHQ/glotcap-web` only (Apache-2.0). No core, Convex, provider, deployment or production change.
- **Mode:** source-only, synthetic transport, fixed fake clock, no network/provider/Convex call, no real credentials.
- **Investigation clock:** `2026-11-13T00:00:00Z`.
- **Current source tested:** `d04b6d4cf0cf35075a44288f56ea645792e39be9` (PR #10, current web main at run).
- **Spec baseline duty:** `3c0adbd53cd7d09f69fc2167ae34eaf977482274` (web PR #2), exercised in a detached disposable worktree with that commit's own lockfile.
- **Result:** healthy synthetic renewal survives simulated 12:30 in both fallback and TTL branches; three stale-old-client isolation gaps are reproduced as red diagnostic oracles; a bounded renewal-bootstrap failure path terminates the session at about 4m30s with the default reconnect policy. Production root cause is **not** established offline. `not-reproduced` remains the honest status for the healthy-renewal matrix. A separately gated F1-F3 follow-on slice added the implicated-file-only currentness guard; the three isolation oracles now pass as hard regression assertions (see "F1-F3 follow-on guard" under Findings).

This investigation does not close COD-572. The parent fix, conditional live branch E, and both uninterrupted real 60-minute sessions remain later, separate gates.

## Environment and binding

| Item              | Value                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------ |
| Service UID       | `10000`                                                                                    |
| Bun               | `1.2.7`                                                                                    |
| Node              | `v26.12.1`                                                                                 |
| Ticket worktree   | `/opt/data/work/glotcap-COD-572-investigation-20261215`                                    |
| Ticket branch     | `runner/cod-572-session-lifetime-investigation` from `origin/main` = `d04b6d4...`          |
| Baseline worktree | `/opt/data/tmp/glotcap-web-baseline-3c0adbd` at `3c0adbd53cd7d09f69fc2167ae34eaf977482274` |
| Vitest            | `4.1.2`, repo `happy-dom` configuration                                                    |
| Install           | `bun install --frozen-lockfile --ignore-scripts` (committed lockfile)                      |

No real URL, token, provider configuration, auth header, raw HAR, audio, transcript or private data appears in this report. All sessions, markers and keys are synthetic (`stt.example.test`, `synthetic-key-*`).

## Exact commands and exit codes

Run from the ticket worktree unless noted. Output captured in this runner's logs; red probe values are reproduced below.

| #   | Command                                                                                                                                                                                                                                                   | Exit | Result                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------- |
| 1   | `id -u`                                                                                                                                                                                                                                                   | 0    | `10000`                                                                |
| 2   | `bun --version`                                                                                                                                                                                                                                           | 0    | `1.2.7`                                                                |
| 3   | `node --version`                                                                                                                                                                                                                                          | 0    | `v26.12.1`                                                             |
| 4   | `git rev-parse HEAD`                                                                                                                                                                                                                                      | 0    | `d04b6d4cf0cf35075a44288f56ea645792e39be9`                             |
| 5   | `bun install --frozen-lockfile --ignore-scripts`                                                                                                                                                                                                          | 0    | 1003 packages installed                                                |
| 6   | `bun run test -- src/__tests__/stt-recycle-strategy.test.ts src/__tests__/stt-connection-coordinator.test.ts src/__tests__/speaking-session-stt.test.tsx src/__tests__/speaking-session-lifecycle.test.tsx src/__tests__/speaking-session-usage.test.tsx` | 0    | 5 files / 27 tests passed at `d04b6d4`                                 |
| 7   | same baseline command at detached `3c0adbd` with its own lockfile                                                                                                                                                                                         | 0    | 5 files / 27 tests passed, 975 packages installed                      |
| 8   | `bunx vitest run src/__tests__/session-lifetime-investigation.test.ts --reporter=verbose`                                                                                                                                                                 | 1    | 18 tests: 15 passed, 3 failed (the three red diagnostic oracles below) |
| 9   | `bun run lint`                                                                                                                                                                                                                                            | 0    | no findings                                                            |
| 10  | `bun run typecheck`                                                                                                                                                                                                                                       | 0    | no errors                                                              |
| 11  | `bun run format -- --check docs/session-lifetime-investigation.md src/__tests__/session-lifetime-investigation.test.ts`                                                                                                                                   | 0    | formatted                                                              |

`quality:ci`, `build`, browser/audio, provider, Convex and the two real 60-minute sessions were **not** run and are **not** claimed. Command 8 is intentionally non-zero at this investigation baseline because three desired-isolation oracles are red; they must not be weakened to make CI green. The separately gated F1-F3 follow-on slice legitimately turns those oracles green by adding the guard (see "F1-F3 follow-on guard" under Findings); the red receipts below are preserved as the pre-fix record.

## Scenario matrix (spec C.1-C.5)

| Case | Scenario                                                                                                                          | Result                                                                                                                                                                                                | Verdict                                      |
| ---- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 1a   | Fallback recycle: `expiresAt=null`, default 4-minute schedule, markers before/after every renewal, simulated through 12:30        | 4 generations; renewals at 240000 / 480000 / 720000 ms; each generation ready, receives its audio marker and final transcript; no error; 4 × `delayMs=240000`                                         | pass (source-only not-reproduced)            |
| 1b   | TTL branch: each bootstrap returns `expiresAt = fake-now + 70000`, schedule inspected per bootstrap                               | 13 generations; every schedule `delayMs=60000`, `ttlMs=70000`; audio and transcripts delivered through 12:30                                                                                          | pass (source-only not-reproduced)            |
| 1c   | One renewal bootstrap rejects transiently, then retry resolves                                                                    | Recycle at 240000 ms enters `reconnecting` attempt 1; retry at 240500 ms creates generation 2; audio and transcript continue; next renewal at 480500 ms succeeds                                      | pass (bounded recovery)                      |
| 1d   | Renewal bootstrap rejects repeatedly with default policy (6 attempts, 500 ms base, 15 s cap, zero test jitter)                    | Attempts at 240000 / 240500 / 241500 / 243500 / 247500 / 255500 / 270500 ms; `failed` state and one terminal error at 270500 ms; no further bootstrap                                                 | red mechanism hypothesis (see H1)            |
| 2a   | Replacement gap: hold renewal bootstrap unresolved, send A/B, resolve, send C before ready (bare mock records readiness)          | A/B queued by coordinator; C accepted by created-but-not-ready client with `readiness=false`; after ready bare-mock call order is C, A, B                                                             | observation only; see 2c                     |
| 2b   | Disconnected pending queue: 257 unique chunks; separate learner/teacher coordinators share only synthetic session id              | Replacement receives exactly 256 markers, first `1`, last `256`; marker `0` (oldest) dropped; teacher receives only its own `[5000, 5001]`                                                            | pass; cap and role isolation hold            |
| 2c   | Same gap with the real Soniox/Deepgram client behavior modeled: audio is buffered inside the client until ready                   | Client buffers C (`readiness=false`), coordinator flushes A/B at ready, client then flushes C; final order A, B, C                                                                                    | pass; real-client order preserved            |
| 3a   | Retained old-client `onClose` after replacement ready                                                                             | Active `contextStore.close` changes from `null` to `{code:1006, reason:"stale-old-client-close", wasClean:false}`                                                                                     | **red — F1**                                 |
| 3b   | Retained old-client `onError` after replacement ready                                                                             | No context change, no extra ready, no extra error, no new bootstrap                                                                                                                                   | pass                                         |
| 3c   | Retained old-client `onStatus('ready')` after replacement ready                                                                   | Active `onReady` fires again (`recorderStarts` 2 → 3), extra `connected` lifecycle event; context config stays generation 2                                                                           | **red — F2**                                 |
| 3d   | Retained old-client final transcript after replacement ready                                                                      | `STALE-OLD-CLIENT-TRANSCRIPT` is delivered into the active transcript stream alongside `CURRENT-TRANSCRIPT`                                                                                           | **red — F3**                                 |
| 3e   | Synchronous close callback during replacement                                                                                     | Old close is ignored by classifier; replacement ready, context close remains `null`, audio works, no error, no extra bootstrap                                                                        | pass                                         |
| 4a   | Dual-role simultaneous start and simultaneous renewal, independent coordinators/context stores, shared synthetic session id       | Learner audio `[12]`, teacher audio `[92]`; learner transcripts only `LEARNER-T1/T2`, teacher only `TEACHER-T1/T2`; two client generations each                                                       | pass; no cross-role leakage                  |
| 4b   | Teacher starts 30 s after learner; learner renewal bootstrap held while teacher renews and keeps streaming; then learner resolves | Teacher streams `82`/`83` and `TEACHER-T2/T3` during learner gap; learner receives `22`/`23` after resolve; transcripts remain role-local; contexts remain `learner-replacement` vs `teacher-initial` | pass; one role held does not stall the other |
| 5a   | Stop during pending initial bootstrap                                                                                             | Bootstrap resolves after stop; no client, no recorder start, no reconnect, no error, context reset                                                                                                    | pass                                         |
| 5b   | Stop after ready; advance 300000 ms; send after stop                                                                              | No new bootstrap/client/ready; send dropped; context reset; no non-stable recovery event                                                                                                              | pass                                         |
| 5c   | Active session identity changes before recycle timer and during held renewal bootstrap                                            | Stale recycle does not start a bootstrap; stale bootstrap does not create a client                                                                                                                    | pass                                         |
| 5d   | Retryable close (1011) followed by nonretryable bootstrap (`STT_CONFIG_MISSING`)                                                  | One `reconnecting` attempt then `failed`; one terminal error; no infinite retry; recorder not restarted                                                                                               | pass; intentional terminal failure labelled  |
| 5e   | Hook-level usage `limit_reached` and recorder-start rejection controls                                                            | Not exercisable at this seam: existing `useSpeakingSession` test harness mocks `useUsageTracker` and `useSessionLifecycle`, and the coordinator does not own recorder/usage                           | seam limitation, corrective ask R2           |

## Sanitized event traces

Selected rows from the captured `COLLECTED_TRACE` records (elapsed from fake clock start; `gen` = client generation; `ready` = mock client readiness at send). Full captures remain in the runner probe logs.

**1a — fallback 4-minute renewal (healthy):**

```text
0ms      recycle_scheduled delayMs=240000
0ms      client_created gen=1 ready=false
0ms      client_ready gen=1
0ms      audio_sent gen=1 audio=1 ready=true
0ms      transcript_delivered gen=1 tx=L-final-1
240000ms recycle_triggered gen=1
240000ms recycle_scheduled delayMs=240000
240000ms client_created gen=2 ready=false
240000ms client_ready gen=2
240000ms audio_sent gen=2 audio=102 ready=true
240000ms transcript_delivered gen=2 tx=L-final-2
480000ms recycle_triggered gen=2
480000ms client_created gen=3 ...
720000ms recycle_triggered gen=3
720000ms client_created gen=4 ready=false
720000ms client_ready gen=4
720000ms audio_sent gen=4 audio=104 ready=true
720000ms transcript_delivered gen=4 tx=L-final-4
```

At 750000 ms (12:30) there are 4 generations, 4 session bootstraps and no terminal error. The 4-minute default recycle by itself does not kill the session in this synthetic healthy-bootstrap path.

**1b — per-bootstrap TTL renewal (healthy):**

```text
0ms      recycle_scheduled delayMs=60000 ttlMs=70000
60000ms  recycle_triggered
60000ms  recycle_scheduled delayMs=60000 ttlMs=70000
...
720000ms recycle_triggered gen=12
720000ms client_created gen=13
720000ms recycle_scheduled delayMs=60000 ttlMs=70000
720000ms audio_sent gen=13 audio=313 ready=true
```

13 generations; the schedule is recomputed from each newly returned `expiresAt` (not frozen to the first expiry).

**1c — transient renewal bootstrap failure recovers:**

```text
240000ms recycle_triggered gen=1
240000ms bootstrap_rejected bootstrap=Error:synthetic token refresh failure
240000ms recovery_reconnecting gen=1
240500ms recycle_scheduled delayMs=240000
240500ms client_created gen=2 ready=false
240500ms client_ready gen=2
240500ms audio_sent gen=2 audio=2 ready=true
240500ms transcript_delivered gen=2 tx=L-final-1c-2
480500ms recycle_triggered gen=2
480500ms client_created gen=3 ...
```

**1d — repeated renewal bootstrap failure (default policy, zero jitter):**

```text
240000ms bootstrap_rejected ... ; recovery_reconnecting attempt=1
240500ms bootstrap_rejected ... ; recovery_reconnecting attempt=2
241500ms bootstrap_rejected ... ; attempt=3
243500ms bootstrap_rejected ... ; attempt=4
247500ms bootstrap_rejected ... ; attempt=5
255500ms bootstrap_rejected ... ; attempt=6
270500ms bootstrap_rejected ... ; recovery_failed attempt=7 ; lifecycle_error
```

The retry budget is six attempts. With the shipped default policy the six delays are 500 + 1000 + 2000 + 4000 + 8000 + 15000 ms; with the test's zero jitter the terminal error lands at 270500 ms (4m30.5s after start). The default jitter ratio 0.2 can extend this by up to about 6.1 s. This is a recurrence candidate consistent with "dies after several minutes", but the trigger for repeated bootstrap failure is not established offline.

**2a / 2c — replacement gap and client-level buffering:**

```text
240000ms send_called audio=201 (coordinator pending)
240000ms send_called audio=202 (coordinator pending)
240000ms client_created gen=2 ready=false
240000ms send_called audio=203
2a (bare mock):      audio_sent gen=2 audio=203 ready=false
2a (bare mock):      client_ready gen=2 ; audio_sent gen=2 audio=201 ; audio_sent gen=2 audio=202
2c (client buffers): audio_buffered_client gen=2 audio=203 ready=false
2c (client buffers): client_ready gen=2 ; audio_sent gen=2 audio=201 ; audio_sent gen=2 audio=202 ; audio_flushed_client gen=2 audio=203
```

The bare mock records the coordinator-to-client call order `C, A, B`; the real clients' documented `sendAudio` buffering (`soniox.ts:223-227`, `deepgram.ts:318-325`) normalizes the client-to-socket order to `A, B, C` (2c). This seam is therefore not evidence of a production ordering defect.

**3a — stale old-client close changes active context (red):**

```text
240000ms client_created gen=2 ready=false
240000ms client_ready gen=2
240000ms client_close_callback gen=1 close=1006:stale-old-client-close
result: contextStore.close = {code: 1006, reason: "stale-old-client-close", wasClean: false}
expected: null
```

Earliest divergence: `stt-connection-coordinator.ts:316-322` writes `contextStore.close` before any stale-generation check.

**3c — stale old-client ready triggers active ready (red):**

```text
240000ms client_ready gen=2
240000ms lifecycle_ready (active generation)
240000ms client_status_ready gen=1 (stale generation 1)
240000ms lifecycle_ready (again; recorderStarts 2 → 3)
expected: no extra active onReady
```

Earliest divergence: `stt-connection-coordinator.ts:328-344` handles `onStatus('ready')` without a generation/stale guard. Source review of `pcm.ts:207-215` shows `PcmRecorder.start()` is idempotent after the first start, so this does not by itself restart the audio graph; it repeats `onReady`, telemetry, status and pending-audio flush effects.

**3d — stale old-client transcript is delivered (red):**

```text
240000ms transcript_delivered tx=CURRENT-TRANSCRIPT (gen=2)
240000ms client_transcript_callback gen=1 tx=STALE-OLD-CLIENT-TRANSCRIPT
240000ms transcript_delivered tx=STALE-OLD-CLIENT-TRANSCRIPT
expected: active transcript stream unchanged
```

Earliest divergence: the per-connection `onTranscript` handler at `stt-connection-coordinator.ts:303-312` forwards every transcript to the default handler, which checks only session identity and stop state (`default-transcript-handler.ts`), not client generation.

## Findings (red receipts, preserved)

These are hypotheses/oracles, not a production root-cause verdict. Do not patch production code in this slice. A separately reviewed implicated-file-only fix is required.

### F1-F3 follow-on guard

A separately gated follow-on slice added a per-connection currentness guard in `stt-connection-coordinator.ts` (active only when `state.activeConnectionSerial === nextConnectionSerial`) to the `onTranscript`, `onClose` and `onStatus('ready')` callbacks. A retired client can no longer write `contextStore.close`, emit `connected`/`onReady` or flush pending audio, or deliver a transcript. The 3a/3c/3d cases were converted from `expect.soft` diagnostic oracles into hard regression assertions and pass at the slice head; the other 15 probes remain green. The red receipts in the three F1-F3 entries below are preserved as the pre-fix record.

### F1 — Stale `onClose` overwrites active context close

- Case `3a`; source `packages/ts-common/src/speech/stt/stt-connection-coordinator.ts:316-322`.
- Callback sequence: replacement ready → old generation 1 `onClose({1006, "stale-old-client-close", wasClean:false})` → active `contextStore.close` becomes that close info.
- Expected/actual: `null` / the stale close object.
- Consequence: failure diagnostics can report the wrong close reason; no audio/transcript or session-death effect observed.

### F2 — Stale `onStatus('ready')` triggers active `onReady` and `connected`

- Case `3c`; source `stt-connection-coordinator.ts:328-344`.
- Callback sequence: replacement ready (`onReady` #2) → old generation 1 `onStatus('ready')` → extra `connected` lifecycle event and `onReady` #3 (`recorderStarts 2 → 3`).
- Expected/actual: no extra active ready / extra ready.
- Consequence: repeated recorder-start requests, repeated telemetry/status and pending-audio flushes. `PcmRecorder.start()` is idempotent (`pcm.ts:207-215`), so the offline probe does not show a capture restart or failure; production impact depends on its frequency and any future `onReady` side effects.

### F3 — Stale final transcript is delivered as active

- Case `3d`; source `stt-connection-coordinator.ts:303-312` plus the session-only check in `default-transcript-handler.ts`.
- Callback sequence: active `CURRENT-TRANSCRIPT` delivered → old generation 1 final transcript delivered → active transcript array gains `STALE-OLD-CLIENT-TRANSCRIPT`.
- Expected/actual: active stream unchanged / stale text appended.
- Consequence: duplicate or misattributed learner/teacher transcript rows after a recycle if a real client delivers a late final message.

### H1 — Repeated renewal-bootstrap failure is a bounded session-death mechanism

- Case `1d`; policy `stt-reconnect-policy.ts:10-15` (`maxAttempts: 6`, `baseDelayMs: 500`, `maxDelayMs: 15000`, `jitterRatio: 0.2`) and retry predicate `:57-86`.
- Synthetic sequence: every bootstrap after the first rejects with a generic error. The six retry delays are consumed and the seventh attempt fails, producing `recovery_failed` plus `onError` at 270500 ms in a zero-jitter run.
- This matches the observed product symptom timing better than the healthy 4-minute timer itself. It is **not** proof that production bootstrap fails; the failure trigger (provider temp-key endpoint, network policy, Convex action, token expiry or other) is outside this offline matrix and is the exact question for a separately authorized live branch E.

## Seam limitations / corrective asks

- **R1 — Real transport:** no provider WebSocket, token endpoint, Convex action or browser audio was exercised; the real-client buffering behavior is source-read and modeled, not executed. Keep the `not-reproduced` label for anything requiring real transport.
- **R2 — Hook-level expected-stop controls:** `useSpeakingSession`'s real `limit_reached` and recorder-start rejection paths are not reachable through the existing hook test harness because `speaking-session.test.tsx` mocks `useUsageTracker`, `useSessionLifecycle` and `useSttPipeline`. A dedicated hook integration fixture (mocked Convex action/mutations, fake `MediaStream`, injectable recorder factory, real `useUsageTracker`/`useSessionLifecycle` behavior) is required to exercise those controls.
- **R3 — React dual-stream wiring:** the coordinator-level dual-role probes establish role isolation. Source review confirms the actual `dual_stream` wiring creates two independent `useSttPipeline` instances with separate `sttContextRef`/`teacherSttContextRef` and separate recorder refs (`src/lib/speaking-session.ts:1202-1312`, teacher start path `:1434-1479`); `dual_stream` is learner + teacher, not two coach sockets. No extra integration case was needed for the coordinator-observable stages.
- **R4 — Live branch E:** HTTPS target/backend/test account/browser/input/entitlement capability is not verified/authorized here; branch E remains separately blocked and was not attempted. No production account, quota, deployment or credential action was taken.

## Reproduction

```sh
export PATH=/opt/data/tools/bin:$PATH
cd /opt/data/work/glotcap-COD-572-investigation-20261215
bun install --frozen-lockfile --ignore-scripts
bunx vitest run src/__tests__/session-lifetime-investigation.test.ts --reporter=verbose --disableConsoleIntercept
```

`--disableConsoleIntercept` exposes the `COLLECTED_TRACE` records. At the investigation baseline the suite exits 1 by design while F1-F3 are red; use the soft-failure output and the trace rows as the receipt. With the F1-F3 follow-on guard the same suite passes 18/18 with hard regression assertions. Baseline duty at the spec commit is reproducible in a detached worktree at `3c0adbd53cd7d09f69fc2167ae34eaf977482274` with its own lockfile.

## Exit contract

- Matrix A-D: every row has a result or a named unavailable seam (R2/R4); healthy renewal is `not-reproduced` in source-only simulation, not fixed.
- No product implementation, provider call, Convex mutation, deployment, release, credential, repin or production access occurred.
- F1-F3 were open findings at this investigation's baseline; the separately gated F1-F3 follow-on guard addresses them (see "F1-F3 follow-on guard" under Findings). The parent fix, live branch E and both uninterrupted real 60-minute sessions remain later gates and are not claimed by this record.

— Coding Runner
