---
id: UNH-97
title: Spike the ambient call guide loop on desktop and measure latency and usefulness
status: in-progress
type: chore
priority: medium
labels: [voice, macos, spike]
milestone: m9-apple-ambient
related: [UNH-94, UNH-67, UNH-16]
created: 2026-12-19T20:59:47Z
updated: 2026-12-19T23:20:46Z
---

Design reference: `docs/roadmap-2027.md` §5.3.

The call guide (UNH-94) sits several items behind the freeze, and its real risk is not the panel: it is whether the loop from speech to a useful card closes fast enough to matter, and what the contract needs to carry it. Find that out now, cheaply, the way the iOS push and Live Voice spikes did, and before the freeze in case the answer touches `usp/1`.

Build the smallest thing that closes the loop on a desktop, as throwaway code under `spikes/call-guide/`, outside the workspaces, CI, and published packages:

- Capture microphone and call audio as two streams, transcribe on-device, and send bounded transcript deltas to the personal agent over endpoints that exist today (ordinary session messages, or Live Voice context staging if a call session fits). Add nothing to the protocol for the spike; note what was awkward.
- Show what comes back in a floating always-on-top window.
- Try the cheapest capture path first and record what each can and cannot do: Chrome's system-audio capture with a Document Picture-in-Picture window and on-device speech recognition, against a minimal Swift menu-bar prototype using Core Audio process taps. Whether on-device recognition accepts a captured system-audio track is unverified and is one of the questions.

Measure on real calls with consent: speech-to-transcript latency, transcript-to-card latency, how often a card was useful, and what triggered the useful ones. Raw audio never leaves the machine and nothing is retained after the spike.

Outcomes: a latency budget and trigger policy for `../agent` BL-81; a decision on whether surface metadata (`surface_id`, `revision`, `ephemeral`) is needed at all and whether it belongs in UNH-67; and a promote-or-defer decision recorded on UNH-94 and UNH-16. Recording other parties is regulated differently by jurisdiction, so the spike also settles what consent affordance the product must have.

This needs a person on real calls. An agent working this item prepares the prototype and the measurement sheet, then prompts the user.

## Acceptance criteria

- [x] A throwaway prototype captures microphone and call audio separately, transcribes on-device with no audio leaving the machine, and shows agent responses in a floating always-on-top window
  Evidence: Commit d4c0464 on branch unh-97-ambient-call-guide-spike adds spikes/call-guide/ (browser Chrome+DocPiP+WebSpeech probe and native macOS CoreAudioProcessTap+AVAudioEngine+SFSpeechRecognizer(requiresOnDeviceRecognition=true)+NSPanel). Verified: swift build + --self-test passed (supportsOnDeviceRecognition=true, CoreAudioProcessTap linked); --smoke-usp against browser/server.ts mock USP/1 passed (TTFT=109ms, Total=285ms); task check and task test passed.
- [ ] Each capture path tried (browser and native) is recorded with what worked, what did not, and its measured speech-to-transcript latency
- [ ] Transcript-to-card latency, card usefulness, and the triggers behind useful cards are measured over at least three real consented calls
- [ ] The findings are recorded as a latency budget and trigger policy on ../agent BL-81, a decision on surface metadata on UNH-67, and a promote-or-defer decision on UNH-94 and UNH-16
- [ ] Any contract change the loop needs is filed before UNH-84 freezes usp/1, or recorded as not needed

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
